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

// Accepts "YYYY-MM-DDTHH:MM:SS[.sss][Z|±HH:MM]" or "YYYY-MM-DD HH:MM:SS" (assumed UTC).
// Rejects garbage/out-of-range input instead of silently producing "Invalid Date".
function parseInstant(ts: unknown): Date | null {
  if (typeof ts !== "string" || ts.trim().length < 19) return null;
  let s = ts.trim();
  if (s.includes(" ") && !s.includes("T")) s = s.replace(" ", "T");
  if (!/[zZ]$|[+-]\d\d:?\d\d$/.test(s)) s += "Z";
  const d = new Date(s);
  if (isNaN(d.getTime())) return null;
  const y = d.getUTCFullYear();
  if (y < 2000 || y > 2100) return null;
  return d;
}

Deno.serve(async (req: Request) => {
  try {
    // Only allow POST requests
    if (req.method !== "POST") {
      return json({ error: "Method not allowed" }, 405);
    }

    // Authenticate the device — every ESP32 must send the shared secret as X-Device-Secret.
    // The secret lives in an env var so it never appears in source code.
    if (req.headers.get("x-device-secret") !== Deno.env.get("DEVICE_SHARED_SECRET")) {
      return json({ error: "Unauthorized" }, 401);
    }

    // Parse the request body
    let parsed;
    try {
      parsed = await req.json();
    } catch {
      return json({ error: "Invalid JSON body" }, 400);
    }
    const { sid, scan_id, timestamp } = parsed;

    // Validate required fields
    if (!sid || !scan_id || !timestamp) {
      return json({ error: "Missing required fields" }, 400);
    }

    // Parse and validate the timestamp
    const instant = parseInstant(timestamp);
    if (!instant) {
      return json({ error: "Invalid timestamp" }, 400);
    }
    const date = instant.toISOString().split("T")[0];             // "2025-06-02"
    const time = instant.toISOString().split("T")[1].slice(0, 8); // "08:30:00"

    // Check 1: Skip weekends (0 = Sunday, 6 = Saturday)
    const dayOfWeek = instant.getUTCDay();
    if (dayOfWeek === 0 || dayOfWeek === 6) {
      return json({ message: "Weekend — scan ignored", code: "weekend" }, 200);
    }

    // Check 2: Skip public holidays
    const { data: holiday } = await supabase
      .from("holidays")
      .select("label")
      .eq("date", date)
      .maybeSingle();

    if (holiday) {
      return json({ message: `Holiday (${holiday.label}) — scan ignored`, code: "holiday" }, 200);
    }

    // Look up the student by school ID
    const { data: student, error: studentError } = await supabase
      .from("students")
      .select("id, device_id")
      .eq("sid", sid)
      .eq("status", "active")
      .single();

    if (studentError || !student) {
      return json({ error: "Student not found", code: "unknown_student" }, 404);
    }

    // Find the currently active academic record
    const { data: academic, error: academicError } = await supabase
      .from("academic")
      .select("id, start_date, end_date")
      .eq("status", "active")
      .single();

    if (academicError || !academic) {
      // 503, not 404: this is a setup gap on the server (no term activated
      // yet), not a bad scan. Devices keep the scan queued and retry, so it
      // gets logged once the term is switched on. Firmware >= 1.2.0 drops a
      // plain 404 for good.
      return json({ error: "No active academic term", code: "no_active_term" }, 503);
    }

    // Check 3: Skip if outside the active term's date range
    if (academic.start_date && date < academic.start_date) {
      return json({ message: "Before term start — scan ignored", code: "before_term" }, 200);
    }
    if (academic.end_date && date > academic.end_date) {
      return json({ message: "After term end — scan ignored", code: "after_term" }, 200);
    }

    // Insert attendance record
    const { error: insertError } = await supabase
      .from("attendance")
      .insert({
        sid: student.id,
        academic_id: academic.id,
        device_id: student.device_id,
        date,
        time,
        status: "present",
        scan_id,
      });

    if (insertError) {
      if (insertError.code === "23505") {
        // Conflict on scan_id (a replayed scan) or on (sid, date). The latter
        // is either a real second scan today, or an offline scan arriving
        // after mark-absent (15:00) already wrote an absent placeholder for
        // this student and day. Only the placeholder may be overwritten --
        // otherwise the student stays absent even though they scanned in.
        const { data: existing } = await supabase
          .from("attendance")
          .select("id, status")
          .eq("sid", student.id)
          .eq("date", date)
          .maybeSingle();

        if (existing && existing.status === "absent") {
          const { error: updateError } = await supabase
            .from("attendance")
            .update({
              academic_id: academic.id,
              device_id: student.device_id,
              time,
              status: "present",
              scan_id,
            })
            .eq("id", existing.id)
            .eq("status", "absent");

          if (updateError) {
            if (updateError.code === "23505") {
              return json({ message: "Duplicate scan ignored", code: "duplicate" }, 200);
            }
            return json({ error: updateError.message }, 500);
          }
          return json({ message: "Attendance logged (replaced absent mark)", code: "logged" }, 200);
        }

        return json({ message: "Duplicate scan ignored", code: "duplicate" }, 200);
      }
      return json({ error: insertError.message }, 500);
    }

    return json({ message: "Attendance logged", code: "logged" }, 200);
  } catch (e) {
    return json({ error: `Internal error: ${e instanceof Error ? e.message : String(e)}` }, 500);
  }
});
