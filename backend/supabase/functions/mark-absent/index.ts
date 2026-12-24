import { createClient } from "jsr:@supabase/supabase-js@2";
import { json, serverError } from "../_shared/http.ts";
import { secretMatches } from "../_shared/auth.ts";

const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
);

type Page<T> = { data: T[] | null; error: { message: string } | null };

/**
 * Every row of a query. The API returns at most max_rows (1000) per request,
 * without saying it cut anything off, so a plain select would silently leave
 * out the students past that. Reads on until a page comes back empty, so it
 * doesn't depend on what the limit is set to.
 */
async function fetchAll<T>(page: (from: number, to: number) => PromiseLike<Page<T>>): Promise<T[]> {
  const PAGE = 1000;
  const rows: T[] = [];
  while (true) {
    const { data, error } = await page(rows.length, rows.length + PAGE - 1);
    if (error) throw new Error(error.message);
    if (!data || data.length === 0) return rows;
    rows.push(...data);
  }
}

Deno.serve(async (req: Request) => {
  try {
    // Only allow POST requests
    if (req.method !== "POST") {
      return json({ error: "Method not allowed" }, 405);
    }

    // Authenticate the caller — only pg_cron should be able to trigger absent-marking.
    // We use x-cron-secret rather than Authorization because Kong intercepts and strips
    // the Authorization header before it reaches the function, even with verify_jwt = false.
    if (!(await secretMatches(req.headers.get("x-cron-secret"), Deno.env.get("CRON_SECRET")))) {
      return json({ error: "Unauthorized" }, 401);
    }

    // Capture the exact moment the function runs
    const now = new Date();
    const today = now.toISOString().split("T")[0];
    const currentTime = now.toISOString().split("T")[1].slice(0, 8); // HH:MM:SS

    // Check 1: Skip weekends (0 = Sunday, 6 = Saturday)
    const dayOfWeek = now.getUTCDay();
    if (dayOfWeek === 0 || dayOfWeek === 6) {
      return json({ message: "Weekend — absent marking skipped" }, 200);
    }

    // Check 2: Skip public holidays
    const { data: holiday } = await supabase
      .from("holidays")
      .select("label")
      .eq("date", today)
      .maybeSingle();

    if (holiday) {
      return json({ message: `Holiday (${holiday.label}) — absent marking skipped` }, 200);
    }

    // Find the currently active academic record
    const { data: academic, error: academicError } = await supabase
      .from("academic")
      .select("id, start_date, end_date")
      .eq("status", "active")
      .single();

    if (academicError || !academic) {
      return json({ error: "No active academic term" }, 404);
    }

    // Check 3: Skip if today falls outside the active term's date range (vacation period)
    if (academic.start_date && today < academic.start_date) {
      return json({ message: "Before term start — absent marking skipped" }, 200);
    }
    if (academic.end_date && today > academic.end_date) {
      return json({ message: "After term end — absent marking skipped" }, 200);
    }

    // Get all active students
    const students = await fetchAll<{ id: string; device_id: string }>((from, to) =>
      supabase
        .from("students")
        .select("id, device_id")
        .eq("status", "active")
        .order("id")
        .range(from, to)
    );

    if (students.length === 0) {
      return json({ error: "No active students found" }, 404);
    }

    // Get all students who were marked present today
    const presentRecords = await fetchAll<{ sid: string }>((from, to) =>
      supabase
        .from("attendance")
        .select("sid")
        .eq("date", today)
        .eq("status", "present")
        .order("id")
        .range(from, to)
    );

    // Build a set of student UUIDs who are already marked present today
    const presentIds = new Set(presentRecords.map((r) => r.sid));

    // Filter out students who are already present
    const absentStudents = students.filter((s) => !presentIds.has(s.id));

    if (absentStudents.length === 0) {
      return json({ message: "All students present today" }, 200);
    }

    // Build absent records for all absent students
    const absentRecords = absentStudents.map((s) => ({
      sid: s.id,
      academic_id: academic.id,
      device_id: s.device_id,
      date: today,
      time: currentTime,
      status: "absent",
      scan_id: null,
    }));

    // Upsert so re-running the job (or a duplicate cron fire) never errors or double-inserts —
    // relies on the attendance_sid_date_unique constraint (sid, date).
    const { error: insertError } = await supabase
      .from("attendance")
      .upsert(absentRecords, { onConflict: "sid,date", ignoreDuplicates: true });

    if (insertError) {
      return serverError("insert absent marks", insertError);
    }

    return json(
      { message: `Marked ${absentStudents.length} student(s) absent for ${today}` },
      200
    );
  } catch (e) {
    return serverError("mark-absent", e);
  }
});
