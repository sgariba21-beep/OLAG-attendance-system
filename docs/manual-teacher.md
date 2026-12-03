# Teacher Manual

**For:** teachers at Our Lady Of Grace SHS with a **Teacher** account. Your account shows the attendance and student list for **your class only**. You can look, but not change anything.

**Dashboard:** https://olag-attendance.vercel.app

---

## Signing in and out

1. Open the dashboard on a computer or phone.
2. Enter the **Email** and **Password** you were given and click **Sign in**.
3. You land on the **Attendance** page for your class.

Things to know:

- **Wrong passwords:** five in a row block that account for 15 minutes (the login page also counts down after three).
- **A sign-in lasts 12 hours at most**; then you sign in again.
- **10 minutes without using the dashboard** signs you out automatically.
- **Opening the dashboard in a new tab or window signs you out.** Use one tab.
- **To sign out:** on a computer, click **Sign out** at the bottom of the left-hand menu. On a phone, tap **More** in the bottom bar, then **Sign out**. Always sign out on a shared computer or phone.
- **Forgotten password:** ask a super admin to set up your account again.

---

## Your two pages

| Page | What you see |
|---|---|
| **Attendance** | Your class's attendance, day by day and in totals |
| **Students** | The students in your class and whether their fingerprints are enrolled |

Both pages update by themselves when a student scans. You don't need to reload.

Your class is shown with a lock symbol on the Attendance page. If you see **no students and no attendance**, your account isn't linked to the right class; ask a super admin to fix it.

---

## Attendance

### Filters

| Filter | What it does |
|---|---|
| **From** / **To** | Date range |
| **Term** | One term, or all terms |
| **Status** | Present, Absent, or both |
| **Students** | One or more of your students (you can type to search) |

Filters apply as soon as you change them. **Clear filters** (top right) resets them.

### Tabs

- **Records** — one row per student per day, newest first: date, name, School ID, class, term, time of the scan, and **Present** or **Absent**. 50 rows per page; use the page buttons below the table.
- **Summary** — your class's totals for each term: **Attendance %**, days present, days absent.
- **By Student** — each student's attendance %, days present and days absent.

**Attendance %** is days present ÷ (days present + days absent), for whatever your filters cover.

### Useful views

| To see… | Do this |
|---|---|
| Who's absent today | **From** and **To** = today, **Status** = Absent |
| Who scanned in today, and when | **From** and **To** = today, **Status** = Present |
| Each student's attendance this term | **Term** = this term → **By Student** |
| One student's days | **Students** = that student → **Records** |

### How attendance is recorded

- A student is **present** when they scan their finger on the class device. The time shown is when they scanned.
- At **15:00**, everyone in the school who hasn't scanned that day is marked **absent**. Until then, a student who hasn't scanned simply has no record yet.
- Weekends, holidays and days outside the term aren't recorded at all.
- If the device was offline, its scans arrive later and change that day's **Absent** to **Present**.

You can't edit attendance. If a record is wrong, tell an admin.

---

## Students

The list shows your class: name, School ID, fingerprints and status.

- **Search by name or ID**, or filter by **status** (Active / Inactive).
- **Fingerprints:** two finger icons. **Green** means that finger is enrolled; grey means not enrolled. A student with no green fingers can't scan in yet and will be marked absent; tell an admin.
- **Inactive** students (greyed out) have left the class or school. They aren't marked absent and can't scan in.

---

## The classroom device

Students place a finger on the sensor **once** when they arrive. The screen shows the result:

| Screen | Meaning | What to do |
|---|---|---|
| `CHECKING` + name, then `PRESENT` | Recorded | Nothing |
| `SAVED` + `Sends later` | The internet was slow; the scan is saved and sent shortly | Nothing |
| `SAVED` | Recorded on the device while it's offline; sent automatically later | Nothing |
| `COOLDOWN` | Already scanned in the last minute; the first scan counted | Nothing |
| `NO MATCH` | That finger isn't enrolled on this device | Try the other enrolled finger. Make sure the student is at their own class device. If it keeps happening, tell an admin. |
| `NOT LOGGED` · `Holiday` / `Weekend` / `Before term` / `After term` | Today isn't a school day in the system | If it should be, tell an admin |
| `NOT LOGGED` · `Not on roster` | The system doesn't recognise the student | Tell an admin |

Tips for a good scan:

- Clean, dry finger, placed flat in the middle of the sensor.
- Hold it still until the screen changes.
- A cut or very dry finger may not read. Students enrolled with two fingers can use the other one.

The screen goes dark after 2 minutes of no use. Touching the sensor wakes it.

**Report these to an admin or super admin:** `Offline` or `No server` for more than a short while, `NO KEY`, `AUTH FAIL`, `NO SENSOR`, `NO CLASS`, `NOT LOGGED` with `Wrong device` or `Clock wrong`, a blank screen, or a device that's been unplugged or damaged.

**Don't unplug a device that shows `OTA UPDATE`.** It's installing an update and restarts by itself.
