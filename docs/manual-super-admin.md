# Super Admin Manual

**For:** the people who run the attendance system at Our Lady Of Grace SHS. A super admin can do everything in the dashboard: students, attendance, terms and holidays, promotion, devices, fingerprint enrollment and staff accounts.

**Dashboard:** https://olag-attendance.vercel.app

Other guides: [Admin manual](manual-admin.md) · [Teacher manual](manual-teacher.md) · [Setup and operations guide](setup-guide.md) (building and flashing devices, yearly jobs, troubleshooting).

---

## Contents

- [Signing in and out](#signing-in-and-out)
- [Finding your way around](#finding-your-way-around)
- [Attendance](#attendance)
- [Students](#students)
- [Devices](#devices)
- [Academic: terms and holidays](#academic-terms-and-holidays)
- [Enrollment](#enrollment)
- [Promotion](#promotion)
- [Accounts](#accounts)
- [At the device](#at-the-device)
- [Common tasks](#common-tasks)

---

## Signing in and out

1. Open the dashboard and enter your **Email** and **Password**, then click **Sign in**.
2. You land on the **Attendance** page.

Things to know:

- **Admin and super admin accounts sign in in two steps:** the password, then a 6-digit code from an authenticator app on your phone (for example Google Authenticator, Microsoft Authenticator or Authy). The first time, the dashboard shows a QR code to scan with the app. After that it asks for the current code at every sign-in. **Lost or new phone:** another super admin resets your two-step sign-in on the [Accounts](#accounts) page, and you set it up again.
- **Wrong passwords:** five in a row for one account from the same place block it for 15 minutes; this is checked on the server, so a different browser doesn't help. The login page also counts down after three.
- **A sign-in lasts 12 hours at most**, even if you keep working; then you sign in again.
- **10 minutes without using the dashboard** signs you out automatically.
- **Opening the dashboard in a new tab or window signs you out.** Use one tab.
- **Sign out** is at the bottom of the left-hand menu (on a phone: **More → Sign out**).
- There's no "forgot password" option. If you forget yours, another super admin deletes your account and creates it again ([Accounts](#accounts)).

---

## Finding your way around

On a computer the menu is on the left. On a phone it's a bar at the bottom, with **More** for Enrollment, Promotion, Accounts and Sign out.

| Page | What it's for |
|---|---|
| **Attendance** | Read attendance: records, class summaries, per-student totals |
| **Students** | The student list: add, edit, deactivate, enroll fingerprints |
| **Devices** | One entry per classroom device |
| **Academic** | Terms (with dates) and holidays |
| **Enrollment** | Fingerprint jobs sent to devices |
| **Promotion** | Moving every student up a form at the end of the year |
| **Accounts** | Dashboard logins for staff |

The Attendance, Students and Promotion pages **update by themselves** when data changes (for example when a student scans). You don't need to reload.

---

## Attendance

### Filters

Across the top:

| Filter | What it does |
|---|---|
| **From** / **To** | Date range |
| **Term** | One term, or all terms |
| **Status** | Present, Absent, or both |
| **Students** | Pick one or more students (search inside the list) |
| **Classes** | Pick one or more classes |

Filters apply as soon as you change them. **Clear filters** (top right) resets everything. Picking classes narrows the Students list to those classes.

### Tabs

- **Records** — one row per student per day: date, student, School ID, class, term, time and **Present** / **Absent**. 50 rows per page, newest first. The tab shows the total count.
- **Summary** — one row per class and term: **Attendance %**, present, absent and total.
- **By Student** — one row per student: attendance %, present, absent and total.

The summaries use **every** record that matches the filters, not just the current page.

**Attendance %** is present days ÷ (present + absent days). For example, to see a class's attendance for this term, pick the term and the class, then open **Summary**.

### How records get there

- **Present:** the student scanned on a school day within the active term. The time is the scan time.
- **Absent:** added automatically at **15:00** for every active student who hadn't scanned that day. Weekends, holidays and days outside the term's dates are skipped.
- A scan made while a device was offline arrives later and **replaces** that day's absent mark.
- Each student has at most one record per day.

There's no button to edit or delete an attendance record. A genuine mistake has to be corrected in the database; see the [setup guide, section 13](setup-guide.md#13-troubleshooting).

---

## Students

### The list

- **Search by name or ID**, filter by **class** and by **status** (Active / Inactive). **Clear** resets them.
- The **Fingerprints** column shows two finger icons, for Finger 1 and Finger 2. **Green** means enrolled. Hover over them to see the sensor slot numbers.
- Inactive students are greyed out.

### Adding a student

1. **Add student**.
2. Enter **Full name**, **School ID** and **Class**, then **Add student**.
3. The next screen offers to enroll fingerprints straight away. Click **+ Enroll Finger 1**; the lowest free sensor slot is filled in. Click **Queue job**, then have the student follow the prompts on the class device ([At the device](#at-the-device)). Repeat for Finger 2.
4. Click **Done**. You can also enroll later from **Edit**.

**The School ID is stored on the device when the finger is enrolled**, and the device sends it with every scan. Make sure it's right before enrolling. If you change it afterwards, that student's scans are refused (`Not on roster`) until you re-enroll them.

### Importing students from Excel or CSV

Admins can do this too. To add a whole class list at once:

1. **Import** (next to **Add student**).
2. Read the column notice. The **first row** of your file must have these four column names:

   | Column name | What goes in it | Example |
   |---|---|---|
   | Full name | The student's full name | Ama Mensah |
   | School ID | Unique to each student | L186 |
   | Form | Year level, as on the Devices page | 3 |
   | Class | Class name, as on the Devices page | Science 1 |

   Capital letters and spacing don't matter (`FULL NAME` works), and other columns are ignored. **Download a template (.csv)** gives you a file with the right columns. The notice also lists the classes that exist; Form and Class must match one of them (`3` and `Form 3` both work).
3. Tick **The first row of my file has the column names…**. **Choose file** stays greyed out until you do.
4. Pick an Excel (.xlsx) or CSV file, at most 2,000 students. Excel files: only the first sheet is read.
5. If the column names are wrong, the file is refused, and you see which columns are missing and which ones the file has. Rename them, save, and **Choose another file**.
6. Otherwise you see a check of every row, before anything is added:
   - **ready to import**: these will be added;
   - **rows with problems**: each with its row number and the reason (empty name, unknown class, a School ID used twice in the file…). These are skipped;
   - **already in the system**: a student with that School ID exists. Skipped, never changed.
7. **Import N students**. They're added together, all at once.
8. Enroll their fingerprints: **Edit** on each student's row, then **+ Enroll Finger 1/2**. Until then they can't scan in and are marked absent each school day.

To add the skipped rows, fix them in the same file and import it again: everyone already added is skipped, so nobody is added twice. Old `.xls` files aren't accepted; in Excel, **File → Save As → Excel Workbook (.xlsx)**. If School IDs start with 0, format the School ID column as **Text** in Excel before typing them, or Excel drops the 0 and the wrong ID is imported.

### Editing a student

**Edit** on the student's row:

- Change their name, School ID or class, then **Save changes**.
- Under **Fingerprints**, each enrolled finger shows its slot and a **Delete** button (this sends a delete job to the device). A finger that isn't enrolled shows **+ Enroll Finger 1/2**.

**Moving a student to another class:** delete their fingers **first**, while they're still in the old class. Then change the class and save. Then enroll them on the new class's device. Their fingerprints live on the old device's sensor and don't move by themselves.

### Deactivating

**Deactivate** (and confirm) when a student leaves. An inactive student:

- isn't marked absent any more,
- can't scan in (the device shows `NOT LOGGED` · `Not on roster`),
- keeps all their past attendance.

**Activate** brings them back. Students can't be deleted.

---

## Devices

One entry per classroom device, grouped by form.

- **Add device:** enter the **Form** (for example `2`) and **Class name** (for example `Science 1`). The dialog shows **Displays as: 2 Science 1**. That exact text is what you type into the device's setup page as its class name.
- **Edit** (pencil) changes the form or class name.
- **Delete** (bin) first checks what belongs to the device.
  - **Nothing linked:** one ordinary confirmation.
  - **Students, attendance or enrollment jobs linked:** the dialog lists how many of each would go with it. **Delete with linked data…** then asks a second time: type the device's name (for example `2 Science 1`) and press **Delete everything**. This permanently deletes the device, its students, all of those students' attendance and enrollment jobs, and the device's enrollment jobs. It can't be undone.
  - Attendance taken on the device by students who have since **moved to another class** (promotion) is kept; those records just show no class.
  - To keep a class's students and their history, move them to another class on the **Students** page before deleting the device.
  - Fingerprints stay on the physical device's sensor. If it will be reused, send it a **Clear all** from **Enrollment** before deleting it.
- **Key** (key button) gives a device its own key, which it uses to talk to the server. Grey = no key yet; green = it has one (hover to see its fingerprint). The header counts devices with their own key.
  - **Set up key…** creates a key and shows it **once**, as a line starting `SETKEY`. Type it into the device over USB (Serial Monitor, 115200 baud, line ending **Newline**); the device answers with a fingerprint that must match the page. Whoever maintains the devices does this; the setup guide has the steps.
  - **The key takes effect immediately.** Until it's entered on the device, that device's scans wait on it (`NO KEY` or `AUTH FAIL`), so only set up a key when you're at the device with a laptop and cable, and only for firmware 1.14.0 or newer.
  - **Replace key…** makes a new one (the old one stops working at once): use it if a device may have been tampered with. **Remove key…** takes it away.

**Renaming a device has knock-on effects.** The physical device and teachers' accounts both refer to the class by name. After a rename:

1. Open that device's setup page with the master finger and enter the new class name.
2. In **Accounts**, edit each teacher assigned to that class and pick the new name.

Use the **same class names in every form** (Science 1 in Forms 1, 2 and 3). Promotion depends on it.

---

## Academic: terms and holidays

### Terms

The **Terms** tab shows every term, its dates and whether it's active. The active term is named above the table.

- **Add term:** choose **Term 1, 2 or 3**, type the **Year** (for example `2026/2027`), and set the **Start date** and **End date**. New terms start inactive.
- **Set active** makes that term the active one; every other term becomes inactive.
- **Edit** changes the term, year or dates.
- **Delete** only works for a term with no attendance records.

The active term matters:

- All scans and absences are recorded against it.
- With dates set, scans and absences outside them are ignored.
- **With no active term, devices can't record attendance.** They keep the scans and send them once a term is active.

Set the next term active **on or before its first day**.

### Holidays

The **Holidays** tab lists holiday dates (past ones are greyed).

- **Add holiday:** a **Date** and a **Label** (for example `Independence Day`). One holiday per date.
- **Delete** removes one.

On a holiday, scans aren't recorded (the device shows `NOT LOGGED` · `Holiday`) and nobody is marked absent. Weekends are skipped without being listed.

---

## Enrollment

Fingerprints are added to and removed from devices by **jobs**. You create a job here (or from the Students page); the device picks it up within a few seconds and shows the steps on its screen.

### The job list

The badge next to the title shows **Live** while the page is receiving updates (**Disconnected** if not; reload the page).

| Column | Shows |
|---|---|
| Created | When the job was made |
| Command | Register, Delete, Reg. master, Del. master, Clear all |
| Device | Which class device |
| Student | The student, or the master's name |
| Status | Pending → In progress → **Completed** or **Failed** |
| Note | Why a job failed, plus the finger and sensor slot |

- **Pending:** waiting for the device to collect it.
- **In progress:** the device has it. **Retry N** under it means the device didn't confirm, so the job was handed to it again (normal after a restart).
- **Completed:** done. The Students page updates.
- **Failed:** the Note says why:

| Note | Meaning | What to do |
|---|---|---|
| Enrollment failed on the device (timed out or scans did not match) | The student didn't press in time (20 seconds) or used two different fingers | Queue it again |
| Sensor slot already holds a fingerprint (not overwritten) | The device refused to replace a stored fingerprint | Use another slot, or allow overwriting |
| No free sensor slot on the device | All 127 slots are used | Delete unused fingers |
| Finger not found on the device | Nothing to delete (already gone) | Nothing |
| Device never reported back after 5 tries | The device was offline or kept restarting | Check it's `Online`, queue again |

A job that stays **Pending** means the device isn't collecting jobs: it's offline, or its class name doesn't exactly match the Devices page.

### Creating a job

**New job**, then choose a **Command**:

| Command | Use it to | You also choose |
|---|---|---|
| **Register** | Enroll a student's finger | Device, Student, Finger 1/2, Sensor slot |
| **Delete** | Remove a student's finger | Device, Student, Finger 1/2 |
| **Reg. master** | Enroll a master finger | Device, Name, Sensor slot |
| **Del. master** | Remove a master finger | Device, Sensor slot |
| **Clear all** | Erase **every** fingerprint on the device, masters included | Device |

Then **Create job**.

**Sensor slots** are numbered 1–127 on each device. Each finger needs its own slot.

- **The slot box fills itself in** with the lowest free slot on the chosen device, for Register and Reg. master here and for **+ Enroll Finger** on the Students page. "Free" means no student's finger (inactive students included), no master finger and no job still waiting is using it. You can type a different number; it won't be changed back.
- If every slot is in use, the box says so. Delete fingers that are no longer needed (for example of students who've left).

**What stops you enrolling over someone else's fingerprint.** Three checks, in order:

1. **When you create the job,** the dashboard checks its records: a student's finger, a master finger, or another job waiting for that slot. If it finds one, nothing is queued. A warning names who has the slot; choose **Pick another slot**, or **Overwrite slot N** if that fingerprint really should be replaced.
2. **On the device,** before storing anything, it asks the sensor whether the slot already holds a fingerprint. This catches anything the records missed. If the slot is taken and you didn't approve an overwrite, it refuses: the screen shows `OCCUPIED` and the job fails with "Sensor slot already holds a fingerprint (not overwritten)". (One exception: a job resent after a restart, where the slot already holds that same student's finger, is simply reported as done.)
3. **Ticking "Allow overwriting an occupied slot"** turns off **both** checks for that job. Only tick it when the dashboard says a slot is free but the device keeps refusing it, and you're sure the stored fingerprint isn't needed.

**After an overwrite**, the student whose finger was replaced shows that finger as not enrolled, as soon as the device confirms the new enrollment. Enroll them again in a free slot if they still need it.

**Clear all** has no extra confirmation once you click **Create job**. It's meant for the start of the school year (after promotion) or for a replacement device. Afterwards every student of that device shows as not enrolled, and you must enroll a new master finger.

### The master finger

Each device needs at least one master finger. It opens the device's setup page, where the Wi-Fi network and class name are set. Enroll an administrator's finger, not a student's. When the person holding it leaves, remove it with **Del. master** and enroll a new one.

---

## Promotion

Used once a year, after the final term. Every active student moves to the **next form**, onto the device with the **same class name** (`1 Science 1` → `2 Science 1`). Students in the **highest form** are deactivated (they've graduated).

1. Open **Promotion**. Nothing changes until you apply.
2. Read the preview:
   - A card per form shows how many students move up or are deactivated.
   - **"N students cannot be promoted"** lists students whose next class has no device. Add those devices first; otherwise those students are skipped.
   - Click a form to see the student list.
3. Check the **highest form** is the real final year. It's taken from the devices that exist: if there's no Form 3 device, Form 2 students would be deactivated.
4. **Apply promotion → Confirm.** This can't be undone.

Afterwards, everyone's fingerprint records are cleared, because they're moving to a different device. Then, on each device:

1. **Clear all**, to erase the old fingerprints still stored on it.
2. **Reg. master**, to enroll the master finger again.
3. Enroll every student in that class.

Also add the new Form 1 students, and set the new year's first term active. The [setup guide, section 12.2](setup-guide.md#122-every-school-year-promotion) has the full year-end checklist.

---

## Accounts

The list shows each login's email, role, class and **2-step** status: **On** (authenticator set up), **At next sign-in** (an admin or super admin who hasn't set one up yet), or **—** (teachers don't need one). You're marked **(you)**.

### Roles

| Role | Can |
|---|---|
| **Super Admin** | Everything |
| **Admin** | Attendance, Students (add, edit, deactivate), Academic, Promotion. Not Devices, Enrollment or Accounts |
| **Teacher** | See attendance and students for **one class** only. No changes |

Give each person the lowest role that covers their job.

### Adding an account

1. **Add account**.
2. Enter their **Email** and a **Password** (at least 12 characters, with letters and numbers). Choose the **Role**.
3. For a teacher, pick their **Assigned class**.
4. **Add account**. Give them the email and password; they can sign in straight away. An admin or super admin is asked to set up their authenticator app at that first sign-in, so tell them to have it installed.

### Editing and deleting

- **Pencil:** change the role or (for teachers) the class. The email and password can't be changed here.
- **Bin:** delete the account. They lose access immediately. Attendance and student data aren't affected.
- **Key** (accounts with 2-step **On**): reset their two-step sign-in, for someone who lost or replaced their phone. They set up a new authenticator at their next sign-in. Only do it when you're sure the request really comes from them.
- You can't delete your own account, and the last super admin can't be deleted or demoted.

**Passwords:** there's no way to change or reset a password in the dashboard. To give someone a new password, delete their account and add it again with the same email.

---

## At the device

### Scanning

The student places a finger on the sensor once when they arrive.

| Screen | Meaning |
|---|---|
| `CHECKING` + name, then `PRESENT` | Recorded |
| `SAVED` + `Sends later` | The scan couldn't be sent right now (slow or no internet); it's saved and sent automatically |
| `PRESENT` + `Already in` | The student was already marked present today; nothing changes |
| `SAVED` | Recorded on the device while offline; sent automatically later |
| `COOLDOWN` | Already scanned in the last 60 seconds; the first scan counted |
| `NO MATCH` | That finger isn't enrolled on this device |
| `NOT LOGGED` + `Weekend` / `Holiday` / `Before term` / `After term` | Not a school day for the system |
| `NOT LOGGED` + `Not on roster` | Unknown School ID, or the student is inactive |
| `NOT LOGGED` + `Wrong device` | The student is enrolled on another class's device; enroll them on their own class's device |
| `NOT LOGGED` + `Clock wrong` / `Too old` | The device's clock is far off; tell whoever maintains the devices |

The display turns off after 2 minutes; any finger wakes it.

### Enrolling at the device

When an enrollment job arrives, the student:

1. presses the finger at `PRESS 1/2`,
2. lifts it at `REMOVE`,
3. presses the **same** finger again at `PRESS 2/2`.

The device shows `ENROLLED` and the name. `MISMATCH` means two different fingers were used; `TIMED OUT` means nobody pressed within 20 seconds; `OCCUPIED` means the slot already held a fingerprint. Queue the job again after any of these.

### Opening the setup page

1. Scan the master finger, **lift it**, and scan it again within 8 seconds. The device shows `CONFIRM?`, then the setup screen.
2. On a phone, join the Wi-Fi network `Attendance-Setup` and open `192.168.4.1`. The password is that device's own: **Devices → key button → Setup Wi-Fi password** (firmware 1.15.0 or newer). Only a device without a key, or on older firmware, uses the default `setup1234`.
3. Change the Wi-Fi name and password, or the **Class name** (exactly as on the Devices page), and save. The device restarts.

The setup page closes by itself after 5 minutes with nobody connected.

### Problem screens

| Screen | Do this |
|---|---|
| `Offline` / `No server` | Check the Wi-Fi and internet. Scans are being saved. |
| `NO KEY` | The device has no key yet. Whoever maintains the devices gives it one over USB (Devices page → key button). Scans are being saved. |
| `AUTH FAIL` | The server doesn't accept the device's key (a new key was made, or it was removed). It needs its current key entered over USB. Scans are being saved. |
| `NO CLASS` | Open the setup page and enter the class name. |
| `NO SENSOR` | The sensor cable is loose; tell whoever maintains the devices. |
| `OTA UPDATE` | Installing an update. Don't unplug it. |

---

## Common tasks

| Task | Steps |
|---|---|
| Start a new term | Academic → Add term (with dates) → Set active → add its holidays |
| Add a holiday | Academic → Holidays → Add holiday |
| New student | Students → Add student → enroll both fingers |
| A whole class list | Students → Import → check the column names → choose the file → Import → enroll each student's fingers |
| Student left | Students → Deactivate |
| Student changed class | Delete fingers → change class → enroll on the new device |
| Finger no longer reads | Students → Edit → Delete that finger → enroll it again |
| New teacher | Accounts → Add account → Teacher → Assigned class |
| Teacher sees nothing | Accounts → edit → pick their class again |
| Forgotten password | Accounts → delete → add again with a new password |
| Class attendance this term | Attendance → Term + Classes → Summary |
| One student's attendance | Attendance → Students → By Student (or Records for the days) |
| End of school year | Promotion, then Clear all + master + enrollment on each device (see [setup guide, section 12.2](setup-guide.md#122-every-school-year-promotion)) |
