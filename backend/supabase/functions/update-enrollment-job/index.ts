import { createClient } from "jsr:@supabase/supabase-js@2";

const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
);

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

Deno.serve(async (req: Request) => {
  try {
    if (req.method !== "POST") {
      return json({ error: "Method not allowed" }, 405);
    }

    // Authenticate the device — every ESP32 must send the shared secret as X-Device-Secret.
    if (req.headers.get("x-device-secret") !== Deno.env.get("DEVICE_SHARED_SECRET")) {
      return json({ error: "Unauthorized" }, 401);
    }

    let parsed;
    try {
      parsed = await req.json();
    } catch {
      return json({ error: "Invalid JSON body" }, 400);
    }
    const { id, status, fid, note, finger_slot, student_id } = parsed;

    if (!id || !status) {
      return json({ error: "Missing id or status" }, 400);
    }

    // Fetch the job to know its command before updating
    const { data: job } = await supabase
      .from("enrollment_jobs")
      .select("command, device_id, status")
      .eq("id", id)
      .maybeSingle();

    // A "clear all" wiped the sensor and the device's fid map, so none of
    // this device's students has a finger on it any more: free their slots,
    // except any re-enrolled after the wipe (this report may arrive late --
    // see 20261013120100). Done BEFORE the job is marked completed, so if it
    // fails the 500 makes the device retry with the job still open; a
    // duplicate report for an already-completed job is skipped.
    if (status === "completed" && job?.command === "clearall" && job.status !== "completed") {
      const { error: resetError } = await supabase.rpc("reset_slots_after_clearall", { p_job_id: id });
      if (resetError) {
        return json({ error: `Slot reset failed: ${resetError.message}` }, 500);
      }
    }

    // A register that completes into a slot replaced whatever the sensor held
    // there (an approved overwrite, or nothing). Any student whose record
    // still names this slot on this device -- another student, or this
    // student's other finger -- no longer has a finger there: free it, so two
    // records never claim one slot. The finger just enrolled gets its slot
    // set again below. Before the job is marked completed, for the same
    // reason as the clear-all reset; skipped for a duplicate report of an
    // already-completed job, which may arrive after the slot moved on.
    if (status === "completed" && job && job.status !== "completed" && job.device_id && fid > 0 &&
        (job.command === "register-master" ||
         (job.command === "register" && student_id && finger_slot))) {
      for (const column of ["fin1", "fin2"]) {
        const { error: clearError } = await supabase
          .from("students")
          .update({ [column]: 0 })
          .eq("device_id", job.device_id)
          .eq(column, fid);
        if (clearError) {
          return json({ error: `Slot clear failed: ${clearError.message}` }, 500);
        }
      }
    }

    const jobUpdate: Record<string, unknown> = { status };
    // The device's failure reason goes to last_error, not note: note holds the
    // master's name on register-master jobs and must not be overwritten.
    // A completed job clears it (a re-delivered job may have failed before).
    // The status guard (20261013120000) keeps completed/failed terminal, so a
    // duplicate or late report can't flip a finished job.
    if (status === "failed") jobUpdate.last_error = note || "device reported failure";
    if (status === "completed") jobUpdate.last_error = null;
    if (fid && fid > 0) jobUpdate.fid = fid;

    const { error: jobError } = await supabase
      .from("enrollment_jobs")
      .update(jobUpdate)
      .eq("id", id);

    if (jobError) {
      return json({ error: jobError.message }, 500);
    }

    // Sync student finger slot on completion
    if (status === "completed" && student_id && finger_slot) {
      const command = job?.command;

      if (command === "register" && fid && fid > 0) {
        // Registration succeeded — store the sensor slot
        const studentUpdate: Record<string, number> = {};
        if (finger_slot === "fin1") studentUpdate.fin1 = fid;
        else if (finger_slot === "fin2") studentUpdate.fin2 = fid;
        if (Object.keys(studentUpdate).length > 0) {
          await supabase.from("students").update(studentUpdate).eq("id", student_id);
        }
      } else if (command === "delete") {
        // Deletion succeeded — clear the sensor slot (column is NOT NULL, so use 0)
        const studentUpdate: Record<string, number> = {};
        if (finger_slot === "fin1") studentUpdate.fin1 = 0;
        else if (finger_slot === "fin2") studentUpdate.fin2 = 0;
        if (Object.keys(studentUpdate).length > 0) {
          await supabase.from("students").update(studentUpdate).eq("id", student_id);
        }
      }
    }

    // A delete the device couldn't carry out because it holds no finger for
    // this student where the dashboard thinks ("not-found" -- e.g. after a
    // clear-all, or a register whose report was lost) still means the finger
    // isn't enrolled: free the slot so the dashboard agrees with the device
    // instead of showing a finger nobody can remove. Only while the student is
    // still on that device -- it's that device's sensor we know about.
    // ("ambiguous" frees nothing: the finger may well be there.)
    if (status === "failed" && note === "not-found" && student_id && finger_slot &&
        job?.command === "delete" && job.device_id) {
      const studentUpdate: Record<string, number> = {};
      if (finger_slot === "fin1") studentUpdate.fin1 = 0;
      else if (finger_slot === "fin2") studentUpdate.fin2 = 0;
      if (Object.keys(studentUpdate).length > 0) {
        await supabase
          .from("students")
          .update(studentUpdate)
          .eq("id", student_id)
          .eq("device_id", job.device_id);
      }
    }

    return json({ ok: true }, 200);
  } catch (e) {
    return json({ error: `Internal error: ${e instanceof Error ? e.message : String(e)}` }, 500);
  }
});
