// Pure domain logic: dates, routines due-ness, sleep math and the 3-lives system.
// No DOM here, so it can be tested or moved server-side unchanged.

export const key = (d) => {
  const x = new Date(d);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
};
export const fromKey = (k) => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); };
export const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
export const todayKey = () => key(new Date());

export const fmtTime = (iso) => iso ? new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '—';
export const fmtDur = (mins) => mins == null ? '—' : `${Math.floor(mins / 60)}h ${String(mins % 60).padStart(2, '0')}m`;
export const fmtDay = (d, opts = { weekday: 'short', month: 'short', day: 'numeric' }) => new Date(d).toLocaleDateString([], opts);

export function nightMinutes(s) {
  if (!s?.sleepAt || !s?.wakeAt) return null;
  return Math.round((new Date(s.wakeAt) - new Date(s.sleepAt)) / 60000);
}

/** The night that ended (or will end) on the given day. A night belongs to the day you woke into. */
export function nightFor(state, dayKey) {
  return state.sleeps.find(s => s.wakeAt && key(s.wakeAt) === dayKey)
    || state.sleeps.find(s => !s.wakeAt && s.sleepAt && key(addDays(s.sleepAt, new Date(s.sleepAt).getHours() < 12 ? 0 : 1)) === dayKey);
}

export function lastNight(state) {
  return [...state.sleeps].reverse().find(s => s.sleepAt || s.wakeAt);
}

export function openNight(state) {
  return [...state.sleeps].reverse().find(s => s.sleepAt && !s.wakeAt && Date.now() - new Date(s.sleepAt) < 20 * 3600e3);
}

// ---------- Routines ----------
export function routineDueOn(r, d) {
  const date = new Date(d);
  if (r.paused) return false;
  if (r.startDate && key(date) < r.startDate) return false;
  if (r.snoozeUntil && key(date) <= r.snoozeUntil) return false;
  if (r.freq === 'daily') return true;
  if (r.freq === 'weekly') return (r.days?.length ? r.days : [1]).includes(date.getDay());
  if (r.freq === 'monthly') {
    const last = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
    return date.getDate() === Math.min(r.dom || 1, last); // "31st" lands on the last day in short months
  }
  return false;
}

const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export function describeRoutine(r) {
  if (r.freq === 'daily') return 'Every day';
  if (r.freq === 'weekly') {
    const d = (r.days?.length ? r.days : [1]).slice().sort();
    if (d.length === 7) return 'Every day';
    return 'Weekly · ' + d.map(i => DOW[i]).join(', ');
  }
  const n = r.dom || 1;
  const sfx = n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th';
  return `Monthly · the ${n}${sfx}`;
}
export { DOW };

/** Next moment this routine must be done by (skipping occurrences already done or already past). */
export function nextDeadline(r, now = new Date()) {
  if (r.paused) return null;
  const [hh, mm] = (r.dueTime || '23:59').split(':').map(Number);
  for (let i = 0; i < 400; i++) {
    const d = addDays(now, i);
    if (!routineDueOn(r, d) || r.log?.[key(d)]) continue;
    const dl = new Date(d); dl.setHours(hh, mm, 0, 0);
    if (dl > now) return dl;
  }
  return null;
}

/** "2d 4h 10m" style, dropping leading zero units. */
export function fmtCountdown(ms) {
  if (ms == null) return '';
  let m = Math.max(0, Math.round(ms / 60000));
  const d = Math.floor(m / 1440); m -= d * 1440;
  const h = Math.floor(m / 60); m -= h * 60;
  return [d && `${d}d`, (d || h) && `${h}h`, `${m}m`].filter(Boolean).join(' ');
}

export const fmtClock = (hhmm) => { const [h, m] = (hhmm || '23:59').split(':').map(Number); return new Date(2000, 0, 1, h, m).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); };

// ---------- Tasks ----------
export function taskBucket(t, now = new Date()) {
  if (!t.due) return 'someday';
  const dk = key(t.due), tk = key(now);
  if (dk <= tk) return 'today';
  if (dk === key(addDays(now, 1))) return 'tomorrow';
  return 'later';
}

export function dueText(t, now = new Date()) {
  if (!t.due) return 'Whenever';
  const b = taskBucket(t, now);
  const at = t.dueKind === 'time' ? ' · ' + fmtTime(t.due) : '';
  if (b === 'today') return key(t.due) < key(now) ? 'Still here, no rush' : 'Today' + at;
  if (b === 'tomorrow') return 'Tomorrow' + at;
  return t.dueKind === 'week' ? 'This week' : fmtDay(t.due) + at;
}

/** No time given -> the deadline is 11:59 pm on that day. */
export function endOfDay(dayKey) { const d = fromKey(dayKey); d.setHours(23, 59, 0, 0); return d; }

// ---------- Anchors & lives ----------
/** What happened on a day: woke (logged), things done, rest day. */
export function dayAnchors(state, dk) {
  const wake = state.sleeps.some(s => s.wakeAt && key(s.wakeAt) === dk);
  const tasks = state.tasks.filter(t => t.done && t.doneAt && key(t.doneAt) === dk).length;
  const routines = state.routines.filter(r => r.log?.[dk]).length;
  return { wake, done: tasks + routines, counts: wake || tasks + routines > 0, rest: state.restDays.includes(dk) };
}

export const MAX_LIVES = 3;
export const RESTORE_STREAK = 3;
export const REST_DAYS_PER_MONTH = 2;

// Heart rules, set by the guide in the portal (app_config 'lives_rules').
export const DEFAULT_RULES = { missed: true, lateSleep: false, lateHour: 1 };
export const rulesOf = (state) => ({ ...DEFAULT_RULES, ...(state.livesRules || {}) });

/** The calendar day a bedtime belongs to: falling asleep at 1am still belongs to the evening before. */
export const bedtimeDay = (iso) => { const d = new Date(iso); return key(d.getHours() < 12 ? addDays(d, -1) : d); };

/** Is this bedtime later than the guide's cutoff hour? (hours 12–23 are evening, 0–11 after midnight) */
export function isLate(iso, hour) {
  const h = new Date(iso).getHours() + new Date(iso).getMinutes() / 60;
  const rel = (x) => (x < 12 ? x + 24 : x); // put after-midnight hours after the evening ones
  return rel(h) >= rel(hour);
}
export const fmtHour = (h) => new Date(2000, 0, 1, h).toLocaleTimeString([], { hour: 'numeric' });

/** Was the routine paused or snoozed on this day? Paused days never cost a heart. */
export function pausedOn(r, dk) {
  const log = r.pauseLog || [];
  if (log.some(x => x.from <= dk && (!x.to || dk <= x.to))) return true;
  return !!r.paused && !log.some(x => !x.to); // paused with no record of when: never count it
}

/** Why a finished day cost a heart (empty = it didn't). */
export function dayCost(state, dk) {
  const rules = rulesOf(state), reasons = [];
  if (rules.missed) {
    for (const t of state.tasks) {
      if (!t.due || t.dueKind === 'none' || key(t.due) !== dk) continue;
      if (t.createdAt && new Date(t.createdAt) > new Date(t.due)) continue;
      if (!t.done || new Date(t.doneAt) > new Date(t.due)) reasons.push(`Missed “${t.title}”`);
    }
    for (const r of state.routines) {
      if (r.createdAt && key(r.createdAt) > dk) continue;
      if (pausedOn(r, dk)) continue;
      if (routineDueOn({ ...r, paused: false, snoozeUntil: null }, fromKey(dk)) && !r.log?.[dk]) reasons.push(`Missed “${r.title}”`);
    }
  }
  if (rules.lateSleep) {
    const late = state.sleeps.find(s => s.sleepAt && bedtimeDay(s.sleepAt) === dk && isLate(s.sleepAt, rules.lateHour));
    if (late) reasons.push(`Slept at ${fmtTime(late.sleepAt)} (after ${fmtHour(rules.lateHour)})`);
  }
  return reasons;
}

/**
 * Lives for the current month.
 *  - Start every month with 3. Today never costs anything; only finished days are counted.
 *  - A day costs one heart if anything due that day wasn't done in time, or (if the guide turned it on)
 *    if bedtime was later than the set hour. At most one heart per day; never below 0; nothing locks at 0.
 *  - Every 3 good days in a row relight one heart.
 *  - Rest days (2 a month, can be set after the fact) are neutral.
 */
export function computeLives(state, now = new Date()) {
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const track = state.trackingStart ? fromKey(state.trackingStart) : monthStart;
  let d = track > monthStart ? track : monthStart;
  const tk = key(now);
  let lives = MAX_LIVES, streak = 0;
  const events = []; // { date, kind: 'lost'|'restored'|'rest', reasons }
  const days = [];
  for (; key(d) < tk; d = addDays(d, 1)) {
    const dk = key(d);
    if (state.restDays.includes(dk)) { events.push({ date: dk, kind: 'rest' }); days.push({ dk, kind: 'rest' }); continue; }
    const reasons = dayCost(state, dk);
    if (!reasons.length) {
      streak++;
      let kind = 'kept';
      if (streak % RESTORE_STREAK === 0 && lives < MAX_LIVES) { lives++; kind = 'restored'; events.push({ date: dk, kind }); }
      days.push({ dk, kind });
    } else {
      streak = 0;
      if (lives > 0) lives--;
      events.push({ date: dk, kind: 'lost', reasons });
      days.push({ dk, kind: 'lost', reasons });
    }
  }
  const today = dayAnchors(state, tk);
  const restUsed = state.restDays.filter(r => r.slice(0, 7) === tk.slice(0, 7)).length;
  const toRestore = lives < MAX_LIVES ? RESTORE_STREAK - (streak % RESTORE_STREAK) : 0;
  return { lives, streak, events, days, today, rules: rulesOf(state), restLeft: Math.max(0, REST_DAYS_PER_MONTH - restUsed), toRestore };
}

export function greeting(now = new Date()) {
  const h = now.getHours();
  if (h < 5) return 'Still up';
  if (h < 12) return 'Good morning';
  if (h < 17) return 'Good afternoon';
  if (h < 21) return 'Good evening';
  return 'Good night';
}

/**
 * Alarm summary for a night: everything between the first alarm and getting up is broken sleep.
 * `better` is the wake-up a single alarm (set for when she actually got up) would have given.
 */
export function brokenSleep(n) {
  const a = n?.alarms;
  if (!a || !a.firstAlarm || !n.wakeAt) return null;
  const total = nightMinutes(n) || 0;
  return { ...a, brokenMin: Math.min(a.brokenMin, total), solidMin: Math.max(0, total - a.brokenMin), rings: a.starts + a.snoozes };
}
