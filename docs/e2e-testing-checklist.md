# OLAG End-to-End Testing Checklist

Manual E2E checklist for the OLAG attendance system after the security-hardening
(Phase 1) and cloud-migration (Phase 2) work. Run through this against the live
cloud project (`tvlbcknirasvtwkikkpf.supabase.co`) and the deployed frontend
(`https://olag-attendance.vercel.app`) before treating a release as verified.

Fill in the Pass/Fail column as you go. Anything that fails should block sign-off
until re-tested.

---

## 1. Provisioning / Config

| # | Step | Expected Result | Pass / Fail |
|---|---|---|---|
| 1.1 | Power on a device with no saved WiFi credentials (fresh SPIFFS or after a factory reflash) | Device starts a captive portal AP named `Attendance-Setup` (password `setup1234`: the device has no key yet) instead of trying to connect to WiFi | ☐ Pass ☐ Fail |
| 1.2 | Connect a phone/laptop to `Attendance-Setup` and open the portal (auto-redirect or `192.168.4.1`) | Portal loads and accepts WiFi SSID/password + class ID input | ☐ Pass ☐ Fail |
| 1.3 | Submit valid WiFi credentials + class ID via the portal | Device saves `wifi_creds.json` / `device_config.json` to SPIFFS, reboots, and joins the real network | ☐ Pass ☐ Fail |
| 1.4 | Check serial monitor (115200 baud) after reboot | Device logs its loaded class ID/name and `FIRMWARE_VERSION` (currently `1.1.5`) on boot | ☐ Pass ☐ Fail |
| 1.5 | Power-cycle the device again (WiFi creds now saved) | Device skips the captive portal and connects directly to the saved WiFi | ☐ Pass ☐ Fail |
| 1.6 | Scan a "master" enrolled finger (role = master in fid map), lift, and scan it again within 8 s (firmware ≥ 1.4.0; one scan only arms a confirmation) | Device re-launches the captive portal on demand (yellow LED flash x5, then portal) | ☐ Pass ☐ Fail |

---

## 2. TLS

| # | Step | Expected Result | Pass / Fail |
|---|---|---|---|
| 2.1 | Device boots with the correct `certs.h` in place and connects to `tvlbcknirasvtwkikkpf.supabase.co` | Serial log shows a clean HTTPS response from `log-attendance`/`get-enrollment-job` (no TLS handshake errors) | ☐ Pass ☐ Fail |
| 2.2 | **Negative test:** temporarily flash a build whose `ROOT_CA_BUNDLE` in `certs.h` holds only ISRG Root X1 (Supabase currently chains to Google, so nothing in that bundle matches) | `client.setCACert(...)` connection fails at the TLS handshake stage — device logs a connection error and the request is queued instead of silently succeeding | ☐ Pass ☐ Fail |
| 2.3 | Re-flash with the correct `certs.h` afterward | Device reconnects and flushes anything queued during the negative test | ☐ Pass ☐ Fail |
| 2.4 | Confirm the OTA check and download (firmware ≥ 1.13.2: `firmware-latest` and Supabase Storage, same host) also validate against the bundle | OTA check (Section 9) succeeds without TLS errors | ☐ Pass ☐ Fail |

---

## 3. Attendance Happy Path

| # | Step | Expected Result | Pass / Fail |
|---|---|---|---|
| 3.1 | Scan an enrolled student's finger during an active term, on a weekday, with no holiday configured for today | Device shows green LED feedback; POSTs to `log-attendance` | ☐ Pass ☐ Fail |
| 3.2 | Query `select * from attendance order by id desc limit 1;` on the cloud DB | New row exists: correct `sid` (student UUID), `academic_id` (active term), `device_id`, `status = 'present'`, non-null `scan_id` | ☐ Pass ☐ Fail |
| 3.3 | Check the row's `date`/`time` columns | Match the scan's actual UTC moment (Ghana = UTC+0, so no offset expected) | ☐ Pass ☐ Fail |
| 3.4 | View `/attendance` on the dashboard, filtered to today | The new scan appears in the Records tab with correct student name/class/time | ☐ Pass ☐ Fail |
| 3.5 | Filter `/attendance` by that student, switch to Summary tab | Shows a per-student row with `present` incremented by 1 (see per-student summary feature) | ☐ Pass ☐ Fail |

---

## 4. Edge Cases

| # | Step | Expected Result | Pass / Fail |
|---|---|---|---|
| 4.1 | Scan the same finger twice in quick succession (within `SCAN_COOLDOWN_MS`, 60s) | Second scan is suppressed client-side (cooldown), no duplicate request sent | ☐ Pass ☐ Fail |
| 4.2 | POST to `log-attendance` twice with the **same `scan_id`** (simulating a retried request past the cooldown) | Second call returns `200 {"message":"Duplicate scan ignored"}` — insert hits the unique constraint on `scan_id`/`attendance_sid_date_unique(sid,date)` and is handled cleanly, not a 500 | ☐ Pass ☐ Fail |
| 4.3 | POST to `log-attendance` with a `timestamp` that falls on a Saturday/Sunday | Returns `200 {"message":"Weekend — scan ignored"}`, no row inserted | ☐ Pass ☐ Fail |
| 4.4 | Add a row to `holidays` for today's date, then POST a scan | Returns `200 {"message":"Holiday (<label>) — scan ignored"}`, no row inserted | ☐ Pass ☐ Fail |
| 4.5 | POST a scan with a `timestamp` before the active academic term's `start_date` or after `end_date` | Returns `200` with `"Before term start — scan ignored"` or `"After term end — scan ignored"`, no row inserted | ☐ Pass ☐ Fail |
| 4.6 | POST to `log-attendance` with a garbage `timestamp` (e.g. `"not-a-date"`, empty string, or a year outside 2000–2100) | `parseInstant()` rejects it — returns `400 {"error":"Invalid timestamp"}`, not a crash or silently-wrong date | ☐ Pass ☐ Fail |
| 4.7 | POST to any of the 4 edge functions with a malformed JSON body (e.g. truncated `{"sid":`) | Returns clean `400 {"error":"Invalid JSON body"}` — never a 500 stack trace | ☐ Pass ☐ Fail |
| 4.8 | POST to `log-attendance` with valid JSON but missing `sid`/`scan_id`/`timestamp` | Returns `400 {"error":"Missing required fields"}` | ☐ Pass ☐ Fail |
| 4.9 | POST a scan for an `sid` that doesn't exist (or is `status != 'active'`) in `students` | Returns `404 {"error":"Student not found"}` | ☐ Pass ☐ Fail |

---

## 5. Auth

| # | Step | Expected Result | Pass / Fail |
|---|---|---|---|
| 5.1 | POST to `log-attendance`/`get-enrollment-job`/`update-enrollment-job` with the correct `x-device-secret` | Request is processed normally | ☐ Pass ☐ Fail |
| 5.2 | POST to the same endpoints with a wrong/missing `x-device-secret` | Returns `401 {"error":"Unauthorized"}` for all three | ☐ Pass ☐ Fail |
| 5.3 | POST to `mark-absent` with the correct `x-cron-secret` | Request is processed normally | ☐ Pass ☐ Fail |
| 5.4 | POST to `mark-absent` with a wrong/missing `x-cron-secret` | Returns `401 {"error":"Unauthorized"}` | ☐ Pass ☐ Fail |
| 5.5 | Attempt to self-register a new account via public Supabase Auth signup (or the login page, if it exposes a signup path) against the cloud project | Rejected — `enable_signup = false` and `external_email_enabled` is scoped to sign-in only | ☐ Pass ☐ Fail |
| 5.6 | Log in as a valid `auth.users` account that has **no** matching `profiles` row (or a row with a null `role`) | Redirected to `/unauthorized`, not defaulted to `teacher` | ☐ Pass ☐ Fail |
| 5.7 | Log in as `super_admin` | Sidebar/mobile nav shows all pages: Attendance, Students, Devices, Academic, Enrollment, Promotion, Users | ☐ Pass ☐ Fail |
| 5.8 | Log in as `admin` | Sees Attendance, Students, Academic, Promotion, Users — **no** Devices or Enrollment nav items; direct navigation to `/devices` or `/enrollment` redirects to `/unauthorized` | ☐ Pass ☐ Fail |
| 5.9 | Log in as `teacher` | Sees only Attendance and Students, both read-only and scoped to their `assigned_class`; direct navigation to any admin-only route redirects to `/unauthorized` | ☐ Pass ☐ Fail |
| 5.10 | As `teacher`, try to view attendance/students for a class other than `assigned_class` (e.g. by manipulating filters/URL params) | Data stays scoped server-side to their class regardless of client-side params | ☐ Pass ☐ Fail |
| 5.11 | Leave the dashboard idle past the 10-minute inactivity timeout | Session is force-logged-out (`session-manager.tsx`) | ☐ Pass ☐ Fail |
| 5.12 | Open the dashboard in a second browser tab while already logged in | Cross-tab reuse guard (`app_session_active` sessionStorage flag) signs the user out of the new tab | ☐ Pass ☐ Fail |
| 5.13 | Fail login 3 times with a wrong password | Client-side lockout triggers for 5 minutes (localStorage-based) | ☐ Pass ☐ Fail |

---

## 6. Enrollment

| # | Step | Expected Result | Pass / Fail |
|---|---|---|---|
| 6.1 | As `super_admin`, create a `register` enrollment job for a student + finger slot (`fin1` or `fin2`) via `/enrollment` | Job row created with `status = 'pending'` | ☐ Pass ☐ Fail |
| 6.2 | Device polls `get-enrollment-job` with the matching `class_name` | Returns the pending job, marks it `in_progress`, device begins the fingerprint capture sequence | ☐ Pass ☐ Fail |
| 6.3 | Complete the fingerprint capture on the device | Device calls `update-enrollment-job` with `status: "completed"`, `fid`, `finger_slot`, `student_id` | ☐ Pass ☐ Fail |
| 6.4 | Check the `students` row afterward | `fin1` or `fin2` column now holds the assigned sensor `fid` | ☐ Pass ☐ Fail |
| 6.5 | Check the device's local fid map (`/fid_map.csv` on SPIFFS) | New `fid,uniqueId,role,name` line matches the enrolled student | ☐ Pass ☐ Fail |
| 6.6 | Create a `delete` enrollment job for that same student/slot | Job processes, device clears the sensor template at that `fid` | ☐ Pass ☐ Fail |
| 6.7 | Check the `students` row after the delete completes | `fin1`/`fin2` reset to `0` (column is NOT NULL) | ☐ Pass ☐ Fail |
| 6.8 | Check the fid map after delete | Corresponding SPIFFS fid-map entry removed/cleared | ☐ Pass ☐ Fail |
| 6.9 | Trigger `register-master` (master finger enrollment) | Job's `note` field is used as the display name (`isMaster` path in `get-enrollment-job`), device enrolls a `role = master` mapping | ☐ Pass ☐ Fail |
| 6.10 | Poll `get-enrollment-job` for a class with no pending jobs | Returns `200 {"job": null}` | ☐ Pass ☐ Fail |

---

## 7. mark-absent

| # | Step | Expected Result | Pass / Fail |
|---|---|---|---|
| 7.1 | With an active term and some students not scanned today, trigger `mark-absent` (manually via curl or wait for the cron) | All active students without a `present` row today get an `absent` row (`scan_id = null`) | ☐ Pass ☐ Fail |
| 7.2 | Re-run `mark-absent` immediately a second time (same day) | **Idempotent** — the `upsert(..., { onConflict: "sid,date", ignoreDuplicates: true })` means no duplicate rows and no error, response still `200` | ☐ Pass ☐ Fail |
| 7.3 | Run `mark-absent` on a Saturday/Sunday (or simulate via a wrong-day test project) | Returns `200 {"message":"Weekend — absent marking skipped"}`, no rows inserted | ☐ Pass ☐ Fail |
| 7.4 | Add today to `holidays`, then run `mark-absent` | Returns `200` with the holiday-skip message, no rows inserted | ☐ Pass ☐ Fail |
| 7.5 | Run `mark-absent` when no academic term is `status = 'active'`, or today is outside the active term's date range | Returns `404 {"error":"No active academic term"}` or the before/after-term skip message, as appropriate | ☐ Pass ☐ Fail |
| 7.6 | Confirm the cloud cron fires on schedule | `select jobname, schedule, command from cron.job;` shows `mark-absent-daily` at `0 15 * * *` (15:00 UTC = 15:00 Ghana time), using the Vault-based URL/secret lookup | ☐ Pass ☐ Fail |
| 7.7 | Wait for (or manually trigger) a real scheduled firing and check `cron.job_run_details` | Job ran successfully (status `succeeded`), matching the manual test in 7.1 | ☐ Pass ☐ Fail |

---

## 8. Offline Queue Durability

| # | Step | Expected Result | Pass / Fail |
|---|---|---|---|
| 8.1 | Disconnect the device's WiFi (or block outbound access), then scan a finger | Scan is captured locally — pushed to the in-memory `memQueue` and persisted to `/queue.txt` on SPIFFS | ☐ Pass ☐ Fail |
| 8.2 | Power-cycle the device while still offline | Queued entry in `/queue.txt` survives the reboot (SPIFFS persistence) | ☐ Pass ☐ Fail |
| 8.3 | Reconnect WiFi | `flushQueue()` drains `/queue.txt`, POSTing each entry to `log-attendance`; successfully-sent entries are removed from the file | ☐ Pass ☐ Fail |
| 8.4 | Confirm the queued scan(s) land in `attendance` with their **original** scan timestamp, not the reconnect time | `timestamp` in the payload was captured at scan time, not flush time | ☐ Pass ☐ Fail |
| 8.5 | Simulate > 200 scans queued while offline (in-memory cap) | `memQueue` drops oldest entries past `QUEUE_MAX_ENTRIES` (200), logged via `"memQueue full ... dropping oldest"` | ☐ Pass ☐ Fail |
| 8.6 | Simulate the SPIFFS queue approaching 1000 entries / 256 KB | `trimSPIFFSQueue_locked()` caps the file at `QUEUE_MAX_SPIFFS_ENTRIES`/`QUEUE_MAX_SPIFFS_BYTES`, dropping oldest entries first | ☐ Pass ☐ Fail |
| 8.7 | Leave a device offline for > 7 days (or fake an old timestamp in a queued entry) | Entries older than `QUEUE_MAX_AGE_MS` (7 days) are discarded rather than sent stale | ☐ Pass ☐ Fail |

---

## 9. OTA

| # | Step | Expected Result | Pass / Fail |
|---|---|---|---|
| 9.1 | Upload a build named `OLAG-v<version>.bin`, version higher than the device's current `FIRMWARE_VERSION`, to the private `firmware` Storage bucket (README → Releasing firmware) | Device's OTA check (`checkAndApplyOTA`) asks `firmware-latest`, gets the new version and a signed URL, and downloads the `.bin` | ☐ Pass ☐ Fail |
| 9.2 | Confirm the OTA download uses `certs.h`'s CA bundle | No TLS errors connecting to `tvlbcknirasvtwkikkpf.supabase.co` for the check or the download (see Section 2) | ☐ Pass ☐ Fail |
| 9.3 | Let the OTA flash complete | Device reboots and serial log shows the new `FIRMWARE_VERSION` | ☐ Pass ☐ Fail |
| 9.4 | Upload a build named for a **different** `SYSTEM_TYPE` (e.g. `CWSA-v9.9.9.bin`) and no newer `OLAG-v...` build | `firmware-latest` ignores it; device logs `No newer firmware available` and downloads nothing | ☐ Pass ☐ Fail |
| 9.5 | Device already on the latest version, re-check for updates | Logs `"No newer firmware available"`, no download attempted | ☐ Pass ☐ Fail |
| 9.6 | Confirm device continues normal attendance operation immediately after an OTA update | No manual re-provisioning needed — WiFi creds/class config persisted through the update | ☐ Pass ☐ Fail |

---

## 10. Cloud Infrastructure

| # | Step | Expected Result | Pass / Fail |
|---|---|---|---|
| 10.1 | Check enabled extensions on the cloud project | `pg_cron` and `pg_net` both enabled (Dashboard → Database → Extensions) | ☐ Pass ☐ Fail |
| 10.2 | Check edge function secrets | `CRON_SECRET` present (Dashboard → Edge Functions → Secrets, digest only). `SCAN_TIME_WINDOW_ENFORCE` present. `DEVICE_SHARED_SECRET` **absent** (deleted 2026-12-02; every device runs 1.14.0 with its own key) | ☐ Pass ☐ Fail |
| 10.3 | Check Vault secrets backing the cron job | `select name from vault.secrets where name in ('supabase_project_url','cron_secret');` returns both | ☐ Pass ☐ Fail |
| 10.4 | Check all 5 edge functions are deployed | `log-attendance`, `get-enrollment-job`, `update-enrollment-job`, `mark-absent`, `firmware-latest` all present in Dashboard → Edge Functions | ☐ Pass ☐ Fail |
| 10.5 | Check frontend reads cloud env | `NEXT_PUBLIC_SUPABASE_URL` on Vercel points at `https://tvlbcknirasvtwkikkpf.supabase.co`, not localhost | ☐ Pass ☐ Fail |
| 10.6 | Check cloud auth `site_url`/redirect URLs | Match `https://olag-attendance.vercel.app` (plus localhost for local dev) | ☐ Pass ☐ Fail |
| 10.7 | Confirm the Cloudflare tunnel is fully retired | `cloudflared` service stopped/disabled locally; tunnel deleted from the Cloudflare Zero Trust dashboard; no device still points at a `trycloudflare.com` URL | ☐ Pass ☐ Fail |
| 10.8 | Confirm `frontend/.env.example` is accurate and up to date | Documents `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` with no real values committed | ☐ Pass ☐ Fail |

---

## Sign-off

- [ ] All sections above passed, or failures triaged and accepted with a documented reason.
- [ ] Tested by: ______________________  Date: ______________________
- [ ] Cloud project ref tested against: `tvlbcknirasvtwkikkpf`
- [ ] Frontend URL tested against: `https://olag-attendance.vercel.app`
- [ ] Firmware version tested: ______________________
