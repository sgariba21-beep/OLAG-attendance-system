# ESP32 Fingerprint Attendance System

Biometric classroom attendance tracking system. ESP32 devices with R503 fingerprint sensors record student attendance; a Next.js dashboard backed by Supabase provides real-time reporting and management.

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
│                  update-enrollment-job, mark-absent                   │
│  PostgreSQL + Auth + Realtime + Vault                                 │
│  pg_cron 15:00 UTC ──pg_net──▶ mark-absent (x-cron-secret)            │
└───────────────────────────────────────────────────────────────────────┘
```

Devices talk straight to the Supabase edge functions over HTTPS; there is no server of ours in between (the Cloudflare Tunnel and local Supabase instance from the first deployment are retired). Each device holds the shared device secret in its gitignored `secrets.h` and validates the server certificate against `certs.h`.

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
| Firmware updates | OTA from this repo's GitHub releases (tags `OLAG-v<version>`) |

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
- **Scans:** `SCANNED` + name, then the server's verdict (`PRESENT`, or `NOT LOGGED` with the reason); `SAVED` when offline; `COOLDOWN`, `NO MATCH`, `NOT MAPPED`.
- **Enrollment:** `PRESS 1/2` → `REMOVE` → `PRESS 2/2` → `ENROLLED`, or the exact failure; delete and clear-all results.
- **Setup:** the master finger must be scanned **twice within 8 s** (`CONFIRM?`) to open the setup portal, which shows the AP name and address and closes itself after 5 idle minutes.
- **Problems:** `NO SENSOR`, `AUTH FAIL` (server rejects this device's `DEVICE_SECRET` — reflash it), `NO CLASS` (set the class in the portal), `OTA UPDATE` with progress.

---

## Database Schema

All tables use RLS with service-role-only policies. All data access from Next.js uses `createAdminClient()` (service role key).

```sql
-- Academic terms
academic        (id, term, year, status, start_date, end_date)

-- Students
students        (id, sid, fullname, form, class, fin1, fin2, status, device_id, created_at)

-- One ESP32 per classroom
devices         (id, form, class)

-- Attendance records (present/absent), written by log-attendance or mark-absent.
-- One row per student per day: unique (sid, date); scan_id unique. A late
-- offline scan replaces mark-absent's "absent" placeholder for that day.
attendance      (id, sid→students, academic_id→academic, device_id→devices, date, time, status, scan_id)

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
| `/students` | All (teacher: read-only) | Student roster. Teachers see only their class with no edit controls. |
| `/devices` | super_admin | ESP32 device registry — form and class per device. |
| `/academic` | super_admin, admin | Academic terms (with dates) and school holidays. |
| `/enrollment` | super_admin | Fingerprint enrollment job queue — register, delete, clearall commands sent to devices. Failed jobs show the reason in plain words; jobs the device never confirmed are re-sent (shown as "Retry N"). Enrolling into a slot that's already in use asks before overwriting. |
| `/promotion` | super_admin, admin | Bulk year-end promotion — moves students to the next form, resets finger slots, deactivates final-year students. |
| `/users` | super_admin | Dashboard account management — create/edit/delete accounts, assign roles. At least one super_admin must always exist. |
| `/unauthorized` | — | Shown when a user navigates to a page their role can't access. |

---

## Device Authentication

ESP32 devices send an `x-device-secret` header on every call to `log-attendance`, `get-enrollment-job` and `update-enrollment-job`; the functions compare it with the `DEVICE_SHARED_SECRET` edge-function secret. The firmware's copy lives in the gitignored `firmware/ClassAttendance_Current_RTC/secrets.h`. A device whose secret doesn't match gets 401s, keeps its scans queued, and shows `AUTH FAIL` (firmware ≥ 1.13) until it's reflashed.

The 15:00 UTC pg_cron job calls `mark-absent` through pg_net with an `x-cron-secret` header (not `Authorization`, which the gateway strips), checked against the `CRON_SECRET` edge-function secret. The cron job reads the secret and the project URL from Vault (`cron_secret`, `supabase_project_url`), so neither is in migration history.

All four functions are deployed with `verify_jwt = false` (devices and pg_net send no JWT). Deploying with the default `verify_jwt = true` makes every device call fail with 401.

---

## Session Behaviour

- Sessions use Supabase Auth cookies managed entirely server-side.
- `frontend/components/session-manager.tsx` enforces a 10-minute inactivity timeout client-side.
- A `sessionStorage` flag (`app_session_active`) guards against cross-tab session reuse — navigating to the dashboard in a new tab signs the user out.
- Login rate-limiting: 3 failed attempts trigger a 5-minute client-side lockout (stored in `localStorage`).

---

## Key Files

```
OLAG-attendance-system/
├── README.md                                    ← you are here
├── firmware/ClassAttendance_Current_RTC/
│   ├── ClassAttendance_Current_RTC.ino          ← ESP32 firmware
│   ├── certs.h                                  ← pinned TLS root/intermediate CAs
│   └── secrets.example.h                        ← copy to secrets.h (gitignored)
├── backend/
│   └── supabase/
│       ├── config.toml                          ← function settings (verify_jwt = false), auth config
│       ├── functions/                           ← log-attendance, get-enrollment-job,
│       │                                          update-enrollment-job, mark-absent
│       └── migrations/                          ← all DB migrations (apply in order)
├── docs/                                        ← test checklists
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

Copy `firmware/ClassAttendance_Current_RTC/secrets.example.h` to `secrets.h` and set `DEVICE_SECRET` (must match the `DEVICE_SHARED_SECRET` edge-function secret). Open `ClassAttendance_Current_RTC.ino` in Arduino IDE with the libraries listed under [Firmware](#firmware), select the ESP32 board, and upload. On first boot the device opens the `Attendance-Setup` WiFi portal for the network credentials and class.

---

## Rolling out the enrollment fixes + firmware 1.13 (order matters)

| Step | Status |
|---|---|
| 1. Apply migrations `20261013120000_enrollment_jobs_reliability`, `20261013120100_clearall_resets_student_slots`, `20261013120200_enrollment_jobs_allow_overwrite` (in that order) | ✅ Applied 2026-10-15 (cloud versions `20261015100600`, `…100614`, `…100623`); verified with a rolled-back smoke test |
| 2. Deploy edge functions `get-enrollment-job`, `update-enrollment-job`, `log-attendance` (all `verify_jwt = false`, as in `config.toml`) | ✅ Deployed 2026-10-15 (each now v2) |
| 3. Deploy the dashboard — must come **after** step 2: the new dashboard records a finger's slot on delete jobs, and only the new `get-enrollment-job` sends that to devices safely (as `delete_fid`) | ✅ Deployed 2026-10-15: `OLAG-hardening` fast-forwarded to `oled-and-reliability` (`9e8615b`), production deployment built from it |
| 4. Flash or OTA-release the firmware (tag `OLAG-v1.13.1`) | ⏳ Pending — bench-test first |

**How the dashboard deploys:** the Vercel project `olag-attendance` is connected to this repo, but pushing to `OLAG-hardening` only builds a **preview**. Production (`olag-attendance.vercel.app`) is a manual step: in Vercel, redeploy the branch's latest deployment to Production (or create a production deployment from that commit), so it builds with the production environment variables.

Devices on older firmware keep working against the new backend in the meantime: they ignore the new response fields, retry the new 503 for "no active term", and their late offline scans now replace the 15:00 absent mark.

Bench checklist: [`docs/firmware-1.13-bench-checklist.md`](docs/firmware-1.13-bench-checklist.md).
