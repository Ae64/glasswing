// Works out nights of sleep from phone activity, and how alarms broke them up.
// No dependencies, so it can be tested on its own (node --experimental-strip-types).

export type PhoneEvent = { kind: string; at: string; detail?: string | null };
export type Night = { sleepAt: string; wakeAt: string };
export type AlarmStats = {
  starts: number; snoozes: number; stops: number;
  firstAlarm: string | null; lastAlarm: string | null;
  brokenMin: number;           // minutes between the first alarm and getting up
  events: { at: string; action: string }[];
};

const MIN = 60e3;
const IDLE = 60;          // minutes of no phone use (after 1 am) that means asleep
const REJOIN = 20;        // a brief phone check lasting at most this many minutes…
const BACK_ASLEEP = 90;   // …followed by this much idle time is still the same night
const NEAR_ALARM = 15;    // (or 45 minutes, if the check was within 15 minutes of an alarm)

function localMinutes(d: Date, tz: string) {
  const p = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d);
  const get = (t: string) => Number(p.find(x => x.type === t)?.value || 0);
  return get('hour') * 60 + get('minute');
}

/** The most recent 1:00 am (local) at or before `d`. */
function lastOneAm(d: Date, tz: string) {
  const since = (localMinutes(d, tz) - 60 + 1440) % 1440;
  return new Date(d.getTime() - since * MIN - (d.getTime() % MIN));
}

/**
 * A night starts at the last app opened before an idle stretch that lasts over an hour past 1 am,
 * and ends at the first app opened after it. A quick check in the middle (turning off an alarm,
 * looking at the time) followed by more sleep doesn't end the night.
 */
export function inferNights(events: PhoneEvent[], tz: string): Night[] {
  // Any app opened or closed counts as using the phone. Bedtime is the last of these (usually a close);
  // wake-up is the first app *opened* afterwards.
  const isUse = (k: string) => k === 'app' || k === 'app_open' || k === 'app_close';
  const apps = events.filter(e => isUse(e.kind)).map(e => new Date(e.at)).sort((a, b) => +a - +b);
  const opens = new Set(events.filter(e => e.kind !== 'app_close' && isUse(e.kind)).map(e => +new Date(e.at)));
  const alarms = events.filter(e => e.kind.startsWith('alarm_')).map(e => +new Date(e.at));
  const nearAlarm = (t: Date) => alarms.some(a => Math.abs(a - +t) <= NEAR_ALARM * MIN);
  const mins = (a: Date, b: Date) => (+b - +a) / MIN;
  const nights: Night[] = [];
  for (let i = 0; i < apps.length - 1; i++) {
    const p = apps[i], c = apps[i + 1];
    const oneAm = lastOneAm(c, tz);
    if (+c - +oneAm > 17 * 3600e3) continue;                     // woke between 1 am and 6 pm
    if (mins(new Date(Math.max(+p, +oneAm)), c) < IDLE) continue; // idle for over an hour past 1 am
    if (+p < +oneAm - 10 * 3600e3) continue;                     // last use no earlier than 3 pm the day before
    // Brief wake-ups (stopping an alarm, checking the time) followed by more sleep: same night.
    let j = i + 1;
    while (j < apps.length - 1) {
      let k = j;
      while (k < apps.length - 1 && mins(apps[k], apps[k + 1]) < 45) k++;
      if (k >= apps.length - 1 || mins(apps[j], apps[k]) > REJOIN) break;
      const need = nearAlarm(apps[j]) ? 45 : BACK_ASLEEP;
      const next = apps[k + 1];
      if (mins(apps[k], next) < need || +next - +lastOneAm(next, tz) > 17 * 3600e3) break;
      j = k + 1;
    }
    if (!opens.has(+apps[j])) { const o = apps.slice(j).find(t => opens.has(+t)); if (o && mins(apps[j], o) < REJOIN) j = apps.indexOf(o); }
    nights.push({ sleepAt: p.toISOString(), wakeAt: apps[j].toISOString() });
    i = j - 1;
  }
  return nights;
}

/** Alarms between falling asleep and getting up. Everything after the first alarm is broken sleep. */
export function alarmStats(night: { sleepAt: string | null; wakeAt: string | null }, events: PhoneEvent[]): AlarmStats | null {
  if (!night.sleepAt || !night.wakeAt) return null;
  const s = +new Date(night.sleepAt), w = +new Date(night.wakeAt) + 10 * MIN;
  const al = events.filter(e => e.kind.startsWith('alarm_') && +new Date(e.at) >= s && +new Date(e.at) <= w)
    .sort((a, b) => +new Date(a.at) - +new Date(b.at));
  if (!al.length) return null;
  const starts = al.filter(e => e.kind === 'alarm_start');
  const first = (starts[0] || al[0]).at, last = al[al.length - 1].at;
  return {
    starts: starts.length,
    snoozes: al.filter(e => e.kind === 'alarm_snooze').length,
    stops: al.filter(e => e.kind === 'alarm_stop').length,
    firstAlarm: first, lastAlarm: last,
    brokenMin: Math.max(0, Math.round((+new Date(night.wakeAt) - +new Date(first)) / MIN)),
    events: al.map(e => ({ at: e.at, action: e.kind.slice(6) })),
  };
}
