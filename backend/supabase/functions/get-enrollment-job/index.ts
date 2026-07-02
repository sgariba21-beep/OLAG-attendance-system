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

    // Fetch oldest pending job for this device
    const { data: job, error } = await supabase
      .from("enrollment_jobs")
      .select(`
        id, command, fid, finger_slot, note,
        student:student_id(id, sid, fullname)
      `)
      .eq("device_id", device.id)
      .eq("status", "pending")
      .order("created_at", { ascending: true })
      .limit(1)
      .maybeSingle();

    if (error) {
      return json({ error: error.message }, 500);
    }

    if (!job) {
      return json({ job: null }, 200);
    }

    // Mark as in_progress atomically before returning
    await supabase
      .from("enrollment_jobs")
      .update({ status: "in_progress" })
      .eq("id", job.id);

    const student = job.student as { id: string; sid: string; fullname: string } | null;
    const isMaster = job.command === "register-master";

    return json(
      {
        job: {
          id: job.id,
          command: job.command,
          fid: job.fid ?? 0,
          finger_slot: job.finger_slot ?? "",
          student_id: student?.id ?? "",
          sid: student?.sid ?? "",
          // For master jobs the name comes from the note field; for students it's the DB fullname
          fullname: isMaster ? (job.note ?? "Master") : (student?.fullname ?? ""),
        },
      },
      200
    );
  } catch (e) {
    return json({ error: `Internal error: ${e instanceof Error ? e.message : String(e)}` }, 500);
  }
});
