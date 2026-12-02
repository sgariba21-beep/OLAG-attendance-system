import { createClient } from "jsr:@supabase/supabase-js@2";
import { json, serverError } from "../_shared/http.ts";
import { authenticateDevice } from "../_shared/auth.ts";

const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
);

// Highest sensor slot the firmware uses (MAX_FID in the .ino).
const MAX_FID = 127;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

Deno.serve(async (req: Request) => {
  try {
    if (req.method !== "POST") {
      return json({ error: "Method not allowed" }, 405);
    }

    // Authenticate the device: its own key, or the shared secret. See _shared/auth.ts.
    const auth = await authenticateDevice(req, supabase);
    if (!auth) {
      return json({ error: "Unauthorized" }, 401);
    }

    let parsed;
    try {
      parsed = await req.json();
    } catch {
      return json({ error: "Invalid JSON body" }, 400);
    }
    // The firmware also sends student_id and finger_slot. They're ignored:
    // the job row already says which student and finger it is for, and a
    // request body mustn't be able to name a different one.
    const { id, status, note } = parsed;

    if (!id || !status) {
      return json({ error: "Missing id or status" }, 400);
    }
    if (typeof id !== "string" || !UUID.test(id)) {
      return json({ error: "Invalid id" }, 400);
    }
    // A device only ever reports an outcome. (pending / in_progress belong to
    // the dashboard and get-enrollment-job.)
    if (status !== "completed" && status !== "failed") {
      return json({ error: "Invalid status" }, 400);
    }
    // The firmware omits fid unless it's a real slot.
    const fid: number = parsed.fid ?? 0;
    if (fid !== 0 && !(Number.isInteger(fid) && fid >= 1 && fid <= MAX_FID)) {
      return json({ error: "Invalid fid" }, 400);
    }

    const { data: job, error: jobLookupError } = await supabase
      .from("enrollment_jobs")
      .select("command, device_id, status, student_id, finger_slot, device:device_id(secret_hash)")
      .eq("id", id)
      .maybeSingle();

    if (jobLookupError) {
      return serverError("job lookup", jobLookupError);
    }

    // The job must belong to the caller. With its own key, a device may only
    // report its own jobs; under the shared secret, only jobs of a device that
    // has no key yet. Anything else reads as "no such job" (404 is final for
    // the firmware, so it won't keep retrying it).
    if (!job) {
      return json({ error: "Job not found" }, 404);
    }
    const jobDeviceHasKey = Boolean(
      (job.device as unknown as { secret_hash: string | null } | null)?.secret_hash,
    );
    if (auth.kind === "device" ? job.device_id !== auth.device.id : jobDeviceHasKey) {
      return json({ error: "Job not found" }, 404);
    }

    // A duplicate or late report of a job that already completed changes
    // nothing beyond the job row itself: its effects were applied the first
    // time, and the slot may have moved on since.
    const firstCompletion = status === "completed" && job.status !== "completed";
    const studentId: string | null = job.student_id;
    const fingerSlot: string | null = job.finger_slot;

    // A "clear all" wiped the sensor and the device's fid map, so none of
    // this device's students has a finger on it any more: free their slots,
    // except any re-enrolled after the wipe (this report may arrive late --
    // see 20261013120100). Done BEFORE the job is marked completed, so if it
    // fails the 500 makes the device retry with the job still open.
    if (firstCompletion && job.command === "clearall") {
      const { error: resetError } = await supabase.rpc("reset_slots_after_clearall", { p_job_id: id });
      if (resetError) {
        return serverError("slot reset after clearall", resetError);
      }
    }

    // A register that completes into a slot replaced whatever the sensor held
    // there (an approved overwrite, or nothing). Any student whose record
    // still names this slot on this device -- another student, or this
    // student's other finger -- no longer has a finger there: free it, so two
    // records never claim one slot. The finger just enrolled gets its slot
    // set again below. Before the job is marked completed, for the same
    // reason as the clear-all reset.
    if (firstCompletion && job.device_id && fid > 0 &&
        (job.command === "register-master" ||
         (job.command === "register" && studentId && fingerSlot))) {
      for (const column of ["fin1", "fin2"]) {
        const { error: clearError } = await supabase
          .from("students")
          .update({ [column]: 0 })
          .eq("device_id", job.device_id)
          .eq(column, fid);
        if (clearError) {
          return serverError("slot clear", clearError);
        }
      }
    }

    const jobUpdate: Record<string, unknown> = { status };
    // The device's failure reason goes to last_error, not note: note holds the
    // master's name on register-master jobs and must not be overwritten.
    // A completed job clears it (a re-delivered job may have failed before).
    // The status guard (20261013120000) keeps completed/failed terminal, so a
    // duplicate or late report can't flip a finished job.
    if (status === "failed") jobUpdate.last_error = typeof note === "string" && note ? note : "device reported failure";
    if (status === "completed") jobUpdate.last_error = null;
    if (fid > 0) jobUpdate.fid = fid;

    const { error: jobError } = await supabase
      .from("enrollment_jobs")
      .update(jobUpdate)
      .eq("id", id);

    if (jobError) {
      return serverError("job update", jobError);
    }

    // Sync the student's finger slot on completion (the job's own student
    // and finger, never the request's).
    if (firstCompletion && studentId && fingerSlot &&
        (fingerSlot === "fin1" || fingerSlot === "fin2")) {
      if (job.command === "register" && fid > 0) {
        // Registration succeeded — store the sensor slot
        await supabase.from("students").update({ [fingerSlot]: fid }).eq("id", studentId);
      } else if (job.command === "delete") {
        // Deletion succeeded — clear the sensor slot (column is NOT NULL, so use 0)
        await supabase.from("students").update({ [fingerSlot]: 0 }).eq("id", studentId);
      }
    }

    // A delete the device couldn't carry out because it holds no finger for
    // this student where the dashboard thinks ("not-found" -- e.g. after a
    // clear-all, or a register whose report was lost) still means the finger
    // isn't enrolled: free the slot so the dashboard agrees with the device
    // instead of showing a finger nobody can remove. Only while the student is
    // still on that device -- it's that device's sensor we know about.
    // ("ambiguous" frees nothing: the finger may well be there.)
    if (status === "failed" && note === "not-found" && studentId &&
        (fingerSlot === "fin1" || fingerSlot === "fin2") &&
        job.command === "delete" && job.device_id) {
      await supabase
        .from("students")
        .update({ [fingerSlot]: 0 })
        .eq("id", studentId)
        .eq("device_id", job.device_id);
    }

    return json({ ok: true }, 200);
  } catch (e) {
    return serverError("update-enrollment-job", e);
  }
});
