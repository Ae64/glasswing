import { savePhoto } from './localphotos.js';
// User-app state + actions. Data lives in the database (via db.js); display preferences stay on this
// device in localStorage and are never sent anywhere.
import * as db from './db.js';
import { loadAll, routineRow, withPauseLog } from './model.js';
import { adminPublicKey, encryptForAdmin } from './crypto.js';

const PREFS_KEY = 'gw-prefs';
const defaultPrefs = { theme: 'dawn', butterfly: 'full', reduceMotion: false, onboarded: false, name: '' };
const loadPrefs = () => ({ ...defaultPrefs, ...JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') });

const listeners = new Set();
export const store = {
  state: null,
  uid: null,
  subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  emit(hint) { listeners.forEach(fn => fn(store.state, hint)); },
  async refresh(hint) {
    const s = await loadAll();
    s.settings = loadPrefs();
    store.state = s;
    store.emit(hint);
    return s;
  },
};

// Apply locally first so taps feel instant, then reconcile with the database.
async function mutate(local, remote, hint) {
  const before = structuredClone(store.state);
  try { local?.(store.state); store.emit(hint); } catch {}
  try { await remote(); }
  catch (e) { store.state = before; store.emit('error'); throw e; }
  finally { store.refresh(hint).catch(() => {}); }
}

const nowIso = () => new Date().toISOString();

export const actions = {
  addTask: ({ title, due, dueKind, proof }) => mutate(null,
    () => db.insert('tasks', { owner: store.uid, title, due_at: due, due_kind: dueKind, proof_required: !!proof }), 'task-added'),
  toggleTask: (id, done, proofPath) => mutate(s => { const t = s.tasks.find(x => x.id === id); t.done = done; t.doneAt = done ? nowIso() : null; t.proofPath = done ? proofPath || null : null; },
    () => db.update('tasks', { id }, { done_at: done ? nowIso() : null, proof_path: done ? proofPath || null : null }), 'quiet'),
  deleteTask: (id) => mutate(s => { s.tasks = s.tasks.filter(t => t.id !== id); }, () => db.remove('tasks', { id })),

  addRoutine: (r) => mutate(null, () => db.insert('routines', { owner: store.uid, ...routineRow(r) }), 'routine-added'),
  patchRoutine: (id, change) => { const b = withPauseLog(store.state.routines.find(r => r.id === id), change); return mutate(s => Object.assign(s.routines.find(r => r.id === id), b), () => db.update('routines', { id }, routineRow(b))); },
  checkRoutine: (id, day, done, proofPath) => mutate(s => { const r = s.routines.find(x => x.id === id); if (done) { r.log[day] = nowIso(); if (proofPath) r.proofs[day] = proofPath; } else { delete r.log[day]; delete r.proofs[day]; } },
    () => done ? db.upsert('routine_checks', { routine_id: id, owner: store.uid, day, done_at: nowIso(), proof_path: proofPath || null })
      : db.remove('routine_checks', { routine_id: id, day }), 'quiet'),
  deleteRoutine: (id) => mutate(s => { s.routines = s.routines.filter(r => r.id !== id); }, () => db.remove('routines', { id })),

  saveSleep: (b) => mutate(null, () => {
    const row = { sleep_at: b.sleepAt, wake_at: b.wakeAt, sleep_source: 'manual', wake_source: 'manual' };
    return b.id ? db.update('sleeps', { id: b.id }, row) : db.insert('sleeps', { owner: store.uid, ...row });
  }, 'sleep-edited'),
  deleteSleep: (id) => mutate(s => { s.sleeps = s.sleeps.filter(x => x.id !== id); }, () => db.remove('sleeps', { id })),
  wakeNow: () => mutate(null, async () => {
    const open = [...store.state.sleeps].reverse().find(s => s.sleepAt && !s.wakeAt);
    if (open) await db.update('sleeps', { id: open.id }, { wake_at: nowIso(), wake_source: 'manual' });
    else await db.insert('sleeps', { owner: store.uid, wake_at: nowIso(), wake_source: 'manual' });
  }, 'woke'),
  /** Morning check-in for a night. If they hadn't logged waking up yet, opening the app counts as waking. */
  saveCheckin: (id, c) => mutate(null, async () => {
    const n = store.state.sleeps.find(s => s.id === id);
    const row = { quality: c.quality, dream: c.dream, pain: c.pain, pain_level: c.pain ? c.painLevel : null, checked_in_at: nowIso() };
    if (n && !n.wakeAt) Object.assign(row, { wake_at: nowIso(), wake_source: 'manual' });
    await db.update('sleeps', { id }, row);
  }, 'checkin'),
  toggleRest: (day) => mutate(s => { s.restDays = s.restDays.includes(day) ? s.restDays.filter(d => d !== day) : [...s.restDays, day]; },
    () => store.state.restDays.includes(day) ? db.upsert('rest_days', { owner: store.uid, day }) : db.remove('rest_days', { owner: store.uid, day }), 'rest'),

  settings: (b) => { const p = { ...loadPrefs(), ...b }; localStorage.setItem(PREFS_KEY, JSON.stringify(p)); store.state.settings = p; store.emit('settings'); },

  /** Encrypt a photo to the admin's key and upload it. Nothing is kept on this device. */
  async uploadProof(bytes) {
    const pub = await adminPublicKey();
    if (!pub) throw new Error('Photos aren’t set up yet — Absar needs to finish setup.');
    const mine = new Blob([bytes.slice()], { type: 'image/jpeg' }); // her copy, stays on this device
    const sealed = await encryptForAdmin(bytes, pub);
    bytes.fill(0);
    const path = await db.uploadBlob(`${store.uid}/${crypto.randomUUID()}.bin`, sealed);
    await savePhoto(path, mine);
    return path;
  },

  async syncTimeZone() {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (store.state.profile && store.state.profile.tz !== tz) await db.update('profiles', { id: store.uid }, { tz }).catch(() => {});
  },
};
