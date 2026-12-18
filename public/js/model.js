// Loads database rows and shapes them into the app model used by logic.js and the views.
// Shared by the user app and the admin portal.
import * as db from './db.js';
import { key } from './logic.js';

export async function loadAll() {
  const [profiles, tasks, routines, checks, sleeps, rest, rules] = await Promise.all([
    db.list('profiles'), db.list('tasks'), db.list('routines'), db.list('routine_checks'), db.list('sleeps'), db.list('rest_days'),
    db.list('app_config', { key: 'lives_rules' }),
  ]);
  const user = profiles.find(p => p.role === 'user') || profiles[0];
  return { ...shape({ user, tasks, routines, checks, sleeps, rest }), livesRules: rules[0]?.value || null };
}

export function shape({ user, tasks, routines, checks, sleeps, rest }) {
  const byRoutine = {};
  for (const c of checks) (byRoutine[c.routine_id] ||= []).push(c);
  return {
    profile: user,
    userId: user?.id,
    trackingStart: user?.created_at ? key(user.created_at) : key(new Date()),
    tasks: tasks.map(t => ({
      id: t.id, title: t.title, due: t.due_at, dueKind: t.due_kind || 'date', proof: !!t.proof_required, proofPath: t.proof_path,
      done: !!t.done_at, doneAt: t.done_at, locked: !!t.locked, createdAt: t.created_at,
    })).sort((a, b) => String(a.due || '9').localeCompare(String(b.due || '9'))),
    routines: routines.map(r => {
      const cs = byRoutine[r.id] || [];
      return {
        id: r.id, title: r.title, freq: r.freq, days: r.days || [], dom: r.dom, dueTime: r.due_time, startDate: r.start_date,
        proof: !!r.proof_required, paused: !!r.paused, snoozeUntil: r.snooze_until, pauseLog: r.pause_log || [], locked: !!r.locked, createdAt: r.created_at,
        log: Object.fromEntries(cs.map(c => [c.day, c.done_at])),
        proofs: Object.fromEntries(cs.filter(c => c.proof_path).map(c => [c.day, c.proof_path])),
      };
    }).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt))),
    sleeps: sleeps.map(s => ({ id: s.id, sleepAt: s.sleep_at, wakeAt: s.wake_at, source: { sleep: s.sleep_source, wake: s.wake_source }, note: s.note,
      alarms: s.alarms || null, quality: s.quality ?? null, dream: s.dream ?? null, pain: s.pain ?? null, painLevel: s.pain_level ?? null, checkedInAt: s.checked_in_at ?? null }))
      .sort((a, b) => new Date(a.sleepAt || a.wakeAt) - new Date(b.sleepAt || b.wakeAt)),
    restDays: rest.map(r => r.day),
  };
}

/** Most recent completions (tasks and routine check-offs), newest first. */
export function recentDone(state, n = 3) {
  const items = [
    ...state.tasks.filter(t => t.done && t.doneAt).map(t => ({ title: t.title, at: t.doneAt, kind: 'task', photo: !!t.proofPath, path: t.proofPath })),
    ...state.routines.flatMap(r => Object.entries(r.log).map(([day, at]) => ({ title: r.title, at, day, kind: 'routine', photo: !!r.proofs[day], path: r.proofs[day] }))),
  ];
  return items.sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, n);
}

/** Routine model (camelCase) -> database columns. */
export const routineRow = (b) => {
  const map = { title: 'title', freq: 'freq', days: 'days', dom: 'dom', dueTime: 'due_time', startDate: 'start_date', proof: 'proof_required', paused: 'paused', snoozeUntil: 'snooze_until', locked: 'locked', pauseLog: 'pause_log' };
  return Object.fromEntries(Object.entries(b).filter(([k]) => k in map).map(([k, v]) => [map[k], v]));
};

/**
 * Keep a record of when a routine was paused or snoozed, so those days never cost a heart
 * (even after it's resumed). Returns the extra fields to save alongside the change.
 */
export function withPauseLog(r, change) {
  if (!('paused' in change) && !('snoozeUntil' in change)) return change;
  const today = key(new Date());
  const log = (r.pauseLog || []).map(x => ({ ...x }));
  const closeOpen = () => log.forEach(x => { if (!x.to || x.to > today) x.to = today; });
  if ('paused' in change) {
    if (change.paused && !r.paused) log.push({ from: today, to: null });
    if (!change.paused && r.paused) {
      // Paused before we kept a record: treat everything up to now as paused.
      if (!log.some(x => !x.to)) log.push({ from: r.startDate || key(r.createdAt || new Date()), to: today });
      closeOpen();
    }
  }
  if ('snoozeUntil' in change) {
    if (change.snoozeUntil) log.push({ from: today, to: change.snoozeUntil });
    else closeOpen();
  }
  return { ...change, pauseLog: log };
}
