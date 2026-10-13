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
    const { class_name } = parsed;
    if (!class_name) {
      return json({ error: "Missing class_name" }, 400);
    }

    // Resolve device UUID from class name (stored as "form class", e.g. "Form 1 A")
    const { data: devices, error: deviceError } = await supabase
      .from("devices")
      .select("id, form, class");

    if (deviceError) {
      return json({ error: "Failed to look up device" }, 500);
    }

    const device = devices?.find((d) => `${d.form} ${d["class"]}` === class_name);
    if (!device) {
      return json({ error: `Device not found: ${class_name}` }, 404);
    }

    // Dispatch the oldest actionable job for this device: a fresh `pending`
    // one, or one stuck `in_progress` past the re-delivery timeout (the device
    // rebooted mid-job, or its completion report was lost).
    // See 20261013120000_enrollment_jobs_reliability.
    const MAX_DISPATCH_ATTEMPTS = 5;
    const STALE_IN_PROGRESS_MS = 5 * 60 * 1000;
    const staleCutoff = new Date(Date.now() - STALE_IN_PROGRESS_MS).toISOString();

    const { data: job, error } = await supabase
      .from("enrollment_jobs")
      .select(`
        id, command, fid, finger_slot, note, status, attempts, allow_overwrite,
        student:student_id(id, sid, fullname)
      `)
      .eq("device_id", device.id)
      .or(`status.eq.pending,and(status.eq.in_progress,dispatched_at.lt.${staleCutoff})`)
      .order("created_at", { ascending: true })
      .limit(1)
      .maybeSingle();

    if (error) {
      return json({ error: error.message }, 500);
    }

    if (!job) {
      return json({ job: null }, 200);
    }

    // A stuck job that has used up its retries is failed, not dispatched
    // again; the enrollment page shows last_error so it can be re-queued.
    if ((job.attempts ?? 0) >= MAX_DISPATCH_ATTEMPTS) {
      await supabase
        .from("enrollment_jobs")
        .update({ status: "failed", last_error: "exceeded max dispatch attempts" })
        .eq("id", job.id)
        .eq("status", "in_progress");
      return json({ job: null }, 200);
    }

    // Guarded claim: only take the job if it is still in the state we just
    // read. If a concurrent poll (or the firmware's POST helper retrying this
    // request after a timeout) already claimed it, skip this cycle -- the
    // device polls again within seconds.
    const { data: claimed } = await supabase
      .from("enrollment_jobs")
      .update({
        status: "in_progress",
        dispatched_at: new Date().toISOString(),
        attempts: (job.attempts ?? 0) + 1,
      })
      .eq("id", job.id)
      .eq("status", job.status)
      .select("id")
      .maybeSingle();

    if (!claimed) {
      return json({ job: null }, 200);
    }

    const student = job.student as unknown as { id: string; sid: string; fullname: string } | null;
    const isMaster = job.command === "register-master";
    // A student-finger delete carries that finger's recorded slot. It goes
    // out as delete_fid, NOT fid: firmware <= 1.5.0 deletes a delete job's
    // fid without checking, and a stale slot (after a clear-all or an
    // overwrite) may hold ANOTHER student's finger by now. Firmware >= 1.6.0
    // reads delete_fid and checks it against its own fid map first; older
    // firmware keeps deleting by sid, as before.
    const isStudentDelete = job.command === "delete";

    return json(
      {
        job: {
          id: job.id,
          command: job.command,
          fid: isStudentDelete ? 0 : (job.fid ?? 0),
          delete_fid: isStudentDelete ? (job.fid ?? 0) : 0,
          finger_slot: job.finger_slot ?? "",
          student_id: student?.id ?? "",
          sid: student?.sid ?? "",
          // For master jobs the name comes from the note field; for students it's the DB fullname
          fullname: isMaster ? (job.note ?? "Master") : (student?.fullname ?? ""),
          // Whether the operator approved overwriting an occupied sensor slot.
          // The device probes the sensor before enrolling and refuses to
          // replace an existing template unless this is true.
          allow_overwrite: job.allow_overwrite ?? false,
          // Handed out before (its report never arrived). Lets the device
          // recognise a register it already finished -- the slot holds this
          // student, per its own map -- and just report it again instead of
          // refusing its own fingerprint as "occupied".
          redelivered: (job.attempts ?? 0) > 0,
        },
      },
      200
    );
  } catch (e) {
    return json({ error: `Internal error: ${e instanceof Error ? e.message : String(e)}` }, 500);
  }
});
