# Firmware 1.13 Bench Checklist

Bench checks for the `oled-and-reliability` branch (firmware 1.2.0 → 1.13.2, plus the
enrollment backend/dashboard changes). Everything below compiles (arduino-cli, ESP32
core 3.3.7, 94% of the app partition) and the backend logic was tested against an
in-memory database and PGlite, but **none of it has run on hardware yet**.

Do the [rollout steps in the README](../README.md#rolling-out-the-enrollment-fixes--firmware-113-order-matters)
first, then flash one device over USB with Serial Monitor open (115200 baud).

Fill in the Pass/Fail column as you go. Firmware 1.14.0 (each device's own key, no compiled-in secret) has its own checks in [section 7](#7-device-key-1140); on 1.14.0, sections 5.6 and 6.11 test a key the server doesn't accept instead of a wrong `DEVICE_SECRET`.

---

## 1. Scan queue (1.2.0)

| # | Step | Expected Result | Pass / Fail |
|---|---|---|---|
| 1.1 | Online, scan an enrolled student once | Serial shows **one** `POST -> code=200` for that `scan_id` (1.1.5 sent it twice) and `Queue cleared.` | ☐ Pass ☐ Fail |
| 1.2 | Unplug the router, scan 3 different students, plug it back in | All 3 rows appear on the dashboard within ~30 s of reconnecting | ☐ Pass ☐ Fail |
| 1.3 | With a backlog queued (step 1.2, router still off), power-cycle the device, then restore WiFi | Backlog still sends after the reboot | ☐ Pass ☐ Fail |
| 1.4 | Mark a student `inactive` in the dashboard, then scan them | Serial: `rejected for good (code=404)`; scan log has a `DROPPED (HTTP 404)` line; it is **not** retried every 15 s | ☐ Pass ☐ Fail |
| 1.5 | Set every academic term inactive, scan, re-activate the term within a few minutes | Serial shows 503 and `Keeping it`; the scan is logged once the term is active | ☐ Pass ☐ Fail |

## 2. Late offline scans vs mark-absent (backend)

| # | Step | Expected Result | Pass / Fail |
|---|---|---|---|
| 2.1 | Take a device offline before 15:00 UTC, scan a student, keep it offline until after mark-absent has run (15:00), then reconnect | The student's row for today flips from `absent` to `present` with the scan's time (it used to stay absent) | ☐ Pass ☐ Fail |
| 2.2 | Scan an already-present student again after the cooldown | Still one row; response code `duplicate` | ☐ Pass ☐ Fail |

## 3. Master finger + portal (1.4.0)

| # | Step | Expected Result | Pass / Fail |
|---|---|---|---|
| 3.1 | Scan the master finger once and lift | LED steady yellow, OLED `CONFIRM?`; nothing else happens | ☐ Pass ☐ Fail |
| 3.2 | Wait 8 s | OLED `CANCELLED`, LED back to blue | ☐ Pass ☐ Fail |
| 3.3 | Scan master, **keep the finger on the sensor** | Does **not** open the portal (needs a lift and a second press) | ☐ Pass ☐ Fail |
| 3.4 | Scan master, lift, scan master again within 8 s | `CONFIRMED`, yellow flashes, then the `SETUP` screen (AP name + `Open 192.168.4.1`, **no password**) | ☐ Pass ☐ Fail |
| 3.5 | Scan master, then scan a student within 8 s | Confirmation cancels; the student's scan is processed normally | ☐ Pass ☐ Fail |
| 3.6 | Open the portal, connect nothing for 5 minutes | Device restarts into normal operation by itself | ☐ Pass ☐ Fail |
| 3.7 | Open the portal, connect a phone, load `/log` | Scan log streams; the page responds quickly (not once per second) | ☐ Pass ☐ Fail |
| 3.8 | (1.13.4) On the setup page, type a password, tap **Show**, keep typing, tap **Hide** | Password appears as typed (no auto-capital or autocorrect), the keyboard stays up and new characters go on the end; **Hide** masks it again | ☐ Pass ☐ Fail |

## 4. Enrollment (1.5.0 – 1.7.0, dashboard)

| # | Step | Expected Result | Pass / Fail |
|---|---|---|---|
| 4.1 | Enroll a student's Finger 1 into a free slot | `PRESS 1/2` → `REMOVE` → `PRESS 2/2` → `ENROLLED` + full name; job `Completed`; `fin1` set | ☐ Pass ☐ Fail |
| 4.2 | Enroll, but press two different fingers | `MISMATCH`; job `Failed` with a plain-words reason on the enrollment page | ☐ Pass ☐ Fail |
| 4.3 | Enroll, press nothing | `TIMED OUT` after 20 s; job `Failed` | ☐ Pass ☐ Fail |
| 4.4 | In the dashboard, enroll another student into a slot that's already used | Dialog warns `Sensor slot N is already used by …` with **Overwrite slot N / Pick another slot**; nothing is queued until you choose | ☐ Pass ☐ Fail |
| 4.5 | Pick a slot the dashboard thinks is free but the sensor holds (e.g. a master slot from before this release, or set a student's fin to 0 by SQL) and enroll without ticking "Allow overwriting" | Device shows `OCCUPIED`, does **not** overwrite; job fails "Sensor slot already holds a fingerprint" | ☐ Pass ☐ Fail |
| 4.6 | Repeat 4.5 with "Allow overwriting an occupied slot" ticked | Enrollment proceeds and replaces the template | ☐ Pass ☐ Fail |
| 4.7 | Enroll both fingers of one student, then delete **Finger 2** | Device deletes only Finger 2's slot (`REMOVED`, `Slot N` = fin2's slot); Finger 1 still scans | ☐ Pass ☐ Fail |
| 4.8 | Run Clear all on a device | `ERASED` for 5 s; every student of that device shows no fingers on the dashboard | ☐ Pass ☐ Fail |
| 4.9 | Start an enrollment job, pull the device's power right after `ENROLLED`, power it back on | The job still ends `Completed` (report retried from flash, or the job is re-delivered and recognised) — never stuck `In progress` | ☐ Pass ☐ Fail |

## 5. Watchdog + OTA (1.8.0, 1.9.0, 1.13.2)

| # | Step | Expected Result | Pass / Fail |
|---|---|---|---|
| 5.1 | Keep WiFi up but block the Supabase host (e.g. router firewall rule), then scan | Within ~1 min the idle screen says `No server` and the `N queued` banner shows; Serial shows WiFi re-associations every 60 s; after ~5 min the device reboots by itself | ☐ Pass ☐ Fail |
| 5.2 | Remove the block | Queue drains, banner clears, `Online` | ☐ Pass ☐ Fail |
| 5.3 | With the `firmware` Storage bucket empty, reboot | About 10 s after `WiFi connected` (1.13.4+; a random 0–120 s on older builds), Serial: `OTA: No firmware published.` | ☐ Pass ☐ Fail |
| 5.4 | Upload any build renamed `OLAG-v1.0.0.bin` (a **lower** version than the device's) to the bucket and reboot | Serial: `OTA: Current=1.13.2  Latest=1.0.0`, `OTA: No newer firmware available.`; nothing flashed. Delete the file afterwards | ☐ Pass ☐ Fail |
| 5.5 | Bump `FIRMWARE_VERSION` to `1.13.3`, Export Compiled Binary, upload it as `OLAG-v1.13.3.bin` (see README → Releasing firmware) and reboot | `OTA UPDATE` with a rising %, `Rebooting...`, device comes back on `v1.13.3`. Serial `OTA: Binary size =` shows the file's real size, **not** `-1` | ☐ Pass ☐ Fail |
| 5.6 | Give the device a key the server doesn't accept (on 1.14.0: **Replace key…** on the Devices page without entering it; on 1.13.x: a build with a wrong `DEVICE_SECRET`) and reboot | Serial: `OTA: firmware-latest returned 401`; nothing downloaded | ☐ Pass ☐ Fail |
| 5.7 | (1.13.4) With a newer build in the bucket, boot the device with the router off; turn the router on after a minute | No OTA lines while offline. About 10 s after the device reconnects: `OTA: Current=… Latest=…`, `OTA: waiting …ms before downloading` (under 30000), then `OTA UPDATE` | ☐ Pass ☐ Fail |
| 5.8 | (1.13.4) Keep WiFi up but block the Supabase host (as in 5.1) and reboot; remove the block after a minute | `OTA: no answer; asking again in 300s or when back online`; once the queue drains (`Online`), the check runs again within ~10 s and gets an answer | ☐ Pass ☐ Fail |

## 6. OLED (1.10.0 – 1.13.1)

| # | Step | Expected Result | Pass / Fail |
|---|---|---|---|
| 6.1 | Power on | Clean screen (no noise) → `v1.13.2` + class name → idle clock | ☐ Pass ☐ Fail |
| 6.2 | Idle screen | Correct local time (Ghana = UTC), class name, `Online` | ☐ Pass ☐ Fail |
| 6.3 | Leave untouched for 2 minutes, then touch the sensor | Panel turns off; any finger turns it back on | ☐ Pass ☐ Fail |
| 6.4 | Scan a student online | `CHECKING` + first name in the same instant as the green LED, staying up until `PRESENT` replaces it (~1–2 s); `PRESENT` then stays ~3 s (1.14.0) | ☐ Pass ☐ Fail |
| 6.5 | Scan on a Saturday / a holiday (or temporarily add today as a holiday) | `NOT LOGGED` + `Weekend` / `Holiday` | ☐ Pass ☐ Fail |
| 6.6 | Scan the same student again within 60 s | `COOLDOWN` + name + seconds left, counting down on repeat scans | ☐ Pass ☐ Fail |
| 6.7 | Scan an unenrolled finger | `NO MATCH` | ☐ Pass ☐ Fail |
| 6.8 | Offline scan | `SAVED` + name + `Offline` (never `CHECKING`) | ☐ Pass ☐ Fail |
| 6.9 | Queue a backlog offline, reconnect, watch the screen | The flushed backlog does **not** flash old `PRESENT` cards | ☐ Pass ☐ Fail |
| 6.10 | Give a student a name with an accent or curly apostrophe (e.g. `Akosua O’Neil`, `Adèle`) and scan | Rendered as plain ASCII (`O'Neil`, `Adele`), no garbage characters | ☐ Pass ☐ Fail |
| 6.11 | Give the device a key the server doesn't accept (see 5.6) | `AUTH FAIL` screen; scans still queue and go through once the right key is entered (`SETKEY`; on 1.13.x, a reflash) | ☐ Pass ☐ Fail |
| 6.12 | Unplug the fingerprint sensor and boot | `NO SENSOR` | ☐ Pass ☐ Fail |
| 6.13 | Unplug the OLED and boot | Device works normally, headless | ☐ Pass ☐ Fail |

---

## 7. Device key (1.14.0)

Needs the backend from README rollout step 8 and the Devices page key button (step 9). Flash 1.14.0 over USB with the Serial Monitor open (115200 baud, line ending **Newline**). Compiled with arduino-cli and ESP32 core 3.3.7; not yet run on hardware.

| # | Step | Expected Result | Pass / Fail |
|---|---|---|---|
| 7.1 | Boot freshly flashed 1.14.0 (no key in NVS) | Serial: `Device key: not set`; screen `NO KEY`; no `POST ->` lines in Serial | ☐ Pass ☐ Fail |
| 7.2 | Scan an enrolled finger with no key | `SAVED` + name + `No key`; the scan stays queued (`N queued`) | ☐ Pass ☐ Fail |
| 7.3 | Stay online with no key for 10+ minutes | No `server unreachable` messages, no watchdog reboot, no WiFi re-associate loop | ☐ Pass ☐ Fail |
| 7.4 | Send `SETKEY` with a line cut short (63 characters) | `SETKEY: expected 64 hex characters…`; `KEYINFO` still says not set | ☐ Pass ☐ Fail |
| 7.5 | Devices page → key button → **Set up key…** → paste the `SETKEY …` line | `Key saved. Fingerprint: xxxxxxxx`, same as the page; `NO KEY` clears within seconds; the queued scan from 7.2 goes through | ☐ Pass ☐ Fail |
| 7.6 | Scan again | `PRESENT`; the new attendance row has `source_device_id` = this device and `received_at` set | ☐ Pass ☐ Fail |
| 7.7 | `KEYINFO`, then power-cycle and watch boot | `KEYINFO` prints the same fingerprint; boot prints `Device key: set, fingerprint …` (kept in NVS) | ☐ Pass ☐ Fail |
| 7.8 | **Replace key…** on the Devices page, don't enter it, scan | `AUTH FAIL`; scans queue; `SETKEY` with the new line clears it and they go through | ☐ Pass ☐ Fail |
| 7.9 | Scan a finger whose student is now on **another** device (e.g. promoted, finger still on this sensor) | `NOT LOGGED` + `Wrong device`; later scans of other students still go through (queue not stuck) | ☐ Pass ☐ Fail |
| 7.10 | Upload a higher test build (e.g. `OLAG-v1.14.1.bin`) and power-cycle | Updates over the air using its key; after the reboot `KEYINFO` shows the same fingerprint | ☐ Pass ☐ Fail |
| 7.11 | `CLEARKEY` | `Key removed…`; `NO KEY` again; Devices page still shows the key until **Remove key…** | ☐ Pass ☐ Fail |
| 7.12 | Scan with the server slowed or blocked (e.g. Wi-Fi up, internet unplugged at the router) | `CHECKING`, then `SAVED` + `Sends later` (as soon as the send fails, at most ~6 s) for ~2 s; the scan goes through once the internet is back |
| 7.13 | Scan a student who will be refused (e.g. **Wrong device**, or on a holiday) | `CHECKING`, then `NOT LOGGED` + reason stays ~4 s |
| 7.14 | Scan the same student again after the 60 s cooldown (a duplicate for the day), including straight after reconnecting from 7.12 | `CHECKING`, then `PRESENT` + `Already in` (not `SAVED`) |
| 7.15 | (1.15.0) With a key set, master finger twice to open the setup page; try to join `Attendance-Setup` with `setup1234` | Refused (wrong password) |
| 7.16 | Join it with **Setup Wi-Fi password** from Devices → key button | Joins; `192.168.4.1` opens the setup page |
| 7.17 | `CLEARKEY`, then open the setup page again | `setup1234` works again (no key = default) |
