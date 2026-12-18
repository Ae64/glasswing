// Screen renderers. Each returns HTML for the current state; interactions are delegated in main.js via data-act.
import * as L from './logic.js';
import { esc, icon } from './ui.js';
import { recentDone } from './model.js';

const LOCK = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>';
const BY = () => (window.GLASSWING || {}).ADMIN_LABEL || 'Absar';
export const lockChip = () => `<span class="lock-chip" title="Set by ${esc(BY())}">${LOCK}by ${esc(BY())}</span>`;

// Pixel-art heart (7×6 grid). Lit hearts glow; spent ones are a faint ghost.
const HEART = ['.XX.XX.', 'XXXXXXX', 'XXXXXXX', '.XXXXX.', '..XXX..', '...X...'];
export function pixelHeart(lit) {
  const px = [];
  HEART.forEach((row, y) => [...row].forEach((c, x) => {
    if (c !== 'X') return;
    const shine = lit && ((x === 1 && y === 1) || (x === 2 && y === 1) || (x === 1 && y === 2));
    px.push(`<rect x="${x}" y="${y}" width="1.02" height="1.02" class="${shine ? 'px-shine' : y >= 3 && lit ? 'px-deep' : 'px'}"/>`);
  }));
  return `<svg class="pheart ${lit ? 'lit' : 'dim'}" viewBox="0 0 7 6" shape-rendering="crispEdges" aria-hidden="true">${px.join('')}</svg>`;
}

export function livesTokens(lv, { big = false } = {}) {
  return `<button class="lives ${big ? 'big' : ''}" data-act="lives" aria-label="${lv.lives} of 3 lives this month. Tap for how lives work.">
    ${[0, 1, 2].map(i => `<span class="token ${i < lv.lives ? 'lit' : 'dim'}" style="--i:${i}">${pixelHeart(i < lv.lives)}</span>`).join('')}
  </button>`;
}

const camera = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8h3l2-3h6l2 3h3v11H4Z"/><circle cx="12" cy="13" r="3.5"/></svg>';

export const viewBtn = (path, title) => `<button class="proof-badge sent" data-act="view-proof" data-path="${esc(path)}" data-title="${esc(title)}" aria-label="See your photo">${camera}</button>`;

const checkRow = ({ act, id, title, sub, done, proof, proofUrl, locked }) => `
  <div class="check-row ${done ? 'done' : ''}" data-id="${id}">
    <button class="check" data-act="${act}" data-id="${id}" aria-pressed="${done}" aria-label="${done ? 'Undo' : 'Done'}: ${esc(title)}${proof ? ' (photo needed)' : ''}">
      <span class="tick"><svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></span>
      <span class="label"><span class="t">${esc(title)}</span><span class="s">${sub ? esc(sub) : ''}${locked ? ' ' + lockChip() : ''}</span></span>
      ${!proofUrl && proof ? `<span class="proof-badge" title="Photo needed">${camera}</span>` : ''}
    </button>
    ${proofUrl ? viewBtn(proofUrl, title) : ''}
  </div>`;

export function progress(state, now = new Date()) {
  const tk = L.key(now);
  const tasks = state.tasks.filter(t => (t.done && t.doneAt && L.key(t.doneAt) === tk) || (!t.done && L.taskBucket(t, now) === 'today'));
  const rts = state.routines.filter(r => L.routineDueOn(r, now));
  const total = tasks.length + rts.length;
  const done = tasks.filter(t => t.done).length + rts.filter(r => r.log?.[tk]).length;
  return { total, done };
}

/** Things due in the next 5 days (to-dos and routine occurrences), soonest first. */
export function upcoming(state, n = 3, now = new Date()) {
  const horizon = now.getTime() + 5 * 864e5;
  const tasks = state.tasks.filter(t => !t.done && t.due && new Date(t.due) > now && new Date(t.due) <= horizon)
    .map(t => ({ title: t.title, at: new Date(t.due) }));
  const rts = state.routines.map(r => ({ title: r.title, at: L.nextDeadline(r, now) })).filter(x => x.at && x.at.getTime() <= horizon);
  return [...tasks, ...rts].sort((a, b) => a.at - b.at).slice(0, n);
}

/** Highlights card: upcoming first; if nothing is coming up, the latest things done. */
export function highlights(state) {
  const up = upcoming(state);
  if (up.length) return { label: 'Coming up', html: up.map(x => `<li><span class="hl-dot soon"></span><span class="hl-t">${esc(x.title)}</span><small>${L.key(x.at) === L.todayKey() ? 'Today ' + L.fmtTime(x.at.toISOString()) : L.fmtDay(x.at, { weekday: 'short' }) + ' ' + L.fmtTime(x.at.toISOString())} · in ${L.fmtCountdown(x.at - Date.now())}</small></li>`).join('') };
  const hl = highlights(state);
  return { label: 'Recently done', html: recent.length ? recent.map(x => `<li><span class="hl-dot"></span><span class="hl-t">${esc(x.title)}</span><small>${L.fmtTime(x.at)}${L.key(x.at) !== L.todayKey() ? ' · ' + L.fmtDay(x.at, { weekday: 'short' }) : ''}</small></li>`).join('') : '<li class="hl-empty">Nothing yet</li>' };
}

// ---------------- TODAY (home) ----------------
export function today(state, ui) {
  const now = new Date(), tk = L.todayKey();
  const open = L.openNight(state);
  const last = [...state.sleeps].reverse().find(s => s.wakeAt);
  const mins = L.nightMinutes(last);
  const wokeToday = last && L.key(last.wakeAt) === tk;

  const allOpen = state.tasks.filter(t => !t.done || (t.doneAt && L.key(t.doneAt) === tk));
  const todays = allOpen.filter(t => L.taskBucket(t, now) === 'today' || (t.done && L.key(t.doneAt) === tk));
  const later = allOpen.filter(t => !t.done && L.taskBucket(t, now) !== 'today');
  const routines = state.routines.filter(r => L.routineDueOn(r, now));
  const pr = progress(state, now);

  const hl = highlights(state);

  const [w1, w2] = L.greeting(now).split(' ');
  const note = open && !wokeToday
    ? `<p class="fc-title">Resting since</p><p class="fc-date">${L.fmtDay(open.sleepAt, { day: 'numeric', month: 'short', year: 'numeric' })}</p>
       <p class="fc-body">You went to sleep at <b>${L.fmtTime(open.sleepAt)}</b>.</p>
       <button class="pill-btn solid sm" data-act="manual-wake">I’m up</button>`
    : last
      ? `<p class="fc-title">Last night</p><p class="fc-date">${L.fmtDay(last.wakeAt, { day: 'numeric', month: 'short', year: 'numeric' })}</p>
         <p class="fc-body">${mins != null ? `You rested <b>${L.fmtDur(mins)}</b>, from ${L.fmtTime(last.sleepAt)} to ${L.fmtTime(last.wakeAt)}.` : `You woke at ${L.fmtTime(last.wakeAt)}.`}</p>
         ${wokeToday && !last.checkedInAt ? `<button class="pill-btn solid sm" data-act="checkin" data-id="${last.id}">How did you sleep?</button>` : last.quality ? `<p class="fc-rating">${'●'.repeat(last.quality)}${'○'.repeat(5 - last.quality)}</p>` : ''}`
      : `<p class="fc-title">Last night</p><p class="fc-body">No nights yet.</p>`;

  return `
  <section class="view home" data-view="today">
    <div class="stage ${ui.entering ? 'entering' : ''}">
      <div class="home-hero">
        <p class="hello-name">${esc(state.settings.name || '')}</p>
        <h1 class="home-title"><span>${w1}</span><span>${w2 ? w2[0].toUpperCase() + w2.slice(1) : ''}</span></h1>
      </div>
      <article class="float-card fc-a" id="sleepCard" ${open && !wokeToday ? '' : `data-act="open-night" data-id="${last?.id || ''}"`}>${note}</article>
      <article class="float-card fc-b" data-act="scroll-list">
        <div class="fc-b-top"><p>Highlights</p><small data-hl-label>${hl.label}</small></div>
        <ul class="hl-list" data-highlights>${hl.html}</ul>
        <div class="fc-b-chips"><span class="glass-chip" data-progress>${pr.done}/${pr.total} today</span></div>
      </article>
    </div>

    <div class="lists" id="todayLists">
      <article class="card list-card glass tint-sage" id="taskCard">
        <header><h3>To-do</h3><button class="icon-btn sm" data-act="add" data-kind="task" aria-label="Add to-do">${icon('plus', 18)}</button></header>
        <div class="rows">
          ${todays.length ? todays.map(t => checkRow({ act: 'task', id: t.id, title: t.title, sub: L.dueText(t, now), done: t.done, proof: t.proof, proofUrl: t.proofPath, locked: t.locked })).join('')
            : `<p class="empty">Nothing due today.</p>`}
        </div>
        ${later.length ? `<details class="later" ${ui.laterOpen ? 'open' : ''}><summary>Coming up · ${later.length}</summary>
          <div class="rows">${later.map(t => checkRow({ act: 'task', id: t.id, title: t.title, sub: L.dueText(t, now), done: false, proof: t.proof, locked: t.locked })).join('')}</div></details>` : ''}
      </article>
      <article class="card list-card glass tint-lilac" id="routineCard">
        <header><h3>Routines</h3><button class="icon-btn sm" data-act="tab" data-tab="routines" aria-label="Manage routines">${icon('chev', 18)}</button></header>
        <div class="rows">
          ${routines.length ? routines.map(r => checkRow({ act: 'routine', id: r.id, title: r.title, sub: `By ${L.fmtClock(r.dueTime)}`, done: !!r.log?.[tk], proof: r.proof, proofUrl: r.proofs?.[tk], locked: r.locked })).join('')
            : `<p class="empty">No routines today.</p>`}
        </div>
      </article>
    </div>
  </section>`;
}

// ---------------- HISTORY ----------------
const AXIS_START = 18, AXIS_HOURS = 18; // 6pm -> noon
function axisPct(iso, baseDay) {
  const t = new Date(iso);
  const base = new Date(baseDay); base.setHours(AXIS_START, 0, 0, 0);
  return Math.max(0, Math.min(100, ((t - base) / 3600e3 / AXIS_HOURS) * 100));
}

export function history(state) {
  const lv = L.computeLives(state);
  const done = state.sleeps.filter(s => s.sleepAt && s.wakeAt);
  const recent = done.slice(-7);
  const avg = recent.length ? Math.round(recent.reduce((a, s) => a + L.nightMinutes(s), 0) / recent.length) : null;
  const median = (arr) => { if (!arr.length) return null; const s = [...arr].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
  const minsOf = (iso, shift) => { const d = new Date(iso); let m = d.getHours() * 60 + d.getMinutes(); if (shift && m < 720) m += 1440; return m; };
  const bed = median(recent.map(s => minsOf(s.sleepAt, true)));
  const up = median(recent.map(s => minsOf(s.wakeAt)));
  const broken = recent.map(L.brokenSleep).filter(Boolean);
  const avgBroken = broken.length ? Math.round(broken.reduce((a, b) => a + b.brokenMin, 0) / recent.length) : 0;
  const hm = (m) => m == null ? '—' : new Date(2000, 0, 1, Math.floor(m / 60) % 24, m % 60).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

  // Month strip: every day of this month as a glass dot.
  const now = new Date(), first = new Date(now.getFullYear(), now.getMonth(), 1);
  const daysIn = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const kinds = Object.fromEntries(lv.days.map(d => [d.dk, d.kind]));
  const tk = L.todayKey();
  const strip = Array.from({ length: daysIn }, (_, i) => {
    const d = new Date(first); d.setDate(i + 1); const dk = L.key(d);
    const kind = dk === tk ? (lv.today.counts ? 'kept today' : 'today') : dk > tk ? 'future' : (kinds[dk] || 'before');
    return `<button class="day-dot ${kind}" data-act="open-day" data-day="${dk}" ${dk > tk ? 'disabled' : ''} aria-label="${L.fmtDay(d)}">
      <span class="dow">${'SMTWTFS'[d.getDay()]}</span><span class="n">${i + 1}</span></button>`;
  }).join('');

  // Night rows, newest first.
  const nights = [...state.sleeps].reverse().slice(0, 45);
  const rows = nights.map(s => {
    const wakeDay = s.wakeAt ? new Date(s.wakeAt) : L.addDays(s.sleepAt, 1);
    const base = L.addDays(wakeDay, -1);
    const a = s.sleepAt ? axisPct(s.sleepAt, base) : null;
    const b = s.wakeAt ? axisPct(s.wakeAt, base) : null;
    const m = L.nightMinutes(s);
    let bar;
    const br = L.brokenSleep(s);
    if (a != null && b != null) {
      bar = `<span class="span" style="left:${a}%;width:${Math.max(2, b - a)}%"></span>`;
      if (br) { const f = Math.max(a, axisPct(br.firstAlarm, base)); bar += `<span class="span broken" style="left:${f}%;width:${Math.max(1, b - f)}%"></span>`; }
    }
    else if (a != null) bar = `<span class="span open" style="left:${a}%;width:${Math.min(100 - a, s.wakeAt ? 0 : 30)}%"></span>`;
    else bar = `<span class="span open rev" style="left:${Math.max(0, b - 30)}%;width:${Math.min(30, b)}%"></span>`;
    return `<button class="night-row" data-act="open-night" data-id="${s.id}">
      <span class="nd"><b>${L.fmtDay(wakeDay, { weekday: 'short' })}</b><small>${L.fmtDay(wakeDay, { month: 'short', day: 'numeric' })}</small></span>
      <span class="track">${bar}<i class="tick-mid"></i></span>
      <span class="dur">${m != null ? L.fmtDur(m) : (s.wakeAt ? 'wake only' : 'resting')}${br ? `<small class="broken-t">${L.fmtDur(br.brokenMin)} broken</small>` : ''}</span>
    </button>`;
  }).join('');

  return `
  <section class="view history" data-view="history">
    <div class="hero compact"><h1 class="glow-title sm">Your nights</h1><p class="date-line">Just a record. No grades.</p></div>
    <div class="stat-row">
      <div class="stat glass"><span class="k">Avg rest</span><span class="v">${L.fmtDur(avg)}</span></div>
      <div class="stat glass"><span class="k">Usual bed</span><span class="v">${hm(bed)}</span></div>
      <div class="stat glass"><span class="k">Usual wake</span><span class="v">${hm(up)}</span></div>
    </div>
    ${broken.length ? `<div class="stat glass alarm-stat"><span class="k">Broken by alarms · last 7 nights</span>
      <span class="v">${L.fmtDur(avgBroken)} <small>a night</small></span>
      <span class="soft tiny">${broken.reduce((a, b) => a + b.rings, 0)} alarms and snoozes. One alarm set for when you actually get up would turn that into unbroken sleep.</span></div>` : ''}
    <article class="card glass month-card">
      <header><h3>${now.toLocaleDateString([], { month: 'long' })}</h3>${livesTokens(lv)}</header>
      <div class="strip">${strip}</div>
      <p class="legend"><span><i class="lg kept"></i>counted</span><span><i class="lg rest"></i>rest</span><span><i class="lg lost"></i>quiet day</span></p>
    </article>
    <p class="legend nights-legend"><span><i class="lg sleep"></i>sleep</span><span><i class="lg broken"></i>broken by alarms</span></p>
    <div class="axis-labels"><span>6p</span><span>midnight</span><span>6a</span><span>noon</span></div>
    <div class="nights glass">${rows || '<p class="empty">No nights yet.</p>'}</div>
    <button class="pill-btn ghost wide" data-act="new-night">${icon('plus', 16)} Add a night by hand</button>
  </section>`;
}

// ---------------- ROUTINES ----------------
export function routines(state) {
  const groups = { daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly' };
  const card = (r) => {
    const snoozed = r.snoozeUntil && r.snoozeUntil >= L.todayKey();
    const dl = L.nextDeadline(r);
    const due = r.paused ? 'Paused' : dl ? `Due in <span data-deadline="${dl.toISOString()}">${L.fmtCountdown(dl - Date.now())}</span>` : 'Nothing coming up';
    return `<article class="card glass routine ${r.paused ? 'paused' : ''} ${r.locked ? 'locked' : ''}" data-id="${r.id}">
      <div class="r-main" ${r.locked ? '' : `data-act="edit-routine" data-id="${r.id}"`}>
        <p class="t">${esc(r.title)} ${r.locked ? lockChip() : ''}</p>
        <p class="s">${L.describeRoutine(r)} · by ${L.fmtClock(r.dueTime)}${r.proof ? ' · photo' : ''}${r.paused ? '' : snoozed ? ` · snoozed until ${L.fmtDay(L.fromKey(r.snoozeUntil), { month: 'short', day: 'numeric' })}` : ''}</p>
        <p class="countdown ${dl && dl - Date.now() < 3 * 3600e3 ? 'soon' : ''}">${due}</p>
      </div>
      ${r.locked ? '' : `<div class="r-actions">
        <button class="icon-btn sm" data-sound="none" data-act="pause" data-id="${r.id}" aria-label="${r.paused ? 'Resume' : 'Pause'}">${icon(r.paused ? 'play' : 'pause', 16)}</button>
        <button class="icon-btn sm" data-act="snooze" data-id="${r.id}" aria-label="Snooze">${icon('snooze', 16)}</button>
      </div>`}
    </article>`;
  };
  return `
  <section class="view routines" data-view="routines">
    <div class="hero compact"><h1 class="glow-title sm">Routines</h1><p class="date-line">Pausing keeps all your history.</p></div>
    ${Object.entries(groups).map(([k, label]) => {
      const list = state.routines.filter(r => r.freq === k);
      return list.length ? `<h4 class="group-label">${label}</h4><div class="stack">${list.map(card).join('')}</div>` : '';
    }).join('') || '<p class="empty">No routines yet.</p>'}
    <button class="pill-btn ghost wide" data-act="add" data-kind="routine">${icon('plus', 16)} New routine</button>
  </section>`;
}
