# Admin Manual

**For:** office and administrative staff at Our Lady Of Grace SHS with an **Admin** account. Admins look after attendance records, the student list, terms and holidays, and the year-end promotion.

**Dashboard:** https://olag-attendance.vercel.app

Admins **can't** manage devices, enroll fingerprints or create accounts. Those are for a super admin; ask them when you need one of those things.

Other guides: [Super admin manual](manual-super-admin.md) · [Teacher manual](manual-teacher.md)

---

## Contents

- [Signing in and out](#signing-in-and-out)
- [Finding your way around](#finding-your-way-around)
- [Attendance](#attendance)
- [Students](#students)
- [Academic: terms and holidays](#academic-terms-and-holidays)
- [Promotion](#promotion)
- [What the classroom devices show](#what-the-classroom-devices-show)
- [Common tasks](#common-tasks)

---

## Signing in and out

1. Open the dashboard and enter your **Email** and **Password**, then click **Sign in**.
2. You land on the **Attendance** page.

Things to know:

- **Admin and super admin accounts sign in in two steps:** the password, then a 6-digit code from an authenticator app on your phone (for example Google Authenticator, Microsoft Authenticator or Authy). The first time, the dashboard shows a QR code to scan with the app. After that it asks for the current code at every sign-in. **Lost or new phone:** ask a super admin to reset your two-step sign-in; then you set it up again.
- **Wrong passwords:** five in a row for one account from the same place block it for 15 minutes; this is checked on the server, so a different browser doesn't help. The login page also counts down after three.
- **A sign-in lasts 12 hours at most**, even if you keep working; then you sign in again.
- **10 minutes without using the dashboard** signs you out automatically.
- **Opening the dashboard in a new tab or window signs you out.** Use one tab.
- **Sign out** is at the bottom of the left-hand menu (on a phone: **More → Sign out**).
- **Forgotten password:** ask a super admin. They set up your account again with a new password.

---

## Finding your way around

On a computer the menu is on the left. On a phone it's a bar at the bottom, with **More** for Promotion and Sign out.

| Page | What it's for |
|---|---|
| **Attendance** | Read attendance for every class |
| **Students** | Add, edit and deactivate students |
| **Academic** | Terms and holidays |
| **Promotion** | Moving every student up a form at the end of the year |

The Attendance and Students pages **update by themselves** when something changes, for example when a student scans.

If you ever see **Access denied** (for example after following a link someone sent you), that page needs a super admin. Click the link to go back to Attendance.

---

## Attendance

### Filters

| Filter | What it does |
|---|---|
| **From** / **To** | Date range |
| **Term** | One term, or all terms |
| **Status** | Present, Absent, or both |
| **Students** | One or more students (you can search the list) |
| **Classes** | One or more classes |

Filters apply as soon as you change them. **Clear filters** (top right) resets them.

### Tabs

- **Records** — one row per student per day, newest first, 50 per page: date, student, School ID, class, term, time and **Present** / **Absent**.
- **Summary** — one row per class and term, with **Attendance %**, present, absent and total.
- **By Student** — one row per student, with the same totals.

**Attendance %** = present days ÷ (present + absent days), counted over everything that matches your filters.

**Example:** to see Form 2 Science 1's attendance this term, choose the term under **Term**, choose `2 Science 1` under **Classes**, and open **Summary**. Open **By Student** for each student's figures.

### Where the records come from

- **Present:** the student scanned their finger on a school day.
- **Absent:** added automatically at **15:00** for every active student who hadn't scanned. Weekends, holidays and days outside the term's dates are skipped.
- If a classroom device was offline, its scans arrive later and replace that day's absent marks.

Attendance records can't be edited or deleted in the dashboard. If a record is genuinely wrong, tell a super admin.

---

## Students

### The list

- **Search by name or ID**, and filter by **class** and **status** (Active / Inactive). **Clear** resets them.
- **Fingerprints** shows two finger icons. **Green** means that finger is enrolled. Hover to see details.
- Inactive students are greyed out.

### Adding a student

1. **Add student**.
2. Enter the **Full name**, **School ID** and **Class**.
3. **Add student**.
4. The next screen confirms the student was added. Click **Done**, and let a super admin know the student needs their fingerprints enrolled; only super admins can do that.

**Get the School ID right first time.** It's stored on the classroom device when the fingerprint is enrolled, and sent with every scan. If it's changed afterwards, the student's scans are refused until a super admin re-enrolls them.

### Importing students from Excel or CSV

To add a whole class list at once:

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
7. **Import N students**. They're added together, all at once. Let a super admin know they need their fingerprints enrolled.

To add the skipped rows, fix them in the same file and import it again: everyone already added is skipped, so nobody is added twice. Old `.xls` files aren't accepted; in Excel, **File → Save As → Excel Workbook (.xlsx)**. If School IDs start with 0, format the School ID column as **Text** in Excel before typing them, or Excel drops the 0 and the wrong ID is imported.

### Editing a student

**Edit** on the row lets you change the name, School ID or class. Click **Save changes**.

- **Changing the class** doesn't move the student's fingerprints; they stay on the old class's device. Ask a super admin to delete the student's fingers **before** you change the class, and to enroll them on the new device afterwards.
- **Changing the School ID** of an enrolled student breaks their scanning, as above. Coordinate with a super admin.
- The **Fingerprints** section shows each finger's sensor slot, or **Not enrolled**. You can see it but not change it; enrolling and deleting fingers is for super admins.

### Deactivating a student

**Deactivate** (and confirm) when a student leaves the school. An inactive student:

- isn't marked absent any more,
- can't scan in,
- keeps all their past attendance.

**Activate** brings them back. Students can't be deleted.

**A new student who hasn't had their fingerprints enrolled yet will be marked absent every day at 15:00.** If enrollment will take a few days, you can deactivate them until it's done.

---

## Academic: terms and holidays

### Terms

The **Terms** tab lists every term, its dates and whether it's active.

- **Add term:** choose **Term 1, 2 or 3**, type the **Year** (for example `2026/2027`), and set the **Start date** and **End date**. Always set the dates.
- **Set active** makes that term the current one. Only one term is active at a time.
- **Edit** changes the term, year or dates.
- **Delete** only works for a term with no attendance records yet.

**Why the active term matters:**

- Every scan and every absence is filed under the active term.
- Outside the term's dates, nothing is recorded and nobody is marked absent.
- **If no term is active, the devices can't record attendance at all.** They hold the scans until a term is set active.

At the start of each term: add it with its dates and **Set active** on or before the first day.

### Holidays

The **Holidays** tab lists holiday dates.

- **Add holiday:** pick the **Date** and type a **Label** (for example `Independence Day`).
- **Delete** removes one.

On a holiday nothing is recorded and nobody is marked absent. Add the term's public holidays and breaks as soon as you know them. Weekends don't need adding.

---

## Promotion

Used once a year, after the last term ends. Every active student moves up one form to the class with the same name (`1 Science 1` → `2 Science 1`), and students in the top form are deactivated because they've finished school.

**Talk to a super admin before you apply it.** After promotion, every classroom device has to be cleared and every student's fingerprints enrolled again on their new class's device, and only a super admin can do that.

1. Open **Promotion**. Nothing changes until you apply it.
2. Check the preview:
   - Each form's card shows how many students move up, or are deactivated.
   - A warning lists students who **can't be promoted** because their next class has no device. A super admin must add those devices first, or those students are skipped.
   - Click a form to see its students.
3. Check that the form marked **Inactive** really is the final year.
4. **Apply promotion → Confirm.** It can't be undone.

Afterwards, add the new Form 1 students and set the new school year's first term active.

---

## What the classroom devices show

Students place a finger on the device once when they arrive.

| Screen | Meaning |
|---|---|
| `PRESENT` | Recorded |
| `SAVED` | Recorded on the device while it was offline; it's sent later |
| `COOLDOWN` | Already scanned in the last minute; the first scan counted |
| `NO MATCH` | That finger isn't enrolled on this device |
| `NOT LOGGED` · `Holiday`, `Weekend`, `Before term` or `After term` | Not a school day for the system. Check the holidays and the term's dates if that's wrong. |
| `NOT LOGGED` · `Not on roster` | The student is inactive, or their School ID was changed after enrollment |
| `Offline`, `No server`, `NO KEY`, `AUTH FAIL`, `NO SENSOR`, `NO CLASS` | A device problem: tell a super admin |

---

## Common tasks

| Task | Steps |
|---|---|
| Start a new term | Academic → Add term (with dates) → Set active |
| Add a holiday | Academic → Holidays → Add holiday |
| New student | Students → Add student → ask a super admin to enroll their fingers |
| A whole class list | Students → Import → check the column names → choose the file → Import |
| Student left | Students → Deactivate |
| Student changed class | Ask a super admin to delete their fingers → Edit → change class → super admin enrolls them on the new device |
| A class's attendance this term | Attendance → Term + Classes → Summary |
| One student's attendance | Attendance → Students → By Student (or Records for each day) |
| Who was absent today | Attendance → From and To = today → Status = Absent |
| End of school year | Agree a date with a super admin → Promotion → add Form 1 students → set the new term active |
