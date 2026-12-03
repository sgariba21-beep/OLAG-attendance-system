# OLAG Attendance System — Setup and Operations Guide

This guide is for the person who owns and runs the system: the one who builds and flashes devices, holds the secrets, and fixes things when they break. It covers everything from an empty classroom to a working device, plus the jobs that come round every term and every year.

For using the dashboard day to day, see the manuals:

- [Super admin manual](manual-super-admin.md)
- [Admin manual](manual-admin.md)
- [Teacher manual](manual-teacher.md)

For the technical design (database schema, auth model, file layout) see the [README](../README.md).

---

## Contents

1. [How the system fits together](#1-how-the-system-fits-together)
2. [What you need](#2-what-you-need)
3. [The cloud services](#3-the-cloud-services)
4. [Setting up the school in the dashboard](#4-setting-up-the-school-in-the-dashboard)
5. [Building a device](#5-building-a-device)
6. [Flashing the firmware](#6-flashing-the-firmware)
7. [First boot and device setup](#7-first-boot-and-device-setup)
8. [Enrolling fingerprints](#8-enrolling-fingerprints)
9. [Bench testing](#9-bench-testing)
10. [Installing and going live](#10-installing-and-going-live)
11. [Updating firmware over the air](#11-updating-firmware-over-the-air)
12. [Routine jobs](#12-routine-jobs)
13. [Troubleshooting](#13-troubleshooting)
14. [Secrets and security](#14-secrets-and-security)
15. [Quick reference](#15-quick-reference)

---

## 1. How the system fits together

```
 Classroom device (ESP32 + R503 sensor + OLED)
        │  HTTPS, checked with each device's own key
        ▼
 Supabase (project tvlbcknirasvtwkikkpf)
   • edge functions: log-attendance, get-enrollment-job,
     update-enrollment-job, mark-absent, firmware-latest
   • database, logins, firmware storage
   • a timer that runs mark-absent at 15:00 every day
        ▲
        │  server-side only
 Dashboard (Next.js on Vercel)  →  https://olag-attendance.vercel.app
```

- **One device per classroom.** Each student's fingerprint is stored on their class's device. A scan sends the student's School ID to Supabase, which records them present.
- **Absences are automatic.** At 15:00 (Ghana time, which is UTC) on school days, everyone who hasn't scanned is marked absent. A scan that was saved offline and arrives later replaces the absent mark.
- **The dashboard** is where students, devices, terms, holidays, fingerprint enrollment and accounts are managed, and where attendance is read.
- **Devices keep working offline.** Scans are saved on the device and sent when the connection returns, even after a power cut.

Where everything lives:

| What | Where |
|---|---|
| Source code | GitHub: `sgariba21-beep/OLAG-attendance-system` (private) |
| Database, edge functions, firmware storage | Supabase project `tvlbcknirasvtwkikkpf` |
| Dashboard hosting | Vercel project `olag-attendance` |
| Device firmware | `firmware/ClassAttendance_Current_RTC/` |
| Enclosure and circuit board files | `hardware/` |
| Test checklists | `docs/firmware-1.13-bench-checklist.md`, `docs/e2e-testing-checklist.md` |

---

## 2. What you need

**Access**

- Owner access to the GitHub repository, the Supabase project and the Vercel project.
- A super admin account on the dashboard.
- The key of one bench device, for the firmware check script ([section 11](#11-updating-firmware-over-the-air)). Keep it in a password manager. Other device keys don't need keeping: a lost key is replaced from the Devices page. See [Secrets and security](#14-secrets-and-security).

**Software on your computer**

- Arduino IDE 2 with the ESP32 board package (builds so far used ESP32 core 3.3.x).
- Arduino libraries:
  - Adafruit Fingerprint Sensor Library
  - RTClib
  - **ArduinoJson version 7** (version 6 won't compile)
  - Adafruit GFX
  - Adafruit SH110X (or Adafruit SSD1306 if you use a 0.96" display)
- Git, and Git Bash on Windows (for the firmware check script).
- A USB data cable for the ESP32.

**For each device**

- ESP32 development board, R503 fingerprint sensor, DS3231 clock module **with its coin-cell battery**, and optionally a 1.3" SH1106 OLED display.
- The carrier board, a 3D-printed enclosure, M3 screws and heat-set inserts.
- A 5 V power supply.
- A phone, for the device's setup page.

---

## 3. The cloud services

All of this is already set up and running. This section is what you need to look after it.

### 3.1 Supabase

- **Edge functions** (Supabase dashboard → Edge Functions): `log-attendance`, `get-enrollment-job`, `update-enrollment-job`, `mark-absent`, `firmware-latest`. All five must be deployed with **JWT verification off** (`verify_jwt = false`), because devices and the timer don't send a login token. If one is redeployed with the default setting, every device call to it fails with 401.
- **Edge function secrets** (Edge Functions → Secrets):
  - `SCAN_TIME_WINDOW_ENFORCE` = `true` — refuses scans timed more than 10 minutes ahead of the server or more than 8 days old (the device shows `Clock wrong` / `Too old`). Delete it to only log those instead.
  - There is **no** device secret here: each device has its own key, made on the Devices page. (`DEVICE_SHARED_SECRET`, used by firmware 1.13.x and older, was deleted on 2026-12-02; don't add it back.)
  - `CRON_SECRET` — checked by `mark-absent`.
- **Vault** holds `cron_secret` (the same value as `CRON_SECRET`) and `supabase_project_url`, which the 15:00 timer uses.
- **Storage** has a private bucket, `firmware`, for over-the-air updates.
- **Sign-up is disabled.** Accounts are only created from the dashboard's Accounts page (or, for the very first one, by hand; see 4.1).

To check the 15:00 absent marking is running, open the SQL editor and run:

```sql
select status, start_time, return_message
from cron.job_run_details
order by start_time desc
limit 5;
```

Every day should show `succeeded`: the job runs daily, and on weekends and holidays the function runs and skips. For what the function decided (for example "Holiday — absent marking skipped"), look at the `mark-absent` logs under Edge Functions.

### 3.2 Changing the backend

- **Database changes** go in `backend/supabase/migrations/` and are applied to the cloud project one by one, in filename order (SQL editor, `supabase db push`, or the Supabase MCP).
- **Edge function changes** are deployed with JWT verification off, as above.
- Record what you applied and when in the README's rollout table.

### 3.3 Vercel (the dashboard)

- **Pushing to `main` deploys to production automatically.** Anything under `frontend/` that reaches `main` goes live within a minute or two.
- Pushing any other branch only builds a preview.
- To roll back, open the Vercel project → Deployments, pick the last good production deployment and promote it.
- The dashboard needs three environment variables in Vercel: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY` (see `frontend/.env.example`). The service-role key is a master key to the database; it must never be given a `NEXT_PUBLIC_` name.

---

## 4. Setting up the school in the dashboard

Do these in order. Steps 4.2 onwards are explained screen by screen in the [super admin manual](manual-super-admin.md).

### 4.1 The first super admin (only once, ever)

Already done for OLAG. If you ever start from an empty project:

1. Supabase dashboard → Authentication → Users → **Add user**, with an email and password.
2. Copy the new user's ID, then in the SQL editor run:

   ```sql
   insert into profiles (id, role) values ('<the user id>', 'super_admin');
   ```

3. Sign in to the dashboard. Every other account is created from **Accounts**.

### 4.2 The academic term

**Academic → Terms → Add term.** Choose the term, type the year (for example `2026/2027`), and set the **start and end dates**. Then click **Set active**.

- Only one term is active at a time. Scans and absences are recorded against it.
- With dates set, scans and absences outside them are ignored (holidays between terms).
- **With no active term, devices can't record anything.** They keep the scans and retry until a term is active.

### 4.3 Holidays

**Academic → Holidays → Add holiday** for each public holiday and school break day in the term. On those days scans aren't recorded and nobody is marked absent. Weekends are skipped automatically.

### 4.4 Devices (one per classroom)

**Devices → Add device.** Enter the **Form** (for example `2`) and the **Class name** (for example `Science 1`). The dialog shows "Displays as: **2 Science 1**". Write that text down; you will type it into the device in [section 7](#7-first-boot-and-device-setup).

Use the **same class names in every form** (`Science 1` in Form 1, 2 and 3). Year-end promotion moves students to the next form's device with the same class name.

### 4.5 Students

**Students → Add student** for each one: full name, School ID and class. Or add a whole class list at once with **Students → Import**, from an Excel (.xlsx) or CSV file whose first row has the columns **Full name**, **School ID**, **Form** and **Class**. The dialog shows the column names and checks every row before anything is added (details in the admin and super admin manuals). The School ID is what the device sends when the student scans, so **get it right before enrolling the fingerprint** (see the warning in 12.3).

### 4.6 Accounts

**Accounts → Add account** for each admin and teacher. Teachers need an **Assigned class**; they only see that class. Passwords need at least 12 characters, with letters and numbers.

Admins and super admins (you included) sign in in two steps: the password, then a 6-digit code from an authenticator app. The first sign-in after this feature went live shows a QR code to scan; have an app such as Google Authenticator, Microsoft Authenticator or Authy on your phone. It's on by default in Supabase (Authentication → Multi-Factor → TOTP must stay enabled).

---

## 5. Building a device

### 5.1 Parts and wiring

| Signal | ESP32 pin |
|---|---|
| R503 TX → ESP32 RX | GPIO 16 |
| R503 RX → ESP32 TX | GPIO 17 |
| DS3231 SDA and OLED SDA (shared) | GPIO 21 |
| DS3231 SCL and OLED SCL (shared) | GPIO 22 |

- The carrier board seats the ESP32 and has keyed connectors for the sensor, the clock and display group, and the 5 V input.
- **Fit the DS3231's coin cell.** Without it the clock resets at every power cut and stays blank until the device reaches the internet.
- The OLED is optional: the device works without one.
- Two displays are supported, and they are **not interchangeable** in the firmware: the 1.3" SH1106 (the default) and the 0.96" SSD1306. Note which one you fitted.

### 5.2 Enclosure

Print-ready files are in `hardware/CAD files/` (base, lid, and an outer shell for the display version). The FreeCAD source is there too. Melt the M3 heat-set inserts into the print with a soldering iron, then screw the lid on. Leave the enclosure open until the bench test passes.

---

## 6. Flashing the firmware

1. Open `firmware/ClassAttendance_Current_RTC/ClassAttendance_Current_RTC.ino` in Arduino IDE.
2. **No secret goes into the build** (firmware 1.14.0 and later). Each device gets its own key after flashing ([section 7](#7-first-boot-and-device-setup), step 6). An old `secrets.h` in the folder is ignored.
3. **Settings at the top of the sketch:**

   | Setting | Set it to |
   |---|---|
   | `OLED_PANEL_SH1106` | `1` for the 1.3" display, `0` for the 0.96" one |
   | `OLED_NAME_DISPLAY` | How much of a name scan cards show: `full`, `first`, `initial_last`, `sid` or `none` |
   | `OLED_TZ_OFFSET_MIN` | `0` (Ghana is on UTC) |

   Leave `FIRMWARE_VERSION` as it is unless you are making a release ([section 11](#11-updating-firmware-over-the-air)).
4. **Board settings:** Tools → Board → **ESP32 Dev Module**, and Tools → Partition Scheme → the **default 4 MB** scheme. The firmware fills about 94% of the space, and over-the-air updates need this partition layout.
5. Connect the ESP32 by USB, choose its port, and click **Upload**.
6. Open the Serial Monitor at **115200 baud** and keep it open for the next steps.

---

## 7. First boot and device setup

1. On first boot the device has no Wi-Fi settings, so it opens its own setup network. The display shows the network name and address.
2. On a phone, join the Wi-Fi network **`Attendance-Setup`** (password `setup1234` on a new device: it has no key yet) and open **`192.168.4.1`** in the browser.
3. Fill in the form:
   - **Wi-Fi name and password** of the school network. The ESP32 only works with **2.4 GHz** networks. **Show** next to the password reveals what you've typed (firmware 1.13.4 and later); passwords are case-sensitive.
   - **Class ID**: any short label for your own reference, for example `2-SCI-1`.
   - **Class name**: **exactly** the "Displays as" text from the Devices page, for example `2 Science 1`. Same spelling, same spaces, same capitals.
4. Save. The device restarts and joins the school Wi-Fi.
5. Check the Serial Monitor and display:
   - `RTC synced from NTP` (the clock was set from the internet).
   - The idle screen shows the correct time, the class name and `Online`, with `NO KEY` on top until step 6.
6. **Give the device its key.** On the dashboard's **Devices** page, click the key button on this device's class → **Set up key…**, tick the box and **Create key**. Copy the `SETKEY …` line it shows, paste it into the Serial Monitor (115200 baud, line ending **Newline**) and press Enter.
   - The device answers `Key saved. Fingerprint: xxxxxxxx`. The fingerprint must match the one on the page. If it differs, paste the line again.
   - `NO KEY` disappears. A test scan should say `PRESENT`.
   - The key is shown only once. If you close the page before it's entered, set up a new one. `KEYINFO` in the Serial Monitor prints the device's fingerprint later.
   - Do this before the device goes to its classroom: without a key it records scans but sends none.
   - From now on the device's setup network (master finger twice) has its **own password**, shown on the Devices page under the key button as **Setup Wi-Fi password** (firmware 1.15.0 or newer). `setup1234` no longer opens it, so pupils who know the default can't join while a teacher has it open.

**Why the class name matters:** the device fetches its enrollment jobs by this name. If it doesn't match the dashboard exactly, scans still work (they identify students by School ID), but **fingerprint enrollment jobs never reach the device**.

**Don't leave the class name empty.** The device then shows `NO CLASS`, and the only way back into the setup page is the master finger, which can't be enrolled until the class is set.

---

## 8. Enrolling fingerprints

### 8.1 The master finger first

The master finger is the key to the device's setup page. Enroll one for each device (an administrator's finger, not a student's).

1. Dashboard → **Enrollment → New job → Reg. master**.
2. Choose the device and type a name (for example `Principal`). The **Sensor slot** box fills in the lowest free slot on that device by itself; keep it.
3. **Create job.** Within a few seconds the device shows `PRESS 1/2`. Press the finger, lift when it says `REMOVE`, press again at `PRESS 2/2`. It shows `ENROLLED`, and the job turns **Completed**.
4. Test it: scan the master finger, **lift**, and scan it again within 8 seconds. The device shows `CONFIRM?`, then `CONFIRMED` and the setup screen. The setup page closes by itself after 5 minutes with nobody connected.

### 8.2 Students

The quickest way is **Students → Edit** on the student → under **Fingerprints**, **+ Enroll Finger 1** → **Queue job**. The lowest free slot is filled in for you. The student then follows the device's prompts, as above. Enroll **both fingers** if you can: if one finger is cut or dirty, the other still works.

The **Enrollment** page shows every job and its result. If a job fails, the Note column says why in plain words. See the [Enrollment section of the super admin manual](manual-super-admin.md#enrollment) for every command and status.

---

## 9. Bench testing

Test every new device on the bench before it goes into a classroom, with the Serial Monitor open.

**Minimum checks**

| Check | Expected |
|---|---|
| Scan an enrolled student | `CHECKING` + name, then `PRESENT` within a second or two; the row appears on the Attendance page |
| Scan again within 60 seconds | `COOLDOWN` with the seconds left |
| Scan an unenrolled finger | `NO MATCH` |
| Switch the router off, scan, switch it back on | `SAVED` while offline; the scan appears on the dashboard about 30 seconds after the connection returns |
| Power-cycle the device | Wi-Fi, class and fingerprints are kept; queued scans are still sent |
| Master finger twice within 8 seconds | Setup page opens |
| Unplug the sensor and power on | `NO SENSOR` |
| Unplug the display and power on | The device works normally without it |
| Leave it untouched for 2 minutes | Display turns off; any finger wakes it |

The full list, including enrollment edge cases, the server watchdog and over-the-air updates, is in [`firmware-1.13-bench-checklist.md`](firmware-1.13-bench-checklist.md). Tick it off for at least the first device of each new firmware version.

**Soak test.** Before mounting, leave the device running in its final spot, on its final power supply, for a school day with one or two enrolled students. It should stay `Online`, and the 15:00 absent marking should behave: scanned students stay present, the rest become absent.

---

## 10. Installing and going live

1. **Check the spot.** The Wi-Fi signal must be solid where the device will hang, and the network must let it reach `tvlbcknirasvtwkikkpf.supabase.co` over HTTPS. Watch for `Online` on the display before fixing it to the wall.
2. **Enroll everyone** in the class, both fingers where possible.
3. **Students not yet enrolled** will be marked absent every school day at 15:00, because absent marking covers every active student. Either enroll them before go-live, or set them **Inactive** until they're enrolled.
4. Close the enclosure and mount it.
5. **Brief the staff:**
   - Scan once when arriving. A second scan within a minute is ignored.
   - What the screens mean ([section 13](#13-troubleshooting)).
   - Only the administrator holds the master finger.
6. **Keep a record** of which unit serves which class, and where its USB cable lives.

---

## 11. Updating firmware over the air

Devices on firmware **1.13.2 or later** update themselves. Older firmware needs one USB flash first.

**How it works.** Each time a device starts, it asks the `firmware-latest` function whether a newer build exists, about 10 seconds after it gets online. A device that starts without internet asks as soon as it connects (firmware 1.13.4 and later; older firmware waits for its next restart). Builds live in the private Supabase Storage bucket `firmware`. If a newer one is there, the device waits a random 0–30 seconds (so devices that came online together don't all download at once), downloads it, shows `OTA UPDATE` with a percentage, installs it and restarts. Scanning keeps working until the restart.

**To release a new version:**

1. Raise `FIRMWARE_VERSION` in the sketch. Devices only take a **strictly higher** version.
2. Arduino IDE → **Sketch → Export Compiled Binary**. Take `build/esp32.esp32.esp32/ClassAttendance_Current_RTC.ino.bin` from the sketch folder (not the `.merged.bin` or `.bootloader.bin` next to it).
3. Rename it `OLAG-v<version>.bin`, for example `OLAG-v1.13.4.bin`.
4. Upload it to the **top level** of the `firmware` bucket (Supabase dashboard → Storage → firmware). Files inside folders, or named any other way, are ignored.
5. Check it before any device sees it. From the repository folder, in Git Bash:

   ```bash
   bash backend/scripts/check-firmware-latest.sh
   ```

   It asks for a device key (use the bench device's; it isn't shown as you type) and should end with `OK: a device can flash this.`
6. Restart **one** device with the Serial Monitor open and watch it update. Once that works, the others update the next time they restart.

**Things to know**

- Devices check once each time they start, not on a timer. One that stays powered for weeks updates at its next restart (unplug and replug it). If the check couldn't get an answer (internet down), the device asks again when it's back online, or every 5 minutes.
- **Devices never go back to an older version.** Deleting a bad build doesn't undo anything; upload a fixed build with a higher number.
- If an update fails, the device keeps its current firmware and tries again at the next start.
- Builds from 1.14.0 contain no secret; a device's key stays in its own memory through updates. Builds of 1.13.x and older contain the old shared secret, which no longer works anywhere; delete them from the bucket. Never commit builds (`build/` is gitignored).
- A device on 1.13.x that updates over the air to 1.14.0 comes up with `NO KEY` and sends nothing until you give it a key over USB, so move devices to 1.14.0 by USB.

The full technical description is in the README under "Releasing firmware (OTA)".

---

## 12. Routine jobs

### 12.1 Every term

1. **Academic → Terms → Add term** with its start and end dates.
2. **Set active** on the new term, on or before its first day.
3. **Academic → Holidays:** add the term's holidays.

### 12.2 Every school year: promotion

Promotion moves every active student up one form, onto the device with the **same class name** in the next form, and deactivates the top form (they've left). Do it after the last term ends and before the new year's first term starts.

1. **Make sure every class exists in every form.** A student in `1 Science 1` can only move if a `2 Science 1` device exists. The Promotion page lists anyone who would be skipped; add the missing devices first.
2. **Check the top form.** The highest form number among your devices is treated as the final year. If, say, no Form 3 device exists yet, Form 2 students would be **deactivated**.
3. **Promotion → review → Apply promotion → Confirm.** This can't be undone.
4. **Clear every device.** Promotion clears the dashboard's fingerprint records, but the old fingerprints are still stored on each device's sensor. Those slots would clash with the new class's enrollments. On each device: **Enrollment → New job → Clear all**. This erases every fingerprint on that device, **including the master finger**.
5. **Re-enroll the master finger** on each device.
6. **Add the new Form 1 students** and enroll everyone's fingerprints on their new class device.
7. **Set the new year's first term active.**

### 12.3 Students during the year

| Situation | What to do |
|---|---|
| New student | Add them, then enroll their fingers. |
| Student leaves | **Deactivate** them. Their records stay; they stop being marked absent; their scans are refused. There is no delete. |
| Student moves to another class | **First** delete their fingers (Students → Edit → Delete next to each finger) while they're still in the old class. **Then** change their class and save. **Then** enroll them on the new class's device. |
| School ID typed wrong | Fix it **before** enrolling. If they're already enrolled, delete their fingers, fix the ID, and enroll again. The device stores the School ID at enrollment and sends that one with every scan; a scan with an ID the dashboard no longer knows is refused. |
| Finger stops reading well | Students → Edit → Delete that finger, then enroll it again (or enroll the other finger). |

### 12.4 Staff accounts

- **Someone leaves:** Accounts → delete their account. They lose access immediately. Their past work isn't affected.
- **Lost or replaced phone (two-step sign-in):** another super admin uses the key button on the Accounts page to reset it; the person sets up a new authenticator at their next sign-in. If the **only** super admin loses their phone, run this in the Supabase SQL editor (with their email), then sign in and set up again:

  ```sql
  delete from auth.mfa_factors where user_id = (select id from auth.users where email = 'their@email');
  ```

- **Forgotten password:** there's no "forgot password" or "change password" option. Delete the account and create it again with a new password; the role and class are set again in the same dialog.
- **Teacher changes class:** Accounts → edit → pick the new class.
- At least one super admin must always exist; the dashboard won't let you delete or demote the last one.

### 12.5 Renaming or replacing a device

- **Renaming a class** (Devices → edit): the device and the teachers' accounts both refer to the class by its name. After renaming:
  1. Open the device's setup page with the master finger and type the new class name.
  2. Edit every teacher assigned to it and pick the new name.
- **Replacing a broken device:** flash the new unit, set it up with the **same class name**, register a master, and enroll the class again. The fingerprints were stored on the old sensor and can't be moved. The dashboard still shows the old slots as used, so start with **Clear all** on the new device: it resets those records and gives you a clean sensor.
- **Deleting a device** is only possible when no students or attendance records point to it.

### 12.6 Health checks

Once a week or so:

- **Attendance page:** every class has records for each school day.
- **Enrollment page:** nothing stuck in Pending or In progress.
- **Each device's idle screen:** `Online`, and no `N queued` banner that stays.
- **Supabase:** the 15:00 job succeeded each school day (query in 3.1).

---

## 13. Troubleshooting

### 13.1 Device screens

| Screen | Meaning | What to do |
|---|---|---|
| `Online` | Connected and working | — |
| `Offline` | No Wi-Fi | Scans are saved. Check the router and the signal. |
| `No server` | Wi-Fi is up but the server can't be reached | Scans are saved. Check the school's internet. The device restarts itself after about 5 minutes of this. |
| `N queued` / `(M lost)` | Scans waiting to be sent / scans thrown away | Queued scans go out when the connection returns. The device keeps up to 1,000 scans for up to 7 days; anything older or beyond that is lost. Lost scans can't be recovered, and the dashboard has no way to edit attendance, so a correction means editing the `attendance` table in Supabase. |
| `CHECKING` → `PRESENT` | Recorded | — |
| `SAVED` + `Sends later` | The send failed or got no answer within 6 seconds | Nothing; it's sent automatically. Often means slow Wi-Fi. |
| `SAVED` | Recorded on the device while offline | Sent later automatically. |
| `NOT LOGGED` + `Weekend` / `Holiday` / `Before term` / `After term` | The server ignored it on purpose | Expected. If it's wrong, fix the holiday list or the active term's dates. |
| `NOT LOGGED` + `Not on roster` | The server doesn't know this School ID, or the student is inactive | Check the student is active and their School ID hasn't changed since enrollment (12.3). |
| `COOLDOWN` | Same student scanned within 60 seconds | Nothing; the first scan counted. |
| `NO MATCH` | Finger isn't enrolled on this device | Enroll it, or the student is at the wrong device. |
| `NOT MAPPED` | The finger is on the sensor but the device doesn't know whose it is | Delete and re-enroll that student's finger. If several do this, Clear all and re-enroll the class. |
| `NOT LOGGED` + `Wrong device` | The student is enrolled on another class's device (for example after promotion) | Enroll the student on their own class's device. |
| `NOT LOGGED` + `Clock wrong` / `Too old` | The scan's time is far from the server's | Check the clock on the idle screen and the coin cell; it resyncs once online. |
| `NO KEY` | The device has no key yet (newly flashed, or `CLEARKEY`) | Give it one: Devices page → key button → **Set up key…**, then `SETKEY` over USB ([section 7](#7-first-boot-and-device-setup), step 6). Scans are kept meanwhile. |
| `AUTH FAIL` | The server doesn't accept the device's key (a newer key was made on the Devices page, or it was removed) | Set up a new key and enter it with `SETKEY` over USB. Scans are kept meanwhile. |
| `NO CLASS` | No class name set | Master finger twice → setup page → enter the class name. |
| `NO SENSOR` | The fingerprint sensor isn't answering | Check its cable and connector. |
| `OTA UPDATE` | Installing new firmware | Don't unplug it. |
| Clock shows `--:--` | The clock lost its time and hasn't reached the internet yet | Check the coin cell; it fixes itself once online. |

### 13.2 Enrollment problems

| Note on the Enrollment page | What to do |
|---|---|
| Enrollment failed on the device (timed out or scans did not match) | Try again. The student has 20 seconds per press and must use the same finger both times. |
| Sensor slot already holds a fingerprint (not overwritten) | Pick another slot, or tick "Allow overwriting" if you're sure the old fingerprint isn't needed. |
| Device never reported back after 5 tries | The device was offline or kept restarting. Check it's `Online`, then queue the job again. |
| Finger not found on the device | The device has already lost it (for example after a Clear all). Nothing to delete. |
| A job stays Pending | The device isn't collecting jobs: it's offline, or its class name doesn't match the dashboard (section 7). |

"Retry N" under In progress means the device didn't confirm, so the job was handed to it again. That's normal after a restart.

### 13.3 Dashboard problems

| Problem | Cause and fix |
|---|---|
| A teacher sees no students or attendance | Their assigned class doesn't match a device, usually after a rename. Accounts → edit → pick the class again. |
| Students marked absent who were in school | They didn't scan, scanned on another class's device where they aren't enrolled, or their scan is still queued on an offline device (it replaces the absent mark once it arrives). There's no edit button for attendance; a genuine mistake has to be corrected in the `attendance` table in Supabase. |
| Nobody marked absent today | It's a weekend, a holiday, outside the active term's dates, or no term is active. |
| Signed out unexpectedly | 10 minutes without activity, or the dashboard was opened in a new tab or window. Sign in again. |
| "Too many failed attempts" | Three wrong passwords lock that browser for 5 minutes. |
| "Too many failed sign-ins. Try again in N minutes" | Five wrong passwords for one account (or ten from anywhere) block it on the server for 15 minutes. Wait, then use the right password. |
| Sent back to the login page after a long day | A sign-in lasts 12 hours at most. Sign in again. |
| Asked for a 6-digit code | Admin accounts use two-step sign-in: open the authenticator app and enter its current code. If codes keep failing, set the phone's time to automatic. |
| "Access denied" | That page or action needs a different role. |

---

## 14. Secrets and security

| Secret | Where it lives | If it leaks |
|---|---|---|
| Device key | Each device's own memory (one key per device); Supabase stores only its fingerprint hash | Someone could post attendance as that one device, for that class's students only. On the Devices page, **Replace key…** for that device and `SETKEY` the new one; the old key stops working at once. |
| Service-role key | Vercel environment variables, your local `.env.local` | Full database access. Roll it in Supabase (Project Settings → API) and update Vercel. |
| Cron secret | `CRON_SECRET` edge secret and the Vault entry `cron_secret` | Someone could trigger absent marking early. Change both together. |
| Master fingers | On each device | Whoever holds one can open that device's setup page. Delete a master with **Del. master** when its holder leaves. |
| Firmware builds | The private `firmware` bucket | 1.14.0 and later hold no secret. Older builds hold the old shared secret, which was switched off on 2026-12-02: harmless now, but delete them. |

Other habits:

- Keep device keys and `.env.local` out of Git (`.env.local` is gitignored) and out of chat messages and screenshots. Device keys belong only in each device and, for the bench device, a password manager.
- Serial Monitor output during an update shows a download link that works for 10 minutes; don't paste it publicly.
- Give people the lowest role that does their job: teachers for teachers, admin for office staff, super admin only for whoever manages devices and accounts.

---

## 15. Quick reference

| Item | Value |
|---|---|
| Dashboard | https://olag-attendance.vercel.app |
| Device setup network | `Attendance-Setup`, page `192.168.4.1`. Password: the device's own once it has a key (Devices → key button → **Setup Wi-Fi password**, firmware ≥ 1.15.0); `setup1234` only before that |
| Open the setup page | Master finger, lift, master finger again within 8 seconds |
| Setup page closes itself | After 5 minutes with nobody connected |
| Absent marking | 15:00 Ghana time (UTC), Monday to Friday, not on holidays or outside the term |
| Scan cooldown | 60 seconds per student |
| Enrollment press timeout | 20 seconds |
| Sensor slots | 1–127 per device; the dashboard fills in the lowest free one |
| Display sleeps | After 2 minutes; any finger wakes it |
| Dashboard auto sign-out | 10 minutes without activity |
| Login lockout | 3 wrong passwords → 5 minutes |
| Serial Monitor speed | 115200 baud |
| Firmware build name | `OLAG-v<major>.<minor>.<patch>.bin` in the `firmware` bucket |
