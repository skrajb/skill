/* ============================================================
   Typing Skill Consultancy - booking page (consultancy.html)
   Talks to GoogleAppsScript_Consultancy_Backend.gs through the
   Web App URL set in consultancy-config.js.

   - GET  ?action=availability       -> settings + every open slot
   - POST {action:'book'|'lookup'|'cancel'}
   The server checks every booking again, so a slot someone else
   took a moment ago is refused and the page just refreshes times.
   ============================================================ */
(function () {
  "use strict";

  var EP = String(window.CONSULTANCY_ENDPOINT || "").trim();
  var MAIL = window.CONSULTANCY_EMAIL || "smartecheducation@gmail.com";
  var MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  var DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  var DOW = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

  var ICON = {
    cal: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18"/></svg>',
    clock: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
    tag: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20.6 13.4l-7.2 7.2a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8z"/><circle cx="7.5" cy="7.5" r="1"/></svg>',
    kbd: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="6" width="20" height="12" rx="2"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10"/></svg>',
    check: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>'
  };

  var S = { cfg: null, slots: {}, y: 0, m: 0, date: "", slot: null, busy: false, netFail: "" };

  /* ---------- tiny helpers ---------- */
  function $(id) { return document.getElementById(id); }
  function el(tag, props, kids) {
    var n = document.createElement(tag);
    if (props) {
      Object.keys(props).forEach(function (k) {
        var v = props[k];
        if (v === false || v == null) return;
        if (k === "text") n.textContent = v;
        else if (k === "class") n.className = v;
        else if (k === "icon") n.innerHTML = ICON[v];                       // static markup only
        else if (k.slice(0, 2) === "on") n.addEventListener(k.slice(2), v);
        else n.setAttribute(k, v === true ? "" : v);
      });
    }
    (kids || []).forEach(function (c) { if (c) n.appendChild(typeof c === "string" ? document.createTextNode(c) : c); });
    return n;
  }
  function clear(n) { while (n.firstChild) n.removeChild(n.firstChild); }
  function show(n, on) { n.hidden = !on; }

  function pad(n) { return (n < 10 ? "0" : "") + n; }
  function dkey(y, m, d) { return y + "-" + pad(m) + "-" + pad(d); }
  function parseKey(k) { var p = String(k).split("-"); return { y: +p[0], m: +p[1], d: +p[2] }; }
  function weekday(y, m, d) { return new Date(y, m - 1, d).getDay(); }
  function dayLong(k) { var p = parseKey(k); return DAYS[weekday(p.y, p.m, p.d)] + ", " + p.d + " " + MONTHS[p.m - 1]; }
  function dayFull(k) { return dayLong(k) + " " + parseKey(k).y; }
  function t12(hhmm) {
    var h = +hhmm.slice(0, 2), mm = hhmm.slice(3, 5), ap = h >= 12 ? "PM" : "AM";
    h = h % 12 || 12;
    return { t: h + ":" + mm, ap: ap, text: h + ":" + mm + " " + ap };
  }
  function normPhone(v) {
    var d = String(v || "").replace(/\D+/g, "");
    if (d.length === 12 && d.indexOf("91") === 0) d = d.slice(2);
    if (d.length === 11 && d.charAt(0) === "0") d = d.slice(1);
    return d;
  }
  function smoothOpts() {
    var calm = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    return { behavior: calm ? "auto" : "smooth", block: "start" };
  }
  function isNarrow() { return window.matchMedia && window.matchMedia("(max-width: 899px)").matches; }

  /* ---------- server ---------- */
  function post(body) {
    var ctl = ("AbortController" in window) ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, 30000) : 0;
    return fetch(EP, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(body),
      signal: ctl ? ctl.signal : undefined
    })
      .then(function (r) { return r.json(); })
      .then(function (j) { clearTimeout(timer); return j; })
      .catch(function () {
        clearTimeout(timer);
        return { ok: false, code: "NETWORK", error: "We couldn't reach the booking server. Check your internet connection and try again." };
      });
  }

  /* ---------- views of the left panel ---------- */
  function view(name) {
    show($("csLoading"), name === "loading");
    show($("csError"), name === "error");
    show($("csEmpty"), name === "empty");
    show($("csPicker"), name === "picker");
  }
  function showEmpty(head, lead) {
    $("csEmptyH").textContent = head;
    var p = $("csEmptyP");
    clear(p);
    p.appendChild(document.createTextNode(lead || "New times are added regularly. To ask for a particular time, email "));
    p.appendChild(el("a", { href: "mailto:" + MAIL, text: MAIL }));
    p.appendChild(document.createTextNode("."));
    view("empty");
  }

  function load(keep) {
    view("loading");
    return fetch(EP + (EP.indexOf("?") < 0 ? "?" : "&") + "action=availability&t=" + Date.now())
      .then(function (r) { return r.json(); })
      .then(function (j) { if (!j || !j.ok) throw new Error("bad response"); apply(j, keep); })
      .catch(function () { view("error"); });
  }

  function apply(j, keep) {
    S.cfg = j.config || {};
    S.slots = j.slots || {};
    paintConfig();
    var dates = Object.keys(S.slots).sort();
    if (!S.cfg.bookingOpen) return showEmpty("Booking is paused for now.");
    if (!dates.length) return showEmpty("No appointments are open right now.");

    if (!keep || !S.slots[S.date]) { S.date = dates[0]; S.slot = null; }
    else if (S.slot && !(S.slots[S.date] || []).some(function (s) { return s[0] === S.slot[0]; })) S.slot = null;
    var p = parseKey(S.date);
    S.y = p.y; S.m = p.m;
    view("picker");
    renderCalendar();
    renderTimes();
    renderSummary();
  }

  function paintConfig() {
    var c = S.cfg;
    if (c.title) {
      var h1 = $("csTitle"), caret = h1.querySelector(".cs-caret");
      h1.firstChild.nodeValue = c.title;
      if (!caret) h1.appendChild(el("span", { class: "cs-caret", "aria-hidden": "true" }));
      document.title = c.title + " | Smartech Typing Tutor";
    }
    var intro = $("csIntro");
    intro.textContent = c.intro || "";
    show(intro, !!c.intro);

    var facts = $("csFacts");
    clear(facts);
    // "icon" fills the li with the svg first, then the text span is appended after it
    facts.appendChild(el("li", { icon: "clock" }, [el("span", { text: c.slotMinutes + "-minute session" })]));
    facts.appendChild(el("li", { icon: "kbd" }, [el("span", { text: "English, Punjabi and Hindi" })]));
    if (c.fee) facts.appendChild(el("li", { icon: "tag" }, [el("span", { text: c.fee })]));

    var modes = $("csModes"), chosen = (document.querySelector('input[name="mode"]:checked') || {}).value;
    clear(modes);
    (c.modes || []).forEach(function (m, i) {
      var inp = el("input", { type: "radio", name: "mode", value: m });
      inp.checked = chosen ? chosen === m : i === 0;
      modes.appendChild(el("label", { class: "cs-pill" }, [inp, el("span", { text: m })]));
    });
    $("csTz").textContent = "Times are in " + (c.tzLabel || c.timezone) + (c.timezone ? " (" + c.timezone + ")" : "") + ".";
  }

  /* ---------- calendar ---------- */
  function monthBounds() {
    var dates = Object.keys(S.slots).sort();
    var t = parseKey(S.cfg.today), last = parseKey(dates[dates.length - 1]);
    return { min: t.y * 12 + t.m, max: Math.max(last.y * 12 + last.m, t.y * 12 + t.m) };
  }

  function renderCalendar() {
    var b = monthBounds(), cur = S.y * 12 + S.m;
    $("csMonth").textContent = MONTHS[S.m - 1] + " " + S.y;
    $("csPrev").disabled = cur <= b.min;
    $("csNext").disabled = cur >= b.max;

    var grid = $("csGrid");
    clear(grid);
    DOW.forEach(function (d) { grid.appendChild(el("div", { class: "cs-dow", text: d, "aria-hidden": "true" })); });
    var offset = (new Date(S.y, S.m - 1, 1).getDay() + 6) % 7;
    var count = new Date(S.y, S.m, 0).getDate();
    for (var i = 0; i < offset; i++) grid.appendChild(el("div"));
    for (var d = 1; d <= count; d++) {
      var k = dkey(S.y, S.m, d), free = S.slots[k], today = k === S.cfg.today;
      if (free) {
        grid.appendChild(el("button", {
          type: "button", class: "cs-day" + (today ? " is-today" : ""), "data-date": k, text: String(d),
          "aria-pressed": k === S.date ? "true" : "false",
          "aria-label": dayFull(k) + ", " + free.length + (free.length === 1 ? " time" : " times") + " available"
        }));
      } else {
        grid.appendChild(el("div", { class: "cs-day" + (today ? " is-today" : ""), text: String(d), "aria-hidden": "true" }));
      }
    }
  }

  function renderTimes() {
    var wrap = $("csTimes"), head = $("csTimesH"), list = S.slots[S.date] || [];
    clear(wrap);
    head.textContent = list.length ? "Times on " + dayLong(S.date) : "";
    $("csTz").hidden = !list.length;
    var groups = [["Morning", []], ["Afternoon", []], ["Evening", []]];
    list.forEach(function (s) {
      var h = +s[0].slice(0, 2);
      groups[h < 12 ? 0 : h < 17 ? 1 : 2][1].push(s);
    });
    groups.forEach(function (g) {
      if (!g[1].length) return;
      var keys = el("div", { class: "cs-keys", role: "group", "aria-label": g[0] + " times" });
      g[1].forEach(function (s) {
        var t = t12(s[0]), on = !!S.slot && S.slot[0] === s[0];
        keys.appendChild(el("button", {
          type: "button", class: "cs-key", "data-from": s[0], "data-to": s[1],
          "aria-pressed": on ? "true" : "false",
          "aria-label": t.text + " to " + t12(s[1]).text
        }, [t.t, el("small", { text: t.ap })]));
      });
      wrap.appendChild(el("div", { class: "cs-part", text: g[0] }));
      wrap.appendChild(keys);
    });
  }

  function renderSummary() {
    var box = $("csSummary");
    clear(box);
    var set = !!(S.date && S.slot);
    box.className = "cs-summary" + (set ? " is-set" : "");
    box.appendChild(el("span", { icon: "cal", style: "display:contents" }));
    if (set) {
      box.appendChild(el("div", { class: "cs-summary-t" }, [
        el("b", { text: dayFull(S.date) }),
        document.createTextNode(t12(S.slot[0]).text + " to " + t12(S.slot[1]).text)
      ]));
      box.appendChild(el("button", {
        type: "button", class: "cs-link", text: "Change",
        onclick: function () { var t = $("csPickH"); t.scrollIntoView(smoothOpts()); }
      }));
    } else {
      box.appendChild(el("div", { class: "cs-summary-t" }, [el("b", { text: "No time chosen yet" }), document.createTextNode("Pick a day and a time on the calendar.")]));
    }
  }

  /* ---------- form ---------- */
  function setErr(id, msg) {
    var e = $(id + "Err");
    if (e) e.textContent = msg || "";
    var f = $(id);
    if (f) { if (msg) f.setAttribute("aria-invalid", "true"); else f.removeAttribute("aria-invalid"); }
  }
  function formNote(msg, info) {
    var n = $("csFormNote");
    n.textContent = msg || "";
    n.className = "cs-formnote" + (info ? " is-info" : "");
    show(n, !!msg);
  }
  function collect() {
    var langs = [].slice.call(document.querySelectorAll('input[name="lang"]:checked')).map(function (i) { return i.value; });
    var mode = (document.querySelector('input[name="mode"]:checked') || {}).value || "";
    return {
      name: $("csName").value.trim(), phone: $("csPhone").value.trim(), email: $("csEmail").value.trim(),
      goal: $("csGoal").value, languages: langs, speed: $("csSpeed").value, mode: mode,
      notes: $("csNotes").value.trim(), hp: $("csHp").value
    };
  }
  function validate(v) {
    var bad = [];
    function no(id, msg) { setErr(id, msg); bad.push(id); }
    ["csName", "csPhone", "csEmail", "csGoal", "csMode"].forEach(function (id) { setErr(id, ""); });
    if (v.name.length < 2) no("csName", "Enter your name.");
    if (!/^\d{10,15}$/.test(normPhone(v.phone))) no("csPhone", "Enter a 10-digit mobile number.");
    if (v.email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v.email)) no("csEmail", "Check the email address.");
    if (!v.goal) no("csGoal", "Choose what you need help with.");
    if (!v.mode) no("csMode", "Choose how you would like to meet.");
    return bad;
  }

  function submit(e) {
    e.preventDefault();
    if (S.busy) return;
    formNote("");
    var v = collect(), bad = validate(v);
    if (!S.date || !S.slot) {
      formNote("Choose a day and a time on the calendar first.");
      if (!bad.length) { $("csPickH").scrollIntoView(smoothOpts()); return; }
    }
    if (bad.length) {
      var f = $(bad[0]);
      if (f && f.focus) f.focus();
      return;
    }

    S.busy = true;
    var btn = $("csSubmit");
    btn.disabled = true;
    btn.textContent = "Booking...";
    var attempt = S.date + " " + S.slot[0];

    post({
      action: "book", date: S.date, start: S.slot[0], name: v.name, phone: v.phone, email: v.email, goal: v.goal,
      languages: v.languages, speed: v.speed, mode: v.mode, notes: v.notes, hp: v.hp
    }).then(function (r) {
      S.busy = false;
      btn.disabled = false;
      btn.textContent = "Book appointment";
      if (r.ok) { S.netFail = ""; return done(r, v); }

      if (r.code === "NETWORK") {
        S.netFail = attempt;
        return formNote("We couldn't confirm your booking. It may have gone through. If you gave an email address, check your inbox for a confirmation before trying again.");
      }
      if (r.code === "SLOT_TAKEN" || r.code === "SLOT_GONE") {
        S.slot = null;
        var prior = S.netFail === attempt;
        S.netFail = "";
        formNote(prior
          ? "That time is now taken, possibly by your earlier attempt. Check your email for a confirmation, or contact us at " + MAIL + "."
          : r.error, false);
        return load(true).then(function () { if (isNarrow()) $("csPickH").scrollIntoView(smoothOpts()); });
      }
      if (r.code === "BAD_INPUT" && r.field) {
        var map = { name: "csName", phone: "csPhone", email: "csEmail", mode: "csMode" };
        if (map[r.field]) { setErr(map[r.field], r.error); var el0 = $(map[r.field]); if (el0 && el0.focus) el0.focus(); return; }
      }
      formNote(r.error || "Something went wrong. Please try again.");
    });
  }

  /* ---------- confirmation ---------- */
  function done(r, v) {
    var b = r.booking, box = $("csDone");
    clear(box);
    var first = (b.name || v.name).split(" ")[0];
    var rows = [["When", dayFull(b.date) + ", " + t12(b.from).text + " to " + t12(b.to).text], ["Session", b.mode]];
    if (b.venue && /in-person/i.test(b.mode)) rows.push(["Where", b.venue]);
    rows.push(["Name", b.name], ["Mobile", v.phone]);

    var dl = el("dl", { class: "cs-dl" });
    rows.forEach(function (x) { dl.appendChild(el("dt", { text: x[0] })); dl.appendChild(el("dd", { text: x[1] })); });

    var copied = el("span", { class: "cs-copied", "aria-live": "polite" });
    var copyBtn = el("button", {
      type: "button", class: "cs-ghost", text: "Copy reference",
      onclick: function () {
        var ok = function () { copied.textContent = "Copied"; setTimeout(function () { copied.textContent = ""; }, 2200); };
        var no = function () { copied.textContent = "Couldn't copy. Please write it down."; };
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(b.ref).then(ok, no); else no();
      }
    });
    copyBtn.style.margin = "0";

    box.appendChild(el("div", { class: "cs-done-in" }, [
      el("div", { class: "cs-tick", icon: "check" }),
      el("h2", { text: "Appointment booked, " + first }),
      el("p", { text: r.emailed ? "We've also sent this to " + v.email + "." : "Keep your reference. You need it with your mobile number to check or cancel the appointment." }),
      dl,
      el("p", { text: "Booking reference", style: "margin:0 0 8px;font-size:13px" }),
      el("div", { class: "cs-ref" }, [el("div", { class: "cs-refkey", text: b.ref }), copyBtn, copied]),
      el("div", { class: "cs-actions" }, [
        el("button", { type: "button", class: "cs-ghost", text: "Book another appointment", onclick: again }),
        el("a", { class: "cs-ghost", href: "index.html", text: "Back to Dashboard" })
      ])
    ]));
    show($("csBook"), false);
    show(box, true);
    $("csFound").innerHTML = "";
    box.scrollIntoView(smoothOpts());
  }

  function again() {
    $("csForm").reset();
    prefillName();
    formNote("");
    ["csName", "csPhone", "csEmail", "csGoal", "csMode"].forEach(function (id) { setErr(id, ""); });
    S.slot = null;
    show($("csDone"), false);
    show($("csBook"), true);
    load(false);
    window.scrollTo(0, 0);
  }

  /* ---------- check or cancel ---------- */
  function foundCard(b, note) {
    var ok = b.status === "CONFIRMED", off = b.status === "CANCELLED";
    var label = { CONFIRMED: "Confirmed", COMPLETED: "Completed", CANCELLED: "Cancelled", NO_SHOW: "Missed" }[b.status] || b.status;
    var dl = el("dl", { class: "cs-dl" });
    var rows = [["When", dayFull(b.date) + ", " + t12(b.from).text + " to " + t12(b.to).text], ["Session", b.mode], ["Name", b.name]];
    if (b.venue && /in-person/i.test(b.mode)) rows.push(["Where", b.venue]);
    rows.forEach(function (x) { dl.appendChild(el("dt", { text: x[0] })); dl.appendChild(el("dd", { text: x[1] })); });

    var card = el("div", { class: "cs-found" }, [
      el("h3", {}, [b.ref, el("span", { class: "cs-status" + (ok ? " is-ok" : off ? " is-off" : ""), text: label })]),
      dl
    ]);
    if (note) card.appendChild(el("p", { text: note }));
    if (b.canCancel) {
      var actions = el("div", { class: "cs-found-actions" });
      var ask = el("button", { type: "button", class: "cs-ghost", text: "Cancel appointment" });
      ask.addEventListener("click", function () {
        clear(actions);
        actions.appendChild(el("span", { text: "Cancel this appointment?", style: "font-weight:600;font-size:14px" }));
        actions.appendChild(el("button", { type: "button", class: "cs-danger", text: "Yes, cancel it", onclick: function () { cancelIt(b, this); } }));
        actions.appendChild(el("button", { type: "button", class: "cs-ghost", text: "Keep it", onclick: function () { clear(actions); actions.appendChild(ask); } }));
      });
      actions.appendChild(ask);
      card.appendChild(actions);
    }
    return card;
  }

  function cancelIt(b, btn) {
    btn.disabled = true;
    btn.textContent = "Cancelling...";
    post({ action: "cancel", ref: b.ref, phone: $("csFindPhone").value }).then(function (r) {
      var out = $("csFound");
      clear(out);
      if (r.ok) {
        out.appendChild(foundCard(r.booking, "Your appointment is cancelled and the time is open for others. You can book another time above."));
        load(true);
      } else {
        out.appendChild(el("div", { class: "cs-formnote", role: "alert", text: r.error || "Couldn't cancel the appointment. Please try again." }));
      }
    });
  }

  function find(e) {
    e.preventDefault();
    var ref = $("csRef").value.trim(), phone = $("csFindPhone").value.trim(), out = $("csFound");
    clear(out);
    if (!ref || !phone) {
      out.appendChild(el("div", { class: "cs-formnote", role: "alert", text: "Enter both the reference and the mobile number." }));
      return;
    }
    var btn = $("csFindBtn");
    btn.disabled = true;
    btn.textContent = "Searching...";
    post({ action: "lookup", ref: ref, phone: phone }).then(function (r) {
      btn.disabled = false;
      btn.textContent = "Find my appointment";
      clear(out);
      if (r.ok) out.appendChild(foundCard(r.booking));
      else out.appendChild(el("div", { class: "cs-formnote", role: "alert", text: r.error || "Couldn't look up the appointment. Please try again." }));
    });
  }

  /* ---------- start ---------- */
  function prefillName() {
    try {
      if (window.SmartechProfile && !$("csName").value) $("csName").value = window.SmartechProfile.getName() || "";
    } catch (e) { /* no stored name */ }
  }

  function init() {
    prefillName();

    if (!/^https?:\/\//i.test(EP)) {
      console.warn("Consultancy: set CONSULTANCY_ENDPOINT in consultancy-config.js (see SETUP_Consultancy_Booking.md).");
      showEmpty("Online booking isn't available yet.", "To book a session, email ");
      $("csSubmit").disabled = true;
      $("csFindBtn").disabled = true;
      renderSummary();
      return;
    }

    $("csRetry").addEventListener("click", function () { load(true); });
    $("csPrev").addEventListener("click", function () { S.m--; if (S.m < 1) { S.m = 12; S.y--; } renderCalendar(); });
    $("csNext").addEventListener("click", function () { S.m++; if (S.m > 12) { S.m = 1; S.y++; } renderCalendar(); });

    $("csGrid").addEventListener("click", function (e) {
      var b = e.target.closest("[data-date]");
      if (!b) return;
      S.date = b.getAttribute("data-date");
      S.slot = null;
      renderCalendar(); renderTimes(); renderSummary();
    });
    $("csTimes").addEventListener("click", function (e) {
      var b = e.target.closest("[data-from]");
      if (!b) return;
      S.slot = [b.getAttribute("data-from"), b.getAttribute("data-to")];
      formNote("");
      renderTimes(); renderSummary();
      var k = $("csTimes").querySelector('[aria-pressed="true"]');
      if (k) k.focus({ preventScroll: true });
      if (isNarrow()) $("csSide").scrollIntoView(smoothOpts());
    });

    $("csForm").addEventListener("submit", submit);
    $("csFind").addEventListener("submit", find);
    renderSummary();
    load(false);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
