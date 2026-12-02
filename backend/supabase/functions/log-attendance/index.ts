import { createClient } from "jsr:@supabase/supabase-js@2";
import { json, serverError } from "../_shared/http.ts";
import { authenticateDevice } from "../_shared/auth.ts";

const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
);

// How far a scan's timestamp may sit from the server's clock.
//   Ahead: a device clock a little fast is normal (the DS3231 drifts ~1 min a
//   year and NTP resyncs it); 10 minutes ahead is a wrong clock or a forged
//   future-dated scan (which would stop mark-absent marking that student).
//   Behind: devices drop queued scans older than 7 days by their own clock
//   (QUEUE_MAX_AGE_MS), so real scans arrive within that; 8 days leaves a day
//   for clock error.
// Rejections use 422: firmware treats 400/404/409/422 as final and drops the
// scan; any other error code would stop its whole queue flush behind it.
const MAX_AHEAD_MS = 10 * 60 * 1000;
const MAX_AGE_MS = 8 * 24 * 60 * 60 * 1000;
// Until this env var is "true" the window is only logged, not enforced, so
// the real spread of received_at minus scan time can be checked first.
const ENFORCE_TIME_WINDOW = Deno.env.get("SCAN_TIME_WINDOW_ENFORCE") === "true";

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

    // Authenticate the device: its own key, or (until every device has one)
    // the shared secret. See _shared/auth.ts.
    const auth = await authenticateDevice(req, supabase);
    if (!auth) {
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

    // Check 0: the scan's time must be close to now (see MAX_AHEAD_MS).
    const aheadMs = instant.getTime() - Date.now();
    const windowCode = aheadMs > MAX_AHEAD_MS ? "clock_ahead"
                     : -aheadMs > MAX_AGE_MS  ? "too_old"
                     : null;
    if (windowCode) {
      console.warn(JSON.stringify({
        event: "scan_time_window",
        code: windowCode,
        enforced: ENFORCE_TIME_WINDOW,
        ahead_minutes: Math.round(aheadMs / 60000),
        scan_id,
        device: auth.kind === "device" ? auth.device.id : "shared-secret",
      }));
      if (ENFORCE_TIME_WINDOW) {
        return json({
          error: windowCode === "clock_ahead"
            ? "Scan time is ahead of the server clock"
            : "Scan is too old to log",
          code: windowCode,
        }, 422);
      }
    }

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

    // Look up the student by school ID, with whether their device has a key.
    const { data: student, error: studentError } = await supabase
      .from("students")
      .select("id, device_id, device:device_id(secret_hash)")
      .eq("sid", sid)
      .eq("status", "active")
      .maybeSingle();

    if (studentError) {
      return serverError("student lookup", studentError);
    }
    if (!student) {
      return json({ error: "Student not found", code: "unknown_student" }, 404);
    }

    // Check 3: the scan must come from the student's own classroom device.
    //   Own key: we know the sender, so it must be the student's device.
    //   Shared secret: we don't know the sender, so it may only speak for
    //   students whose device has no key yet. Once a device has its own key,
    //   the shared secret can't log its students any more.
    // 422, not 401/403: an old device that still holds a promoted student's
    // finger must drop that scan and carry on, not stall its whole queue.
    const studentDeviceHasKey = Boolean(
      (student.device as unknown as { secret_hash: string | null } | null)?.secret_hash,
    );
    if (auth.kind === "device" ? student.device_id !== auth.device.id : studentDeviceHasKey) {
      return json({ error: "Student is not on this device", code: "wrong_device" }, 422);
    }
    const sourceDeviceId = auth.kind === "device" ? auth.device.id : null;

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

    // Check 4: Skip if outside the active term's date range
    if (academic.start_date && date < academic.start_date) {
      return json({ message: "Before term start — scan ignored", code: "before_term" }, 200);
    }
    if (academic.end_date && date > academic.end_date) {
      return json({ message: "After term end — scan ignored", code: "after_term" }, 200);
    }

    // Insert attendance record (received_at defaults to now())
    const { error: insertError } = await supabase
      .from("attendance")
      .insert({
        sid: student.id,
        academic_id: academic.id,
        device_id: student.device_id,
        source_device_id: sourceDeviceId,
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
              source_device_id: sourceDeviceId,
              received_at: new Date().toISOString(),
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
            return serverError("replace absent mark", updateError);
          }
          return json({ message: "Attendance logged (replaced absent mark)", code: "logged" }, 200);
        }

        return json({ message: "Duplicate scan ignored", code: "duplicate" }, 200);
      }
      return serverError("insert attendance", insertError);
    }

    return json({ message: "Attendance logged", code: "logged" }, 200);
  } catch (e) {
    return serverError("log-attendance", e);
  }
});
