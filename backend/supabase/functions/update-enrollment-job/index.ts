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
      .select("command")
      .eq("id", id)
      .maybeSingle();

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

    return json({ ok: true }, 200);
  } catch (e) {
    return json({ error: `Internal error: ${e instanceof Error ? e.message : String(e)}` }, 500);
  }
});
