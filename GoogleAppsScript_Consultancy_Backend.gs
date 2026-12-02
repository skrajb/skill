/**
 * ============================================================
 *  Smartech Typing Skill Consultancy — Booking Backend
 *  (Google Apps Script web app + one Google Sheet)
 * ------------------------------------------------------------
 *  HOW TO SET UP  (full steps: SETUP_Consultancy_Booking.md)
 *   1. Create a NEW Google Sheet, e.g. "Smartech Consultancy Bookings".
 *   2. Extensions > Apps Script. Delete the sample code and paste this
 *      WHOLE file. Save.
 *   3. Reload the sheet. A "Consultancy" menu appears:
 *        Consultancy > Set admin password...
 *   4. Deploy > New deployment > type "Web app"
 *        Execute as: Me      Who has access: Anyone
 *      Copy the /exec URL into  consultancy-config.js
 *   5. Open consultancy-admin.html, log in, and add your weekly times.
 *
 *  This is a SEPARATE script from the activation / results scripts, so
 *  it does not touch them. (A script can only have one doGet/doPost.)
 *
 *  THE SHEET TABS (created automatically; all cells are plain text)
 *   Settings       Setting | Value | What it does
 *   Availability   Day | From | To           one row per time range,
 *                                            several rows per day allowed
 *   SpecificDates  Date | Type | From | To | Note
 *                                            Type = CLOSED (whole day) or
 *                                            CUSTOM (own times that day)
 *   Bookings       one row per appointment
 *  You can edit them by hand, but the admin page is easier.
 *
 *  SAFETY
 *   - Every booking is re-checked on the server inside a script lock,
 *     so two people can never take the same slot.
 *   - Admin actions need ADMIN_PASSWORD (Script properties). Repeated
 *     wrong passwords lock admin login for 15 minutes.
 *   - Students can only look up / cancel with Reference + phone number.
 * ============================================================
 */

var DAYS_ = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
var MONTHS_ = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

var TAB = { settings: 'Settings', weekly: 'Availability', dates: 'SpecificDates', bookings: 'Bookings' };
var HEAD = {
  Settings: ['Setting', 'Value', 'What it does'],
  Availability: ['Day', 'From', 'To'],
  SpecificDates: ['Date', 'Type', 'From', 'To', 'Note'],
  Bookings: ['Ref', 'Created', 'Date', 'From', 'To', 'Name', 'Phone', 'Email', 'Goal', 'Languages', 'Speed', 'Mode', 'Notes', 'Status', 'Admin note']
};

/* status values. CONFIRMED and COMPLETED keep a slot taken. */
var STATUS_ = { CONFIRMED: 1, COMPLETED: 1, CANCELLED: 1, NO_SHOW: 1 };
var BLOCKING_ = { CONFIRMED: 1, COMPLETED: 1 };

var SETTING_KEYS = [
  ['title', 'Typing Skill Consultancy', 'Heading shown on the booking page'],
  ['bookingOpen', 'yes', 'yes = students can book, no = booking paused'],
  ['slotMinutes', '30', 'Length of one session in minutes'],
  ['bufferMinutes', '0', 'Rest gap between two sessions in minutes'],
  ['minNoticeHours', '3', 'How many hours ahead a student must book'],
  ['maxAdvanceDays', '30', 'How many days ahead a student can book'],
  ['capacity', '1', 'Students that can share one time slot'],
  ['maxActivePerPhone', '2', 'Upcoming bookings allowed for one phone number'],
  ['modes', 'In-person at the institute|Phone call|Video call (WhatsApp)', 'Session types students can choose, separated by |'],
  ['venue', 'Smartech Education Computer Institute, Patiala', 'Where in-person sessions happen (shown in the confirmation)'],
  ['fee', '', 'Optional: fee text shown on the page, e.g. Free first session'],
  ['intro', '', 'Optional: extra message shown above the calendar'],
  ['notifyEmail', '', 'Optional: email that gets a mail for every new booking'],
  ['timezone', 'Asia/Kolkata', 'Time zone for all times on the page']
];

/* ============================================================
 *  Web app entry points
 * ============================================================ */
function doGet(e) {
  var p = (e && e.parameter) || {};
  var a = String(p.action || 'availability').toLowerCase();
  try {
    if (a === 'availability') return json_(actAvailability_());
    if (a === 'ping') return json_({ ok: true });
    return json_({ ok: false, code: 'BAD_ACTION', error: 'Unknown action.' });
  } catch (err) { return fail_(err); }
}

function doPost(e) {
  var b;
  try { b = JSON.parse(e.postData.contents); } catch (x) {
    return json_({ ok: false, code: 'BAD_REQUEST', error: 'The request could not be read.' });
  }
  try {
    var a = String(b.action || '');
    if (a === 'book') return json_(actBook_(b));
    if (a === 'lookup') return json_(actLookup_(b));
    if (a === 'cancel') return json_(actCancel_(b));
    if (a.indexOf('admin_') === 0) {
      var auth = adminAuth_(b);
      if (!auth.ok) return json_(auth);
      if (a === 'admin_get') return json_(admGet_());
      if (a === 'admin_saveWeekly') return json_(admSaveWeekly_(b));
      if (a === 'admin_saveDates') return json_(admSaveDates_(b));
      if (a === 'admin_saveSettings') return json_(admSaveSettings_(b));
      if (a === 'admin_updateBooking') return json_(admUpdateBooking_(b));
      if (a === 'admin_deleteBooking') return json_(admDeleteBooking_(b));
    }
    return json_({ ok: false, code: 'BAD_ACTION', error: 'Unknown action.' });
  } catch (err) { return fail_(err); }
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
function fail_(err) {
  console.error(String(err && err.stack || err));
  return json_({ ok: false, code: 'SERVER', error: 'Something went wrong on the server. Please try again.' });
}
function bad_(error, field) {
  var o = { ok: false, code: 'BAD_INPUT', error: error };
  if (field) o.field = field;
  return o;
}
function withLock_(fn) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) {
    return { ok: false, code: 'BUSY', error: 'The server is busy. Please try again in a few seconds.' };
  }
  try { return fn(); } finally { lock.releaseLock(); }
}

/* ============================================================
 *  Sheet storage. Everything is written as plain TEXT so Sheets
 *  never turns "10:30" or "2026-12-05" into a date/time value.
 * ============================================================ */
function sheet_(name) {
  var ss = SpreadsheetApp.getActiveSpreadsheet(), sh = ss.getSheetByName(name);
  if (sh) return sh;
  sh = ss.insertSheet(name);
  var head = HEAD[name];
  sh.getRange(1, 1, 1, head.length).setNumberFormat('@').setValues([head]).setFontWeight('bold');
  sh.setFrozenRows(1);
  if (name === TAB.settings) {
    put_(sh, SETTING_KEYS.map(function (k) { return [k[0], k[1], k[2]]; }), 3);
  }
  return sh;
}

function put_(sh, rows, ncols) {
  var last = sh.getLastRow();
  if (last > 1) sh.getRange(2, 1, last - 1, ncols).clearContent();
  if (rows.length) sh.getRange(2, 1, rows.length, ncols).setNumberFormat('@').setValues(rows);
}

function rows_(name) {
  var sh = sheet_(name), last = sh.getLastRow();
  if (last < 2) return [];
  return sh.getRange(2, 1, last - 1, HEAD[name].length).getDisplayValues();
}

function putRow_(name, sheetRow, values) {
  sheet_(name).getRange(sheetRow, 1, 1, HEAD[name].length).setNumberFormat('@').setValues([values]);
}

/* ---------- text helpers ---------- */
function clean_(v, max) {
  return String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}
function cleanMulti_(v, max) {
  return String(v == null ? '' : v).replace(/\r/g, '').replace(/[\u0000-\u0009\u000b-\u001f\u007f]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n').trim().slice(0, max);
}
/* a cell that starts with = + - @ could be read as a formula if the sheet is exported */
function cell_(v) { v = String(v == null ? '' : v); return /^[=+\-@]/.test(v) ? "'" + v : v; }
function uncell_(v) { v = String(v == null ? '' : v); return /^'[=+\-@]/.test(v) ? v.slice(1) : v; }
function int_(v, lo, hi, dflt) {
  var n = Math.floor(Number(v));
  if (!isFinite(n)) return dflt;
  return Math.max(lo, Math.min(hi, n));
}

/* ---------- time helpers (all times are minutes after midnight, in the settings time zone) ---------- */
function toMin_(v) {
  var m = /^\s*(\d{1,2})(?::(\d{2}))?(?::\d{2})?\s*([ap]\.?m\.?)?\s*$/i.exec(String(v == null ? '' : v));
  if (!m) return -1;
  var h = Number(m[1]), mi = m[2] ? Number(m[2]) : 0, ap = m[3] ? m[3].charAt(0).toLowerCase() : '';
  if (mi > 59) return -1;
  if (ap) {
    if (h < 1 || h > 12) return -1;
    if (ap === 'p' && h < 12) h += 12;
    if (ap === 'a' && h === 12) h = 0;
  }
  if (h > 23) return -1;
  return h * 60 + mi;
}
function pad2_(n) { return (n < 10 ? '0' : '') + n; }
function hhmm_(min) { return pad2_(Math.floor(min / 60)) + ':' + pad2_(min % 60); }
function fmt12_(min) {
  var h = Math.floor(min / 60), m = min % 60, ap = h >= 12 ? 'PM' : 'AM';
  h = h % 12; if (h === 0) h = 12;
  return h + ':' + pad2_(m) + ' ' + ap;
}
function isDate_(s) {
  var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s));
  if (!m) return false;
  var y = +m[1], mo = +m[2], d = +m[3], dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}
function dayNum_(s) { var m = String(s).split('-'); return Math.round(Date.UTC(+m[0], +m[1] - 1, +m[2]) / 864e5); }
function weekdayOf_(s) { var m = String(s).split('-'); return new Date(Date.UTC(+m[0], +m[1] - 1, +m[2])).getUTCDay(); }
function addDays_(s, n) { return new Date((dayNum_(s) + n) * 864e5).toISOString().slice(0, 10); }
function dayIndex_(v) {
  var s = String(v == null ? '' : v).trim().toLowerCase().slice(0, 3);
  for (var i = 0; i < 7; i++) if (DAYS_[i].toLowerCase().slice(0, 3) === s && s) return i;
  return -1;
}
function dateText_(s) {
  var m = String(s).split('-');
  return DAYS_[weekdayOf_(s)] + ', ' + Number(m[2]) + ' ' + MONTHS_[Number(m[1]) - 1] + ' ' + m[0];
}

/* "now" is a function so tests can move the clock */
function now_() { return new Date(); }
function nowLocal_(tz) {
  var s = Utilities.formatDate(now_(), tz, 'yyyy-MM-dd HH:mm');
  return { date: s.slice(0, 10), min: Number(s.slice(11, 13)) * 60 + Number(s.slice(14, 16)), stamp: s };
}

/* ============================================================
 *  Reading the sheet
 * ============================================================ */
function getSettings_() {
  var raw = {};
  SETTING_KEYS.forEach(function (k) { raw[k[0]] = k[1]; });
  rows_(TAB.settings).forEach(function (r) {
    var key = String(r[0]).trim();
    if (raw.hasOwnProperty(key)) raw[key] = String(r[1]);
  });
  var modes = String(raw.modes).split('|').map(function (m) { return clean_(m, 40); }).filter(String);
  var tz = clean_(raw.timezone, 60) || 'Asia/Kolkata';
  try { Utilities.formatDate(new Date(0), tz, 'yyyy'); } catch (e) { tz = 'Asia/Kolkata'; }
  return {
    title: clean_(raw.title, 80) || 'Typing Skill Consultancy',
    bookingOpen: !/^(no|false|0|off)$/i.test(String(raw.bookingOpen).trim()),
    slotMinutes: int_(raw.slotMinutes, 5, 240, 30),
    bufferMinutes: int_(raw.bufferMinutes, 0, 120, 0),
    minNoticeHours: int_(raw.minNoticeHours, 0, 720, 3),
    maxAdvanceDays: int_(raw.maxAdvanceDays, 1, 180, 30),
    capacity: int_(raw.capacity, 1, 50, 1),
    maxActivePerPhone: int_(raw.maxActivePerPhone, 1, 20, 2),
    modes: modes.length ? modes : ['Consultation'],
    venue: clean_(raw.venue, 200),
    fee: clean_(raw.fee, 100),
    intro: cleanMulti_(raw.intro, 600),
    notifyEmail: clean_(raw.notifyEmail, 100),
    timezone: tz
  };
}

function getWeekly_() {
  var out = [];
  rows_(TAB.weekly).forEach(function (r) {
    var d = dayIndex_(r[0]), f = toMin_(r[1]), t = toMin_(r[2]);
    if (d >= 0 && f >= 0 && t > f) out.push({ day: d, from: f, to: t });
  });
  return out;
}

function getDates_() {
  var out = [];
  rows_(TAB.dates).forEach(function (r) {
    var date = String(r[0]).trim();
    if (!isDate_(date)) return;
    var closed = /^closed$/i.test(String(r[1]).trim());
    out.push({ date: date, closed: closed, from: closed ? -1 : toMin_(r[2]), to: closed ? -1 : toMin_(r[3]), note: uncell_(r[4]) });
  });
  return out;
}

function rowToBooking_(r, i) {
  var date = String(r[2]).trim(), f = toMin_(r[3]), t = toMin_(r[4]);
  if (!String(r[0]).trim() || !isDate_(date) || f < 0 || t <= f) return null;
  var st = String(r[13] || 'CONFIRMED').trim().toUpperCase();
  return {
    row: i + 2, ref: String(r[0]).trim(), created: String(r[1]), date: date, from: f, to: t,
    name: uncell_(r[5]), phone: String(r[6]).trim(), email: uncell_(r[7]), goal: uncell_(r[8]),
    languages: uncell_(r[9]), speed: uncell_(r[10]), mode: uncell_(r[11]), notes: uncell_(r[12]),
    status: STATUS_[st] ? st : 'CONFIRMED', adminNote: uncell_(r[14])
  };
}

function getBookings_() {
  var out = [];
  rows_(TAB.bookings).forEach(function (r, i) {
    var b = rowToBooking_(r, i);
    if (b) out.push(b);
  });
  return out;
}

function loadCtx_() {
  var st = getSettings_();
  return { settings: st, weekly: getWeekly_(), dates: getDates_(), bookings: getBookings_(), now: nowLocal_(st.timezone) };
}

/* ============================================================
 *  Slot generation (pure: no sheet access, easy to test)
 * ============================================================ */
function mergeRanges_(list) {
  list = list.slice().sort(function (a, b) { return a[0] - b[0] || a[1] - b[1]; });
  var out = [];
  list.forEach(function (r) {
    var last = out[out.length - 1];
    if (last && r[0] < last[1]) last[1] = Math.max(last[1], r[1]);
    else out.push([r[0], r[1]]);
  });
  return out;
}

/* the open time ranges for one date: a specific-date entry replaces the weekly times */
function rangesFor_(dateStr, weekly, dates) {
  var ex = dates.filter(function (d) { return d.date === dateStr; });
  var rs;
  if (ex.length) {
    if (ex.some(function (e) { return e.closed; })) return [];
    rs = ex.filter(function (e) { return e.from >= 0 && e.to > e.from; }).map(function (e) { return [e.from, e.to]; });
  } else {
    var wd = weekdayOf_(dateStr);
    rs = weekly.filter(function (w) { return w.day === wd; }).map(function (w) { return [w.from, w.to]; });
  }
  return mergeRanges_(rs);
}

/* every slot of a date with how many places are still free (free can be 0) */
function slotsForDate_(dateStr, ctx) {
  var st = ctx.settings, now = ctx.now;
  if (dateStr < now.date) return [];
  if (dayNum_(dateStr) - dayNum_(now.date) > st.maxAdvanceDays) return [];
  var step = st.slotMinutes + st.bufferMinutes;
  var earliest = dayNum_(now.date) * 1440 + now.min + st.minNoticeHours * 60;
  var base = dayNum_(dateStr) * 1440;
  var taken = ctx.bookings.filter(function (b) { return b.date === dateStr && BLOCKING_[b.status]; });
  var out = [];
  rangesFor_(dateStr, ctx.weekly, ctx.dates).forEach(function (r) {
    for (var t = r[0]; t + st.slotMinutes <= r[1]; t += step) {
      if (base + t < earliest) continue;
      var e = t + st.slotMinutes, used = 0;
      taken.forEach(function (b) { if (b.from < e && b.to > t) used++; });
      out.push({ from: t, to: e, free: st.capacity - used });
    }
  });
  return out;
}

/* ============================================================
 *  Public actions
 * ============================================================ */
function actAvailability_() {
  var ctx = loadCtx_(), st = ctx.settings, slots = {};
  if (st.bookingOpen) {
    for (var i = 0; i <= st.maxAdvanceDays; i++) {
      var d = addDays_(ctx.now.date, i);
      var free = slotsForDate_(d, ctx).filter(function (s) { return s.free > 0; })
        .map(function (s) { return [hhmm_(s.from), hhmm_(s.to)]; });
      if (free.length) slots[d] = free;
    }
  }
  var tzLabel = st.timezone;
  try { tzLabel = Utilities.formatDate(now_(), st.timezone, 'z'); } catch (e) {}
  return {
    ok: true,
    config: {
      title: st.title, bookingOpen: st.bookingOpen, slotMinutes: st.slotMinutes, modes: st.modes,
      venue: st.venue, fee: st.fee, intro: st.intro, today: ctx.now.date,
      maxAdvanceDays: st.maxAdvanceDays, timezone: st.timezone, tzLabel: tzLabel
    },
    slots: slots
  };
}

function normPhone_(v) {
  var d = String(v == null ? '' : v).replace(/\D+/g, '');
  if (d.length === 12 && d.indexOf('91') === 0) d = d.slice(2);
  if (d.length === 11 && d.charAt(0) === '0') d = d.slice(1);
  return d;
}
function normRef_(v) { return String(v == null ? '' : v).toUpperCase().replace(/[^A-Z0-9]/g, ''); }
function newRef_(bookings) {
  var A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', used = {}, r, i;
  bookings.forEach(function (b) { used[normRef_(b.ref)] = 1; });
  do {
    r = 'TSC-';
    for (i = 0; i < 6; i++) r += A.charAt(Math.floor(Math.random() * A.length));
  } while (used[normRef_(r)]);
  return r;
}

var LANGS_ = ['English', 'Punjabi', 'Hindi'];

function actBook_(b) {
  if (String(b.hp || '').trim()) return { ok: true, fake: true };   // honeypot: bots fill hidden fields

  var name = clean_(b.name, 80);
  if (name.length < 2) return bad_('Please enter your name.', 'name');
  var phone = normPhone_(b.phone);
  if (!/^\d{10,15}$/.test(phone)) return bad_('Enter a valid mobile number (10 digits).', 'phone');
  var email = clean_(b.email, 100);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return bad_('That email address does not look right.', 'email');
  var date = String(b.date || '').trim();
  var start = toMin_(b.start);
  if (!isDate_(date) || start < 0) return bad_('Please choose a date and time.', 'slot');

  var goal = clean_(b.goal, 120);
  var speed = clean_(b.speed, 40);
  var notes = cleanMulti_(b.notes, 500);
  var langs = (Array.isArray(b.languages) ? b.languages : []).filter(function (l) { return LANGS_.indexOf(l) >= 0; });
  langs = langs.filter(function (l, i) { return langs.indexOf(l) === i; });

  var result = withLock_(function () {
    var ctx = loadCtx_(), st = ctx.settings;
    if (!st.bookingOpen) return { ok: false, code: 'CLOSED', error: 'Booking is paused right now. Please check back later.' };

    var mode = clean_(b.mode, 40);
    if (!mode) mode = st.modes[0];
    if (st.modes.indexOf(mode) < 0) return bad_('Please choose how you want to meet.', 'mode');

    var slot = slotsForDate_(date, ctx).filter(function (s) { return s.from === start; })[0];
    if (!slot) return { ok: false, code: 'SLOT_GONE', error: 'That time is no longer open. Please pick another time.' };
    if (slot.free < 1) return { ok: false, code: 'SLOT_TAKEN', error: 'Someone just booked that time. Please pick another one.' };

    var active = ctx.bookings.filter(function (x) { return x.phone === phone && x.status === 'CONFIRMED' && x.date >= ctx.now.date; }).length;
    if (active >= st.maxActivePerPhone) {
      return { ok: false, code: 'TOO_MANY', error: 'This number already has ' + active + ' upcoming appointment' + (active > 1 ? 's' : '') + '. Cancel one first or contact us.' };
    }

    var ref = newRef_(ctx.bookings);
    var row = [ref, ctx.now.stamp, date, hhmm_(slot.from), hhmm_(slot.to), cell_(name), phone, cell_(email), cell_(goal),
               langs.join(', '), cell_(speed), cell_(mode), cell_(notes), 'CONFIRMED', ''];
    var sh = sheet_(TAB.bookings);
    putRow_(TAB.bookings, sh.getLastRow() + 1, row);
    return {
      ok: true,
      booking: { ref: ref, date: date, from: hhmm_(slot.from), to: hhmm_(slot.to), name: name, mode: mode, venue: st.venue },
      _mail: { ref: ref, date: date, from: slot.from, to: slot.to, name: name, phone: phone, email: email, goal: goal, languages: langs.join(', '),
               speed: speed, mode: mode, notes: notes, venue: st.venue, st: st }
    };
  });

  if (result.ok && result._mail) {
    var m = result._mail; delete result._mail;
    result.emailed = mailNewBooking_(m);
  }
  return result;
}

function findByRefPhone_(b) {
  var ref = normRef_(b.ref), phone = normPhone_(b.phone);
  if (!ref || !phone) return null;
  var list = getBookings_();
  for (var i = 0; i < list.length; i++) if (normRef_(list[i].ref) === ref && list[i].phone === phone) return list[i];
  return null;
}

function publicBooking_(bk, ctx) {
  var startAbs = dayNum_(bk.date) * 1440 + bk.from, nowAbs = dayNum_(ctx.now.date) * 1440 + ctx.now.min;
  return {
    ref: bk.ref, date: bk.date, from: hhmm_(bk.from), to: hhmm_(bk.to), name: bk.name, mode: bk.mode,
    venue: ctx.settings.venue, status: bk.status, canCancel: bk.status === 'CONFIRMED' && startAbs > nowAbs
  };
}

function actLookup_(b) {
  var bk = findByRefPhone_(b);
  if (!bk) return { ok: false, code: 'NOT_FOUND', error: 'No booking matches that reference and phone number.' };
  var st = getSettings_();
  return { ok: true, booking: publicBooking_(bk, { settings: st, now: nowLocal_(st.timezone) }) };
}

function actCancel_(b) {
  var out = withLock_(function () {
    var bk = findByRefPhone_(b);
    if (!bk) return { ok: false, code: 'NOT_FOUND', error: 'No booking matches that reference and phone number.' };
    var st = getSettings_(), ctx = { settings: st, now: nowLocal_(st.timezone) };
    var pub = publicBooking_(bk, ctx);
    if (bk.status === 'CANCELLED') return { ok: true, booking: pub };
    if (!pub.canCancel) return { ok: false, code: 'NOT_CANCELLABLE', error: 'This appointment can no longer be cancelled online. Please contact us.' };
    var rows = rows_(TAB.bookings), r = rows[bk.row - 2].slice();
    r[13] = 'CANCELLED';
    r[14] = cell_(clean_((uncell_(r[14]) ? uncell_(r[14]) + ' | ' : '') + 'Cancelled by student ' + ctx.now.stamp, 500));
    putRow_(TAB.bookings, bk.row, r);
    bk.status = 'CANCELLED';
    return { ok: true, booking: publicBooking_(bk, ctx), _mail: { bk: bk, st: st } };
  });
  if (out.ok && out._mail) { var m = out._mail; delete out._mail; mailStudentCancelled_(m.bk, m.st); }
  return out;
}

/* ============================================================
 *  Email (best effort: a mail problem never blocks a booking)
 * ============================================================ */
function whenText_(date, from, to) {
  return dateText_(date) + ', ' + fmt12_(from) + (to != null ? ' - ' + fmt12_(to) : '');
}

function mailNewBooking_(m) {
  var st = m.st, emailed = false;
  var when = whenText_(m.date, m.from, m.to);
  try {
    if (st.notifyEmail) {
      MailApp.sendEmail({
        to: st.notifyEmail, name: st.title,
        subject: 'New consultancy booking: ' + dateText_(m.date) + ' ' + fmt12_(m.from) + ' - ' + m.name,
        body: ['New appointment', '',
          'Reference: ' + m.ref, 'When: ' + when, 'Name: ' + m.name, 'Phone: ' + m.phone,
          'Email: ' + (m.email || '-'), 'Looking for: ' + (m.goal || '-'), 'Languages: ' + (m.languages || '-'),
          'Current speed: ' + (m.speed || '-'), 'Session type: ' + m.mode, 'Notes: ' + (m.notes || '-')].join('\n')
      });
    }
  } catch (e) { console.error('Admin mail failed: ' + e); }
  try {
    if (m.email) {
      var opts = {
        to: m.email, name: st.title,
        subject: 'Your appointment is booked: ' + dateText_(m.date) + ', ' + fmt12_(m.from),
        body: ['Hello ' + m.name + ',', '',
          'Your ' + st.title + ' appointment is confirmed.', '',
          'When: ' + when, 'Session type: ' + m.mode,
          (m.venue && /in-person/i.test(m.mode) ? 'Where: ' + m.venue : ''),
          'Booking reference: ' + m.ref, '',
          'To cancel, open the booking page and use "Manage my booking" with this reference and your phone number.'
        ].filter(function (x, i, a) { return x !== '' || a[i - 1] !== ''; }).join('\n')
      };
      if (st.notifyEmail) opts.replyTo = st.notifyEmail;
      MailApp.sendEmail(opts);
      emailed = true;
    }
  } catch (e) { console.error('Student mail failed: ' + e); }
  return emailed;
}

function mailStudentCancelled_(bk, st) {
  try {
    if (st.notifyEmail) {
      MailApp.sendEmail({
        to: st.notifyEmail, name: st.title,
        subject: 'Consultancy booking cancelled: ' + dateText_(bk.date) + ' ' + fmt12_(bk.from) + ' - ' + bk.name,
        body: bk.name + ' (' + bk.phone + ') cancelled ' + bk.ref + ' for ' + whenText_(bk.date, bk.from, bk.to) + '.'
      });
    }
  } catch (e) { console.error('Cancel mail failed: ' + e); }
}

function mailAdminCancelled_(bk, st) {
  try {
    if (!bk.email) return;
    var opts = {
      to: bk.email, name: st.title,
      subject: 'Your appointment was cancelled: ' + dateText_(bk.date) + ', ' + fmt12_(bk.from),
      body: 'Hello ' + bk.name + ',\n\nYour appointment on ' + whenText_(bk.date, bk.from, bk.to) +
        ' (reference ' + bk.ref + ') has been cancelled by the institute. Please open the booking page to choose another time.'
    };
    if (st.notifyEmail) opts.replyTo = st.notifyEmail;
    MailApp.sendEmail(opts);
  } catch (e) { console.error('Cancel mail failed: ' + e); }
}

/* ============================================================
 *  Admin actions (password protected)
 * ============================================================ */
function adminAuth_(b) {
  var cache = CacheService.getScriptCache(), fails = Number(cache.get('admfail') || 0);
  if (fails >= 8) return { ok: false, code: 'LOCKED', error: 'Too many wrong passwords. Try again in 15 minutes.' };
  var pw = PropertiesService.getScriptProperties().getProperty('ADMIN_PASSWORD');
  if (!pw) return { ok: false, code: 'NO_PASSWORD', error: 'No admin password yet. In the sheet use Consultancy > Set admin password.' };
  if (String(b.admin || '') !== pw) {
    cache.put('admfail', String(fails + 1), 900);
    return { ok: false, code: 'WRONG_PASSWORD', error: 'Wrong admin password.' };
  }
  if (fails) cache.remove('admfail');
  return { ok: true };
}

function bookingOut_(bk) {
  return {
    ref: bk.ref, created: bk.created, date: bk.date, from: hhmm_(bk.from), to: hhmm_(bk.to), name: bk.name, phone: bk.phone,
    email: bk.email, goal: bk.goal, languages: bk.languages, speed: bk.speed, mode: bk.mode, notes: bk.notes,
    status: bk.status, adminNote: bk.adminNote
  };
}

function admGet_() {
  var ctx = loadCtx_(), st = ctx.settings;
  return {
    ok: true,
    now: { date: ctx.now.date, min: ctx.now.min },
    settings: {
      title: st.title, bookingOpen: st.bookingOpen, slotMinutes: st.slotMinutes, bufferMinutes: st.bufferMinutes,
      minNoticeHours: st.minNoticeHours, maxAdvanceDays: st.maxAdvanceDays, capacity: st.capacity,
      maxActivePerPhone: st.maxActivePerPhone, modes: st.modes, venue: st.venue, fee: st.fee, intro: st.intro,
      notifyEmail: st.notifyEmail, timezone: st.timezone
    },
    weekly: ctx.weekly.map(function (w) { return { day: w.day, from: hhmm_(w.from), to: hhmm_(w.to) }; }),
    dates: ctx.dates.map(function (d) {
      return { date: d.date, closed: d.closed, from: d.closed ? '' : hhmm_(d.from), to: d.closed ? '' : hhmm_(d.to), note: d.note };
    }),
    bookings: ctx.bookings.map(bookingOut_)
  };
}

/* one {from,to} entry -> minutes, or an error text */
function parseRange_(o, label) {
  var f = toMin_(o && o.from), t = toMin_(o && o.to);
  if (f < 0 || t < 0) return { error: label + ': enter both times.' };
  if (t <= f) return { error: label + ': ' + fmt12_(f) + ' to ' + fmt12_(t) + ' is not valid. The end time must be after the start time.' };
  return { from: f, to: t };
}
function overlapError_(ranges, label) {
  var s = ranges.slice().sort(function (a, b) { return a.from - b.from; });
  for (var i = 1; i < s.length; i++) {
    if (s[i].from < s[i - 1].to) {
      return label + ': ' + fmt12_(s[i - 1].from) + '-' + fmt12_(s[i - 1].to) + ' overlaps ' + fmt12_(s[i].from) + '-' + fmt12_(s[i].to) + '.';
    }
  }
  return '';
}

function admSaveWeekly_(b) {
  var list = Array.isArray(b.weekly) ? b.weekly : null;
  if (!list) return bad_('No schedule received.');
  if (list.length > 100) return bad_('Too many time ranges.');
  var byDay = {}, d, i;
  for (i = 0; i < list.length; i++) {
    d = Math.floor(Number(list[i].day));
    if (!(d >= 0 && d <= 6)) return bad_('Unknown day in schedule.');
    var r = parseRange_(list[i], DAYS_[d]);
    if (r.error) return bad_(r.error);
    (byDay[d] = byDay[d] || []).push(r);
  }
  var rows = [];
  for (d = 0; d < 7; d++) {
    if (!byDay[d]) continue;
    var err = overlapError_(byDay[d], DAYS_[d]);
    if (err) return bad_(err);
    byDay[d].sort(function (a, b2) { return a.from - b2.from; }).forEach(function (r2) {
      rows.push([DAYS_[d], hhmm_(r2.from), hhmm_(r2.to)]);
    });
  }
  return withLock_(function () {
    put_(sheet_(TAB.weekly), rows, 3);
    return { ok: true, saved: rows.length };
  });
}

function admSaveDates_(b) {
  var list = Array.isArray(b.dates) ? b.dates : null;
  if (!list) return bad_('No dates received.');
  if (list.length > 500) return bad_('Too many date entries.');
  var by = {}, i;
  for (i = 0; i < list.length; i++) {
    var e = list[i], date = String(e.date || '').trim();
    if (!isDate_(date)) return bad_('One of the specific dates is not a valid date.');
    var o = by[date] = by[date] || { closed: false, ranges: [], note: '' };
    o.note = clean_(e.note, 120) || o.note;
    if (e.closed) { o.closed = true; continue; }
    var r = parseRange_(e, dateText_(date));
    if (r.error) return bad_(r.error);
    o.ranges.push(r);
  }
  var rows = [], dates = Object.keys(by).sort();
  for (i = 0; i < dates.length; i++) {
    var x = by[dates[i]];
    if (x.closed && x.ranges.length) return bad_(dateText_(dates[i]) + ' is set to both closed and open hours. Pick one.');
    if (x.closed) { rows.push([dates[i], 'CLOSED', '', '', cell_(x.note)]); continue; }
    var err = overlapError_(x.ranges, dateText_(dates[i]));
    if (err) return bad_(err);
    x.ranges.sort(function (a, b2) { return a.from - b2.from; }).forEach(function (r2) {
      rows.push([dates[i], 'CUSTOM', hhmm_(r2.from), hhmm_(r2.to), cell_(x.note)]);
    });
  }
  return withLock_(function () {
    put_(sheet_(TAB.dates), rows, 5);
    return { ok: true, saved: rows.length };
  });
}

function admSaveSettings_(b) {
  var s = b.settings;
  if (!s || typeof s !== 'object') return bad_('No settings received.');
  var v = {};
  function num(key, label, lo, hi) {
    var n = Number(s[key]);
    if (!isFinite(n) || Math.floor(n) !== n || n < lo || n > hi) return label + ' must be a whole number from ' + lo + ' to ' + hi + '.';
    v[key] = String(n); return '';
  }
  var err = num('slotMinutes', 'Session length', 5, 240) || num('bufferMinutes', 'Gap between sessions', 0, 120) ||
    num('minNoticeHours', 'Minimum notice', 0, 720) || num('maxAdvanceDays', 'Booking window', 1, 180) ||
    num('capacity', 'People per time slot', 1, 50) || num('maxActivePerPhone', 'Upcoming bookings per phone', 1, 20);
  if (err) return bad_(err);

  var modes = (Array.isArray(s.modes) ? s.modes : []).map(function (m) { return clean_(String(m).replace(/\|/g, ' '), 40); }).filter(String);
  if (!modes.length || modes.length > 6) return bad_('Add between 1 and 6 session types.');
  var notify = clean_(s.notifyEmail, 100);
  if (notify && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(notify)) return bad_('The notification email does not look right.');
  var tz = clean_(s.timezone, 60) || 'Asia/Kolkata';
  try { Utilities.formatDate(new Date(0), tz, 'yyyy'); } catch (e) { return bad_('Unknown time zone "' + tz + '". Example: Asia/Kolkata'); }

  v.title = clean_(s.title, 80) || 'Typing Skill Consultancy';
  v.bookingOpen = s.bookingOpen === false || /^(no|false)$/i.test(String(s.bookingOpen)) ? 'no' : 'yes';
  v.modes = modes.join('|');
  v.venue = clean_(s.venue, 200);
  v.fee = clean_(s.fee, 100);
  v.intro = cleanMulti_(s.intro, 600);
  v.notifyEmail = notify;
  v.timezone = tz;

  var rows = SETTING_KEYS.map(function (k) { return [k[0], cell_(v[k[0]]), k[2]]; });
  return withLock_(function () {
    put_(sheet_(TAB.settings), rows, 3);
    return { ok: true };
  });
}

function admUpdateBooking_(b) {
  return withLock_(function () {
    var ref = normRef_(b.ref), rows = rows_(TAB.bookings), idx = -1, i;
    for (i = 0; i < rows.length; i++) if (normRef_(rows[i][0]) === ref) { idx = i; break; }
    if (idx < 0) return { ok: false, code: 'NOT_FOUND', error: 'Booking not found.' };
    var before = rowToBooking_(rows[idx], idx);
    if (!before) return { ok: false, code: 'NOT_FOUND', error: 'Booking not found.' };
    var r = rows[idx].slice(), status = before.status, ctx = loadCtx_();

    if (b.status !== undefined) {
      status = String(b.status).toUpperCase();
      if (!STATUS_[status]) return bad_('Unknown status.');
      if (BLOCKING_[status] && !BLOCKING_[before.status]) {        // bringing a cancelled booking back
        var clash = ctx.bookings.filter(function (x) {
          return x.ref !== before.ref && BLOCKING_[x.status] && x.date === before.date && x.from < before.to && x.to > before.from;
        }).length;
        if (clash >= ctx.settings.capacity) return { ok: false, code: 'SLOT_TAKEN', error: 'That time has been booked by someone else, so this appointment cannot be restored.' };
      }
      r[13] = status;
    }
    if (b.adminNote !== undefined) r[14] = cell_(cleanMulti_(b.adminNote, 500));
    putRow_(TAB.bookings, before.row, r);

    var after = rowToBooking_(r, idx);
    if (status === 'CANCELLED' && before.status !== 'CANCELLED') mailAdminCancelled_(after, ctx.settings);
    return { ok: true, booking: bookingOut_(after) };
  });
}

function admDeleteBooking_(b) {
  return withLock_(function () {
    var ref = normRef_(b.ref), rows = rows_(TAB.bookings);
    for (var i = 0; i < rows.length; i++) {
      if (normRef_(rows[i][0]) === ref) { sheet_(TAB.bookings).deleteRow(i + 2); return { ok: true }; }
    }
    return { ok: false, code: 'NOT_FOUND', error: 'Booking not found.' };
  });
}

/* ============================================================
 *  Sheet menu
 * ============================================================ */
function onOpen() {
  SpreadsheetApp.getUi().createMenu('Consultancy')
    .addItem('Set admin password...', 'setAdminPasswordDialog')
    .addItem('Create / repair the sheet tabs', 'setupSheets')
    .addToUi();
}

function setupSheets() {
  [TAB.settings, TAB.weekly, TAB.dates, TAB.bookings].forEach(sheet_);
  SpreadsheetApp.getUi().alert('The Settings, Availability, SpecificDates and Bookings tabs are ready.');
}

function setAdminPasswordDialog() {
  var ui = SpreadsheetApp.getUi();
  var r = ui.prompt('Admin password', 'Password for consultancy-admin.html (at least 6 characters):', ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK) return;
  var pw = r.getResponseText().trim();
  if (pw.length < 6) { ui.alert('Too short - use at least 6 characters.'); return; }
  PropertiesService.getScriptProperties().setProperty('ADMIN_PASSWORD', pw);
  CacheService.getScriptCache().remove('admfail');
  ui.alert('Admin password saved.');
}
