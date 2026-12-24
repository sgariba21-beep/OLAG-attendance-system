# ESP32 Fingerprint Attendance System

Biometric classroom attendance tracking system. ESP32 devices with R503 fingerprint sensors record student attendance; a Next.js dashboard backed by Supabase provides real-time reporting and management.

## Documentation

| Guide | For |
|---|---|
| [Setup and operations guide](docs/setup-guide.md) | Whoever runs the system: cloud services, building and flashing devices, enrollment, bench testing, going live, firmware updates, term and year-end jobs, troubleshooting, secrets |
| [Super admin manual](docs/manual-super-admin.md) | Super admin accounts: every dashboard page, enrollment, promotion, accounts |
| [Admin manual](docs/manual-admin.md) | Admin accounts: attendance, students, terms and holidays, promotion |
| [Teacher manual](docs/manual-teacher.md) | Teacher accounts: reading their class's attendance and the classroom device |
| [Firmware bench checklist](docs/firmware-1.13-bench-checklist.md) · [End-to-end checklist](docs/e2e-testing-checklist.md) | Testing a device or a release |

Print-ready PDFs of the four guides are in [`docs/pdf/`](docs/pdf/). After editing a guide, rebuild them with `npm install` then `npm run build` in that folder; the build uses the Chrome or Edge already on the computer.

This README is the technical reference: architecture, schema, auth model and file layout.

---

## Architecture

```
┌─────────────────────────────┐            ┌─────────────────────────────┐
│       ESP32 Devices         │            │     Next.js Dashboard       │
│  R503 sensor (+ OLED)       │            │  Vercel                     │
│  One device per classroom   │            │  olag-attendance.vercel.app │
└────────────┬────────────────┘            └────────────┬────────────────┘
             │ HTTPS, TLS-pinned (certs.h)              │ server-side only
             │ x-device-secret                          │ (service role / auth cookies)
             ▼                                          ▼
┌───────────────────────────────────────────────────────────────────────┐
│  Supabase cloud project  tvlbcknirasvtwkikkpf                         │
│  Edge Functions: log-attendance, get-enrollment-job,                  │
│                  update-enrollment-job, mark-absent,                  │
│                  firmware-latest                                      │
│  PostgreSQL + Auth + Realtime + Vault + Storage (firmware builds)     │
│  pg_cron 15:00 UTC ──pg_net──▶ mark-absent (x-cron-secret)            │
└───────────────────────────────────────────────────────────────────────┘
```

Devices talk straight to the Supabase edge functions over HTTPS; there is no server of ours in between (the Cloudflare Tunnel and local Supabase instance from the first deployment are retired). Each device holds its own key in its flash (NVS), set once over USB serial with `SETKEY` (firmware ≥ 1.14.0; older builds compiled one shared secret in from a gitignored `secrets.h`), and validates the server certificate against `certs.h`.

**Why server-side only auth?** The dashboard never talks to Supabase from the browser: every query runs in Next.js server components, server actions and API routes (the live-update streams are server-side SSE routes too), so no Supabase key or session token is exposed to the client.

---

## Tech Stack

| Layer | Technology |
|---|---|
| Firmware | Arduino (ESP32), FreeRTOS, R503 fingerprint library, ArduinoJson, SH1106 OLED (Adafruit SH110X + GFX) |
| Database | Supabase cloud (PostgreSQL 17), pg_cron + pg_net, Vault |
| Device API | Supabase Edge Functions (Deno) |
| Frontend | Next.js App Router on Vercel, shadcn/ui, TailwindCSS |
| Auth | Supabase Auth (server-side only, sign-up disabled) |
| Firmware updates | OTA from the private Supabase Storage bucket `firmware` via the `firmware-latest` edge function (files `OLAG-v<version>.bin`) — see [Releasing firmware](#releasing-firmware-ota) |

> **Note on Next.js version:** This project uses a version with breaking API changes from standard Next.js. The `middleware.ts` convention is not used — middleware logic lives in `frontend/proxy.ts` and its matcher explicitly excludes `/api` routes so device handlers are not redirected. Read `frontend/AGENTS.md` before writing any Next.js code.

---

## Hardware

### Components

| Component | Spec |
|---|---|
| Microcontroller | ESP32 (dual-core, 240 MHz) |
| Fingerprint Sensor | R503 Capacitive |
| RTC Module | DS3231 |
| Display (optional) | 1.3" SH1106 128×64 I²C OLED at 0x3C (a 0.96" SSD1306 also works — set `OLED_PANEL_SH1106 0`). The firmware runs headless if it's missing. |

### Wiring

| Signal | ESP32 Pin |
|---|---|
| R503 TX → ESP32 RX | GPIO 16 |
| R503 RX → ESP32 TX | GPIO 17 |
| DS3231 SDA | GPIO 21 |
| DS3231 SCL | GPIO 22 |
| OLED SDA | GPIO 21 (shared I²C bus with the DS3231) |
| OLED SCL | GPIO 22 (shared I²C bus with the DS3231) |

### Firmware

Arduino libraries: Adafruit Fingerprint Sensor Library, RTClib, **ArduinoJson v7.x** (v6 won't compile), Adafruit GFX, and **Adafruit SH110X** (or Adafruit SSD1306 for a 0.96" panel). Board: ESP32 Dev Module, default 4 MB partition scheme (the 1.13.x build uses ~94% of the app partition).

Compile-time settings at the top of `ClassAttendance_Current_RTC.ino`:

| Setting | Default | Meaning |
|---|---|---|
| `OLED_PANEL_SH1106` | `1` | `1` = 1.3" SH1106, `0` = 0.96" SSD1306. The two controllers are not interchangeable. |
| `OLED_NAME_DISPLAY` | `"first"` | Name on scan cards: `full`, `first`, `initial_last`, `sid` or `none`. Enrollment cards always show the full name. |
| `OLED_TZ_OFFSET_MIN` | `0` | Clock offset from UTC (Ghana: 0). The RTC keeps UTC. |

What the device shows:

- **Idle:** clock, class name, `Online` / `Offline` / `No server`; while scans can't get through, `N queued` (and `(M lost)` if any were lost for good). The panel sleeps after 2 minutes and wakes on any finger.
- **Scans:** `CHECKING` + name until the server answers (usually 1–3 s, at most 6 s), then its verdict: `PRESENT` for 3 s (with `Already in` if the student was already present today), or `NOT LOGGED` with the reason for 4 s; `SAVED` + `Sends later` as soon as a send fails, or if no answer came in time (the scan stays queued); `SAVED` when offline; `COOLDOWN`, `NO MATCH`, `NOT MAPPED`.
- **Enrollment:** `PRESS 1/2` → `REMOVE` → `PRESS 2/2` → `ENROLLED`, or the exact failure; delete and clear-all results.
- **Setup:** the master finger must be scanned **twice within 8 s** (`CONFIRM?`) to open the setup portal, which shows the AP name and address and closes itself after 5 idle minutes. From firmware 1.15.0 a device with a key protects the portal's Wi-Fi with its own password, derived from the key (HMAC-SHA256 of the key's hash; `setupPortalPassword()` in the firmware and `frontend/lib/devices-server.ts`, which must stay identical) and shown to super admins on the Devices page; `setup1234` only before a key is set.
- **Problems:** `NO SENSOR`, `NO KEY` (no device key yet: `SETKEY` over USB), `AUTH FAIL` (the server rejects this device's key: enter the current one with `SETKEY`), `NO CLASS` (set the class in the portal), `OTA UPDATE` with progress.
- **Scan verdicts** besides `PRESENT`: `NOT LOGGED` with `Not on roster`, `Wrong device` (the student is enrolled on another device), `Clock wrong` / `Too old` (the scan's time is far from the server's), `Weekend`, `Holiday`, `Before term` / `After term`; `SAVED` with `Offline`, `No server` or `No key` when no answer can come yet.

---

## Database Schema

All tables use RLS with service-role-only policies. All data access from Next.js uses `createAdminClient()` (service role key).

```sql
-- Academic terms
academic        (id, term, year, status, start_date, end_date)

-- Students
students        (id, sid, fullname, form, class, fin1, fin2, status, device_id, created_at)

-- One ESP32 per classroom. secret_hash = SHA-256 of the device's own key
-- (NULL = no key yet: it can't send anything); the key itself is never stored.
devices         (id, form, class, secret_hash, secret_set_at)

-- Attendance records (present/absent), written by log-attendance or mark-absent.
-- One row per student per day: unique (sid, date); scan_id unique. A late
-- offline scan replaces mark-absent's "absent" placeholder for that day.
-- date/time = the device's clock; received_at = when the server wrote the row
-- (NULL before 2026-12); device_id = the STUDENT's device; source_device_id =
-- the device that sent the scan (NULL = a mark-absent row, or a scan from
-- before per-device keys).
attendance      (id, sid→students, academic_id→academic, device_id→devices, date, time, status, scan_id,
                 received_at, source_device_id→devices)

-- Remote fingerprint enrollment queue. dispatched_at/attempts drive re-delivery
-- of jobs stuck in_progress; last_error is the failure reason; allow_overwrite is
-- the operator's approval to replace a template already in the sensor slot.
-- completed/failed are terminal (enrollment_jobs_status_guard trigger).
enrollment_jobs (id, device_id→devices, student_id→students, finger_slot, command, status, fid, note,
                 dispatched_at, attempts, last_error, allow_overwrite, created_at)

-- School holidays (excluded from mark-absent cron)
holidays        (id, date, label)

-- Dashboard user roles (one row per auth.users entry)
profiles        (id→auth.users, role, assigned_class)
```

### Migrations

All migrations are in `backend/supabase/migrations/`. Locally: `supabase migration up` or `supabase db reset`. On the cloud project, new migrations are applied one by one, in filename order (SQL editor, the Supabase MCP, or `supabase db push`); each file runs in its own transaction.

---

## Auth & RBAC

Authentication uses Supabase Auth. Role-based access is enforced via the `profiles` table.

### Account Types

| Role | Access |
|---|---|
| `super_admin` | Everything — devices, enrollment, promotion, academic, students, attendance, user management |
| `admin` | Students, academic, promotion, attendance — no devices or enrollment |
| `teacher` | Read-only attendance and students, scoped to their `assigned_class` only |

### How it works

- `frontend/lib/supabase/dal.ts` exports `verifySession()` and `requireRole(...roles)`.
- `verifySession()` is `cache()`-wrapped — multiple calls per render cycle hit the DB once.
- `requireRole()` calls `verifySession()` and redirects to `/unauthorized` if the role doesn't match.
- Every page and every server action calls `requireRole()` at the top.
- Route handlers under `app/api` can't redirect, so the two live-update streams call `requireApiRole()` (`frontend/lib/supabase/api-auth.ts`) instead: 401 when signed out, 403 without a profile row or with the wrong role. `/api/enrollment-stream` is super_admin only; `/api/realtime-stream` needs any dashboard role.
- The dashboard layout calls `verifySession()` and passes `role` to the sidebar and mobile nav, which filter their nav items accordingly.
- Teachers have an `assigned_class` (e.g. `"Form 3 Science 1"`) stored in `profiles`. Attendance and student data is filtered server-side to that class before rendering.

### Creating the first super_admin

After running migrations, insert a profile row for the existing Supabase Auth user:

```sql
insert into profiles (id, role)
values ('<auth-user-uuid>', 'super_admin');
```

Additional accounts are created through the `/users` page in the dashboard.

---

## Dashboard Pages

| Route | Access | Description |
|---|---|---|
| `/attendance` | All | Attendance records with date, term, student, class filters. Teachers see only their class and can filter by student. |
| `/students` | All (teacher: read-only) | Student roster. Teachers see only their class with no edit controls. Admins and super admins can bulk-import students from .xlsx or .csv (columns `Full name`, `School ID`, `Form`, `Class`): the dialog shows the required column names before a file can be chosen, refuses a file without them, and previews every row (ready / problem / already exists) before one atomic insert. Existing School IDs are skipped, never changed. Parsing runs in the browser (`fflate` for .xlsx); the checks run again server-side (`lib/student-import.ts`, `students/_actions`). |
| `/devices` | super_admin | ESP32 device registry — form and class per device. The key button on each device sets up its own key (shown once as a `SETKEY …` line for the device's Serial Monitor; only its SHA-256 is stored), replaces it or removes it; the header counts devices with their own key. A key takes effect at once: until it's entered on the device, that device's scans wait in its queue (AUTH FAIL). Deleting a device with students, attendance or enrollment jobs linked is a cascade delete behind two confirmations (a count of what goes, then typing the device's name, re-checked server-side): the device's students and all their attendance and enrollment jobs go with it; attendance its other-class (promoted) students took on it is kept with `device_id` cleared. Runs as sequential deletes from `devices/_actions` (no transaction), each step idempotent, so a retry finishes an interrupted delete. |
| `/academic` | super_admin, admin | Academic terms (with dates) and school holidays. |
| `/enrollment` | super_admin | Fingerprint enrollment job queue — register, delete, clearall commands sent to devices. Failed jobs show the reason in plain words; jobs the device never confirmed are re-sent (shown as "Retry N"). Enrolling into a slot that's already in use asks before overwriting. |
| `/promotion` | super_admin, admin | Bulk year-end promotion — moves students to the next form, resets finger slots, deactivates final-year students. One write for the whole school: everyone moves or nobody does (`lib/promotion.ts`). |
| `/users` | super_admin | Dashboard account management — create/edit/delete accounts, assign roles, see each account's two-step status and reset it (lost phone). At least one super_admin must always exist. |
| `/mfa` | super_admin, admin | Second sign-in step: set up an authenticator app (QR code) the first time, then enter its 6-digit code at each sign-in. |
| `/unauthorized` | — | Shown when a user navigates to a page their role can't access. |

---

## Device Authentication

ESP32 devices send an `x-device-secret` header on every call to `log-attendance`, `get-enrollment-job`, `update-enrollment-job` and `firmware-latest`. The header carries **the device's own key**: 64 hex characters, made on the Devices page (shown once) and stored on the device in NVS with `SETKEY` over USB serial (firmware ≥ 1.14.0). `backend/supabase/functions/_shared/auth.ts` hashes the header with SHA-256 and looks it up in `devices.secret_hash`, so the server knows exactly which device is calling and never stores the key itself. That device may only log its own students (`students.device_id`), fetch and report only its own enrollment jobs, and is recorded as `attendance.source_device_id`. A key read out of one device is therefore useless for any other class, and **Replace key…** on the Devices page kills it at once.

There is **no shared device secret**. Firmware ≤ 1.13.x had one compiled in (`DEVICE_SECRET` from a gitignored `secrets.h`, matched against a `DEVICE_SHARED_SECRET` edge-function secret). It was deleted from the project on 2026-12-02 and its code path removed from the functions; devices on 1.13.x can't connect any more and need 1.14.0 plus a key.

A device whose key matches nothing gets 401s, keeps its scans queued, and shows `AUTH FAIL` until its current key is entered. A device with no key sends nothing and shows `NO KEY`.

`log-attendance` also refuses, with **422** (final for the firmware, which drops the scan and carries on; any other error would stall its whole queue):

| `code` | When |
|---|---|
| `wrong_device` | The student belongs to another device. Also what a promoted student gets on their old classroom's device until enrolled on the new one. |
| `clock_ahead` | The scan's time is more than 10 minutes ahead of the server. |
| `too_old` | The scan's time is more than 8 days old (devices drop queued scans after 7). |

The two time checks are enforced because the `SCAN_TIME_WINDOW_ENFORCE` edge-function secret is `true` (set 2026-12-02). Without it they are only logged, as `scan_time_window` warnings in the function's logs. Either way, every row's `received_at` minus its `date`/`time` shows how late a scan was uploaded. Error bodies never carry database messages; the detail goes to the function logs.

The 15:00 UTC pg_cron job calls `mark-absent` through pg_net with an `x-cron-secret` header (not `Authorization`, which the gateway strips), checked (constant-time) against the `CRON_SECRET` edge-function secret. The cron job reads the secret and the project URL from Vault (`cron_secret`, `supabase_project_url`), so neither is in migration history.

All five functions are deployed with `verify_jwt = false` (devices and pg_net send no JWT). Deploying with the default `verify_jwt = true` makes every device call fail with 401.

---

## Session Behaviour

- Sessions use Supabase Auth cookies managed entirely server-side.
- `frontend/components/session-manager.tsx` enforces a 10-minute inactivity timeout client-side.
- A `sessionStorage` flag (`app_session_active`) guards against cross-tab session reuse — navigating to the dashboard in a new tab signs the user out.
- **Two-step sign-in (TOTP) for `super_admin` and `admin`.** `verifySession()` (and `requireApiRole()`) sends such an account to `/mfa` until the session's assurance level is `aal2`. `/mfa` either sets up an authenticator (Supabase MFA `enroll`: QR code + key, confirmed with a first code) or asks for the current code (`challengeAndVerify`). Teachers don't use it. A super admin can reset another account's factors on the Accounts page (lost phone).
- **12-hour sign-in limit, server-side.** `proxy.ts` ends any session whose password step is over `SESSION_MAX_HOURS` (12) old and sends it to `/login?expired=1`; `verifySession()` and `requireApiRole()` refuse it too. The age comes from the session token's own `amr` times, which a refresh does not change. (Until 2026-12-24 it used the account's `last_sign_in_at`, so each new sign-in by the real user also renewed a copied cookie.)
- **httpOnly session cookies.** Every cookie bridge (`lib/supabase/server.ts`, `proxy.ts`, `api/signin`, `api/signout`) sets them httpOnly via `withHttpOnly()`; nothing in the browser reads them.
- **Server-side sign-in throttle** (migration `20261203120000_signin_throttle`): `/api/signin` counts failures by email (SHA-256 only) and IP in `signin_failures`. 5 per email+IP, 10 per email, or 30 per IP within 15 minutes → `429` until the oldest is 15 minutes old. A success clears that email+IP. Error messages never say whether an email exists.
- The login page's own 3-attempt, 5-minute lockout (`localStorage`) stays as a convenience on top.
- New passwords: at least 12 characters with letters and digits (`passwordProblem()` in `lib/supabase/session-policy.ts`, checked on account creation).

All of these rules live in `frontend/lib/supabase/session-policy.ts`.

---

## Key Files

```
OLAG-attendance-system/
├── README.md                                    ← you are here
├── firmware/ClassAttendance_Current_RTC/
│   ├── ClassAttendance_Current_RTC.ino          ← ESP32 firmware
│   └── certs.h                                  ← pinned TLS root/intermediate CAs
├── backend/
│   ├── supabase/
│   │   ├── config.toml                          ← function settings (verify_jwt = false), auth config
│   │   ├── functions/                           ← log-attendance, get-enrollment-job,
│   │   │                                          update-enrollment-job, mark-absent,
│   │   │                                          firmware-latest; _shared/ (device auth, JSON helpers)
│   │   └── migrations/                          ← all DB migrations (apply in order)
│   └── scripts/                                 ← check-firmware-latest.sh, test-device-auth.sh (local stack only;
│                                                  CI runs it: .github/workflows/backend-tests.yml)
├── docs/                                        ← setup guide, role manuals, test checklists
├── hardware/                                    ← PCB (KiCad) and enclosure (FreeCAD/3MF)
└── frontend/
    ├── proxy.ts                                 ← Next.js middleware (NOT middleware.ts)
    ├── AGENTS.md                                ← read before writing any Next.js code
    ├── app/
    │   ├── (auth)/login/                        ← login page
    │   ├── (dashboard)/                         ← all protected pages
    │   │   ├── layout.tsx                       ← verifySession, passes role to nav
    │   │   ├── attendance/
    │   │   ├── students/
    │   │   ├── devices/
    │   │   ├── academic/
    │   │   ├── enrollment/
    │   │   ├── promotion/
    │   │   └── users/
    │   ├── api/
    │   │   ├── signin/                          ← sets Supabase auth cookies
    │   │   └── signout/                         ← clears Supabase auth cookies
    │   └── unauthorized/                        ← access denied page
    ├── lib/
    │   └── supabase/
    │       ├── dal.ts                           ← verifySession, requireRole, UserRole
    │       ├── api-auth.ts                      ← requireApiRole (route handlers)
    │       ├── session-policy.ts                ← 12 h limit, MFA roles, httpOnly cookies, password rule
    │       └── server.ts                        ← createAuthClient, createAdminClient
    └── components/
        ├── sidebar.tsx                          ← desktop nav, role-filtered
        ├── mobile-bottom-nav.tsx                ← mobile nav, role-filtered
        └── session-manager.tsx                  ← inactivity timeout + sessionStorage guard
```

---

## Getting Started

Production runs on the Supabase cloud project `tvlbcknirasvtwkikkpf` and the Vercel deployment at `https://olag-attendance.vercel.app`. For local development:

### 1. Start Supabase (local)

```bash
cd backend
supabase start
supabase migration up
```

Insert a super_admin profile row (see [Creating the first super_admin](#creating-the-first-super_admin)).

### 2. Run the dashboard

Copy `frontend/.env.example` to `frontend/.env.local` and fill in the project URL, anon key and service-role key (local or cloud), then:

```bash
cd frontend
npm install
npm run dev
```

The dashboard is available at `http://localhost:3000`.

### 3. Flash a device

Open `ClassAttendance_Current_RTC.ino` in Arduino IDE with the libraries listed under [Firmware](#firmware), select the ESP32 board, and upload. No secret goes into the build. On first boot the device opens the `Attendance-Setup` WiFi portal for the network credentials and class. Then give it its key: on the dashboard's Devices page, use the device's key button → **Set up key…**, and paste the `SETKEY …` line it shows into the Arduino IDE Serial Monitor (115200 baud, line ending **Newline**). The device answers `Key saved. Fingerprint: …`, which must match the page. Until then it shows `NO KEY` and keeps its scans queued.

---

## Releasing firmware (OTA)

Builds from 1.14.0 carry no secret (each device's key lives in its NVS and survives OTA updates). Builds of 1.13.x and older had the shared `DEVICE_SECRET` compiled in, so the bucket, `firmware`, stays **private** and builds are never committed. Firmware ≥ 1.13.2 checks for an update once per boot. From 1.13.4 the check runs from `loop()` once the device is online (WiFi up, server not known unreachable) for `OTA_SETTLE_MS` (10 s), so a device that boots offline checks as soon as it connects; 1.13.2–1.13.3 checked only if WiFi was up at boot, after a random 0–120 s delay:

1. The device POSTs its `SYSTEM_TYPE` and version to `firmware-latest`, with its `x-device-secret`.
2. The function finds the highest `OLAG-v<major>.<minor>.<patch>.bin` in the bucket and answers with its name and a signed download URL valid for 10 minutes. Files named any other way are ignored.
3. If that version is strictly newer than its own, the device waits a random 0–30 s (`OTA_DOWNLOAD_JITTER_MS`: devices that come online together, after a power cut or a router restart, don't all pull ~1.2 MB at once), then downloads it from Storage (same host, same certificates), shows `OTA UPDATE` with progress, flashes it and reboots. Scanning keeps working until the reboot.

To release a build:

1. Bump `FIRMWARE_VERSION` in `ClassAttendance_Current_RTC.ino`. (Devices only take a **strictly higher** version, so every release needs a new number, even for a one-line fix.)
2. Arduino IDE → **Sketch → Export Compiled Binary**. Take `build/esp32.esp32.esp32/ClassAttendance_Current_RTC.ino.bin` from the sketch folder — not the `.merged.bin` or `.bootloader.bin` next to it. (`build/` is gitignored.)
3. Rename it `OLAG-v<version>.bin` (e.g. `OLAG-v1.13.3.bin`) and upload it to the **top level** of the bucket in the Supabase dashboard → Storage → `firmware` (not inside a folder, or it is ignored).
4. Check it before any device sees it:

   ```bash
   bash backend/scripts/check-firmware-latest.sh
   ```

   It asks for a device key (not echoed; or set `OLAG_DEVICE_KEY`) — keep the key of a bench device for this — then asks `firmware-latest` what a device would be told, downloads that build and checks the things the ESP32 depends on (a known size, not chunked, a genuine app image). It ends with `OK: a device can flash this.` and prints neither the key nor the download link.
5. Power-cycle **one** device and watch the Serial Monitor (115200 baud): `OTA: Current=… Latest=…`, then `OTA UPDATE` with a rising percentage on the OLED, then a reboot onto the new version. Once that works, the rest update on their next boot.

Things to know:

- **Devices check once per boot**, not on a timer. A device that stays powered for weeks takes a new build the next time it restarts (a power cut, or unplug/replug it). A check that got no answer (link or TLS failure, 5xx, 429) doesn't count: it is asked again on coming back online, or every 5 minutes (`OTA_RETRY_MS`). A 4xx such as 401 does count; asking again would get the same answer.
- **Devices never downgrade.** Deleting a bad build doesn't roll anything back; upload a fixed build with a higher version instead. Deleting the newest file only stops devices that haven't updated yet from taking it.
- **Firmware 1.13.1 and older** still look for updates on GitHub and can't reach them. Each of those devices needs one USB flash to 1.13.2; after that, updates arrive over the air.
- **A device's key** is changed with **Replace key…** on the Devices page plus `SETKEY` over USB on that device; no reflash. A device whose key the server doesn't accept is refused by `firmware-latest` too, so it can't update itself until the key is fixed.
- **Moving a 1.13.x device to 1.14.0** needs one USB visit anyway (flash 1.14.0, then `SETKEY`). Taken over the air instead, 1.14.0 boots with no key and shows `NO KEY` until `SETKEY`.
- **If an update fails** the device keeps running the old firmware and tries again on its next boot: the new image is written to a spare partition, and the device only switches to it after the whole download checks out. Serial prints the reason (`OTA: firmware-latest returned 401`, `Binary download returned …`, `Update.end error: …`).
- Old builds can stay in the bucket; only the newest one is offered. Builds are small (~1.2 MB) and the bucket accepts files up to 4 MiB.

---

## Rolling out the enrollment fixes + firmware 1.13 (order matters)

| Step | Status |
|---|---|
| 1. Apply migrations `20261013120000_enrollment_jobs_reliability`, `20261013120100_clearall_resets_student_slots`, `20261013120200_enrollment_jobs_allow_overwrite` (in that order) | ✅ Applied 2026-10-15 (cloud versions `20261015100600`, `…100614`, `…100623`); verified with a rolled-back smoke test |
| 2. Deploy edge functions `get-enrollment-job`, `update-enrollment-job`, `log-attendance` (all `verify_jwt = false`, as in `config.toml`) | ✅ Deployed 2026-10-15 (each now v2) |
| 3. Deploy the dashboard — must come **after** step 2: the new dashboard records a finger's slot on delete jobs, and only the new `get-enrollment-job` sends that to devices safely (as `delete_fid`) | ✅ Deployed 2026-10-15: `OLAG-hardening` fast-forwarded to `oled-and-reliability` (`9e8615b`), production deployment built from it |
| 4. Apply migration `20261101120000_firmware_bucket`, then deploy edge function `firmware-latest` (`verify_jwt = false`) | ✅ Applied and deployed 2026-11-01 (cloud migration version `20261101164756`; `firmware-latest` v1). Bucket `firmware` is private, empty, no storage policies; the function answers 405 to GET and 401 to a missing or wrong secret. The authenticated path and the download are still unchecked — they need a build in the bucket, see [Releasing firmware](#releasing-firmware-ota) |
| 5. Flash firmware 1.13.2 over USB — devices on 1.13.1 or older look for updates on GitHub and can't reach them, so this one goes by cable. Later releases go over the air ([Releasing firmware](#releasing-firmware-ota)) | ⏳ Pending — bench-test first ([checklist](docs/firmware-1.13-bench-checklist.md)); then do a first over-the-air release (a rebuilt `OLAG-v1.13.3.bin`) on that one device |
| 6. Deploy edge function `update-enrollment-job` (`verify_jwt = false`): when a register completes, any other record on that device still naming the slot (a student whose finger was overwritten, or the same student's other finger) is cleared, so two records never claim one slot. Goes with the dashboard's slot autofill, which also stops counting a master whose slot a student's finger overwrote | ✅ Deployed 2026-11-17 (`update-enrollment-job` v3); answers 405/401 as before. Not yet exercised by a real overwrite |
| 7. Release firmware 1.13.4 over the air: the setup portal gets a **Show/Hide** button on the WiFi password; the OTA check runs once the device is online (a device that boots offline checks when it connects; an unanswered check is retried), with a 0–30 s wait before a download instead of 0–120 s before every check (1.13.3 was the OTA test build) | ⏳ Pending — build and upload `OLAG-v1.13.4.bin` ([Releasing firmware](#releasing-firmware-ota)); bench checks 3.8, 5.3, 5.7, 5.8. Devices on 1.13.3 take it with the old timing (0–120 s, and only if online at boot) |
| 8. Per-device keys, backend: apply migration `20261202120000_device_keys_and_scan_receipts`, then deploy all five edge functions (they now share `functions/_shared/`; `verify_jwt = false` as before). At the time devices could still use the shared secret until each got its own key | ✅ Applied and deployed 2026-12-02 (cloud migration version `20261202104442`; `log-attendance` v3, `get-enrollment-job` v3, `update-enrollment-job` v4, `firmware-latest` v2, `mark-absent` v2). Each answers 401 to a missing or wrong secret and 405 to GET; no errors in the function logs. The own-key path is tested in CI (`.github/workflows/backend-tests.yml`) and against a local stack, not yet in production. `SCAN_TIME_WINDOW_ENFORCE` was set later (step 11) |
| 9. Per-device keys, dashboard: the Devices page's key button (set up / replace / remove a device's key) | ✅ Merged to `main` 2026-12-02, after step 8. Don't key a device until it runs firmware 1.14.0 (`SETKEY`), or its scans wait with AUTH FAIL until the key is removed |
| 10. Firmware 1.14.0 on every device, each with its own key: flash over USB, then Devices page → **Set up key…** → `SETKEY` in the Serial Monitor (the devices aren't in classrooms yet, so this happens before they go live) | 🔶 Bench-tested on one device 2026-12-02: passed, except a duplicate scan showed `SAVED` (the verdict missed the then 4 s window: the reconnect clock sync ran before the send, and the device's own TLS handshake is 1–3 s). Fixed the same day (scans flushed before the clock sync, `CHECKING` up to 6 s, a failed send switches to `SAVED` at once, duplicates show `PRESENT` + `Already in`); re-check 7.12 and 7.14. 1 of 8 devices keyed; the rest still to flash and key |
| 11. Switch the shared secret off: delete the `DEVICE_SHARED_SECRET` edge-function secret (no device in a classroom yet, so it can go now: the unkeyed devices get 1.14.0 and a key before going live anyway); set `SCAN_TIME_WINDOW_ENFORCE=true` (the bench scan reached the server 2.9 s after its device time). Done by hand in the Supabase dashboard (Edge Functions → Secrets). Pre-1.14 builds in the `firmware` bucket and `build/` then hold a dead secret and can be deleted at leisure | ✅ Done 2026-12-02: `DEVICE_SHARED_SECRET` deleted (the old secret now gets 401 from every function) and `SCAN_TIME_WINDOW_ENFORCE=true` set. The functions' shared-secret code path was then removed from the repo (step 12). Local `secrets.h` and `build/` deleted; pre-1.14 builds in the `firmware` bucket still to delete by hand (Storage → `firmware`) |
| 12. Redeploy the four device functions (`log-attendance`, `get-enrollment-job`, `update-enrollment-job`, `firmware-latest`) without the removed shared-secret path | ✅ Deployed 2026-12-03 (`log-attendance` v6, `get-enrollment-job` v6, `update-enrollment-job` v7, `firmware-latest` v5; `mark-absent` unchanged). Each answers 401 to no key or a wrong key and 405 to GET; no errors in the function logs. Version numbers also step up when edge-function secrets change, without new code |
| 13. Login hardening: apply migration `20261203120000_signin_throttle`, then merge the dashboard (two-step sign-in for admin/super_admin, 12-hour sign-in limit, httpOnly cookies, server-side sign-in throttle, 12-character passwords). Supabase Authentication → Multi-Factor → TOTP must be enabled (the default) | ✅ Done 2026-12-03: migration applied (cloud version `20261203070203`; the public key can't read the table or call its functions) and merged to `main`. Every admin and super admin sets up an authenticator app at their next sign-in |
| 14. Firmware 1.15.0: the setup portal's Wi-Fi password is per device (derived from its key, shown on the Devices page; `setup1234` only before a key). Merge the dashboard (shows the password), then upload `OLAG-v1.15.0.bin` (over the air from 1.14.0) | 🔶 Dashboard merged 2026-12-03 (Devices → key button shows the password). Firmware compiled and the derivation cross-checked against OpenSSL; still to do: bench checks 7.15–7.17, then flash or upload `OLAG-v1.15.0.bin` |

**How the dashboard deploys:** the Vercel project `olag-attendance` is connected to this repo. **Pushing to `main` deploys to production** (`olag-attendance.vercel.app`) automatically, with the production environment variables — seen on 2026-11-01, when merging the OTA work into `main` produced a production deployment within seconds. Pushing any other branch (`oled-and-reliability`, `OLAG-hardening`) only builds a **preview**. A deployment from another branch can still be promoted by hand: in Vercel, redeploy it to Production. So treat a push to `main` as a release: anything under `frontend/` goes live. (Changes to `backend/` and `firmware/` don't — those are deployed separately, see above.)

**What firmware 1.13.2 changes** (it builds on 1.13.1, so everything in the table above still applies):

- **OTA works.** Updates used to be looked up in this repo's GitHub releases; the repo is private and devices asked GitHub anonymously, so every check got a 404 and no device could ever update itself. Updates now come from the private `firmware` bucket via `firmware-latest`, authenticated with the device secret ([Releasing firmware](#releasing-firmware-ota)). Devices no longer contact GitHub at all.
- **Fewer ways to lose a whole fleet to a certificate change.** `certs.h` used to trust Supabase only through one Google intermediate certificate (WE1); if Supabase's certificate had come from a different intermediate, every device would have gone offline (queueing scans, unable to sync) until reflashed. It now also holds Google's two root certificates and Let's Encrypt's, and the GitHub certificates are gone. Checked against Supabase's live certificate with WE1 removed.

Devices on older firmware keep working against the new backend in the meantime: they ignore the new response fields, retry the new 503 for "no active term", and their late offline scans now replace the 15:00 absent mark.

Bench checklist: [`docs/firmware-1.13-bench-checklist.md`](docs/firmware-1.13-bench-checklist.md).
