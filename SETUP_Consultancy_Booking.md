# Setting up Typing Skill Consultancy (online appointment booking)

Students book a one-to-one typing consultancy from the app (**Dashboard > Typing Skill
Consultancy**). You decide the days and times from the **Consultancy Manager** page.
Everything is stored in one Google Sheet that you own, so there is no server to run.

| File | What it is |
|---|---|
| `consultancy.html`, `consultancy.js`, `consultancy.css` | The student booking page |
| `consultancy-admin.html` | Your Consultancy Manager (appointments, weekly times, special dates, settings) |
| `consultancy-config.js` | Holds the Web App URL (the one line you edit) |
| `GoogleAppsScript_Consultancy_Backend.gs` | The backend. Paste it into a **new** Google Sheet's Apps Script |

The booking backend is a **separate** script from the activation and results scripts, so it
does not touch them. (One Apps Script can only answer one kind of request.)

## Step 1 - Create the sheet

1. Go to [sheets.google.com](https://sheets.google.com) and create a **new** sheet, e.g.
   **"Smartech Consultancy Bookings"**.
2. Leave it empty. The tabs below are created for you.

## Step 2 - Add the backend script

1. In the sheet: **Extensions > Apps Script**.
2. Delete the sample code and paste the **whole** of `GoogleAppsScript_Consultancy_Backend.gs`.
3. Click **Save**.

## Step 3 - Set the admin password

1. Go back to the sheet and **reload the page**. A **Consultancy** menu appears.
2. **Consultancy > Set admin password...** and type a password (at least 6 characters; use
   12 or more, because the booking address is public).
3. The first time, Google asks you to allow the script. Choose your account, then
   **Advanced > Go to ... (unsafe) > Allow**. This is your own script asking to use your own
   sheet and to send email from your account.

## Step 4 - Deploy as a Web App

1. In Apps Script: **Deploy > New deployment**, type **Web app**.
2. **Execute as: Me.** **Who has access: Anyone.**
3. Click **Deploy** and copy the **Web app URL** (it ends in `/exec`).

## Step 5 - Put the URL in the app

Open `consultancy-config.js` and paste the URL between the quotes:

```js
window.CONSULTANCY_ENDPOINT = "https://script.google.com/macros/s/XXXXXXXX/exec";
```

Until this is done the student page says "Online booking isn't available yet" and shows
your email instead. The file is packed into the installer, so set the URL **before**
`npm run build`.

## Step 6 - Add your available times

1. In the app, on the Dashboard type **manage** (no box; just type it) and press
   **Open Consultancy Manager**. You can also open `consultancy-admin.html` directly.
2. The Web App URL is filled in. Enter your admin password and **Log in**.
3. Open **Weekly times**:
   - Switch a day **on**, then press **+ Add time range** as often as you like. Example for
     Monday: `10:00 to 13:00` and `16:00 to 19:00`. Each row shows how many sessions fit.
   - **Copy to other days** repeats one day's times on the days you tick.
   - Press **Save weekly times**. Students see the new times straight away.
4. Open **Specific dates** for exceptions. A date listed here **replaces** the weekly times
   for that day: choose **Closed all day** for a holiday, or **Open with special hours**
   (with as many ranges as you need) for a day that is normally closed or different.
5. Open **Settings** and check: session length, gap between sessions, students per slot,
   minimum notice, how many days ahead, session types, venue, fee text and a message above
   the calendar. Add an email under **Email me for each new booking** if you want one.
   Press **Save settings**.

## Day to day

- **Appointments** lists upcoming, today, past and cancelled bookings. Search by name, phone
  or reference. Click a row to call, WhatsApp or email the student, mark it **Completed**,
  **Did not attend** or **Cancelled**, and keep a private note.
- Cancelling from the admin page frees the time again and emails the student if they gave
  an email address. **Confirmed** and **Completed** bookings keep their time taken;
  **Cancelled** and **Did not attend** free it. You cannot restore a cancelled booking if
  someone else has booked that time since.
- Students can look up or cancel their own booking with the **reference** from the
  confirmation plus the **mobile number** they used.

## The sheet tabs (you can read them, but the Manager page is easier)

| Tab | Holds |
|---|---|
| `Settings` | One row per setting |
| `Availability` | `Day, From, To`. One row per time range; several rows per day are fine |
| `SpecificDates` | `Date, Type (CLOSED or CUSTOM), From, To, Note` |
| `Bookings` | One row per appointment |

If a tab is ever deleted, **Consultancy > Create / repair the sheet tabs** rebuilds it.

## Safety

- Every booking is checked again on the server inside a lock, so two students can never take
  the same slot, even at the same second.
- Admin actions need the password. After **8 wrong passwords** admin login is blocked for
  15 minutes (for everyone, so if you are locked out, wait and try again).
- The booking address is public by design (students use it). Only the password protects the
  student list, so choose a strong one. Change it any time from the **Consultancy** menu.
- Text typed by students is stored as plain text, so it cannot run as a spreadsheet formula.
- Email is best effort: if Google's daily mail limit is reached the booking still succeeds.
  A free Google account can send roughly 100 emails a day.

## After you edit the script

If you change `GoogleAppsScript_Consultancy_Backend.gs` later: paste the new version, then
**Deploy > Manage deployments > pencil icon > Version: New version > Deploy**. The URL stays
the same. Creating a brand-new deployment gives a **new** URL.

## If something looks wrong

| You see | Cause |
|---|---|
| "Online booking isn't available yet" | `CONSULTANCY_ENDPOINT` in `consultancy-config.js` is empty |
| "We couldn't load the available times" | The student is offline, the URL is wrong, or the Web App is not set to **Anyone** |
| "No appointments are open right now" | No weekly times saved, all days are further than the booking window, or **Accepting bookings** is off |
| A day you opened shows no times | The range is shorter than one session, or the minimum notice has passed for today |
| Admin: "No admin password yet" | Do Step 3 |
| Admin: "Wrong admin password" | Re-enter it, or set a new one from the Consultancy menu |
| Times look an hour or more off | Check **Time zone** in Settings (default `Asia/Kolkata`) |
