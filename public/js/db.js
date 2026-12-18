// Data adapter. Real mode talks to Supabase (auth + Postgres with row-level security + private storage).
// Demo mode (no SUPABASE_URL in config.js) keeps everything in this browser's localStorage so the
// app can be tried out, and mirrors the same lock rules.

const CFG = window.GLASSWING || {};
export const DEMO = !CFG.SUPABASE_URL;
const sb = DEMO ? null : window.supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, storageKey: 'gw-auth' },
});

const uuid = () => crypto.randomUUID();
const toB64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
const fail = (error) => { if (error) throw new Error(error.message || String(error)); };

// ====================================================================== AUTH
export const auth = {
  async session() {
    if (DEMO) return JSON.parse(sessionStorage.getItem('gw-demo-session') || 'null');
    const { data } = await sb.auth.getSession();
    return data.session ? { user: data.session.user } : null;
  },
  async signIn(email, password, demoRole = 'user') {
    if (DEMO) {
      const d = demo.load();
      const u = d.profiles.find(p => p.role === demoRole);
      const s = { user: { id: u.id, email } };
      sessionStorage.setItem('gw-demo-session', JSON.stringify(s));
      return s;
    }
    const { data, error } = await sb.auth.signInWithPassword({ email, password });
    fail(error); return { user: data.user };
  },
  async signOut() {
    if (DEMO) return sessionStorage.removeItem('gw-demo-session');
    await sb.auth.signOut();
  },
  // ---- TOTP second factor (admin)
  async mfaState() {
    if (DEMO) return { current: 'aal2', next: 'aal2', factors: [] };
    const { data, error } = await sb.auth.mfa.getAuthenticatorAssuranceLevel(); fail(error);
    const { data: f } = await sb.auth.mfa.listFactors();
    return { current: data.currentLevel, next: data.nextLevel, factors: (f?.totp || []).filter(x => x.status === 'verified') };
  },
  async mfaEnroll() {
    const { data, error } = await sb.auth.mfa.enroll({ factorType: 'totp', friendlyName: 'Glasswing admin ' + Date.now() }); fail(error);
    return { factorId: data.id, qr: data.totp.qr_code, secret: data.totp.secret };
  },
  async mfaVerify(factorId, code) {
    const { error } = await sb.auth.mfa.challengeAndVerify({ factorId, code }); fail(error);
  },
};

// ====================================================================== TABLE ACCESS
// match: { col: value } equality filters.
export async function list(table, match = {}) {
  if (DEMO) return (demo.load()[table] || []).filter(r => Object.entries(match).every(([k, v]) => r[k] === v)).map(r => ({ ...r }));
  let q = sb.from(table).select('*');
  for (const [k, v] of Object.entries(match)) q = q.eq(k, v);
  const { data, error } = await q; fail(error); return data;
}
export async function insert(table, row) {
  if (DEMO) return demo.mutate(table, 'insert', row);
  const { data, error } = await sb.from(table).insert(row).select().single(); fail(error); return data;
}
export async function update(table, match, patch) {
  if (DEMO) return demo.mutate(table, 'update', patch, match);
  let q = sb.from(table).update(patch);
  for (const [k, v] of Object.entries(match)) q = q.eq(k, v);
  const { error } = await q; fail(error);
}
export async function remove(table, match) {
  if (DEMO) return demo.mutate(table, 'delete', null, match);
  let q = sb.from(table).delete();
  for (const [k, v] of Object.entries(match)) q = q.eq(k, v);
  const { error } = await q; fail(error);
}
export async function upsert(table, row) {
  if (DEMO) return demo.mutate(table, 'upsert', row);
  const { error } = await sb.from(table).upsert(row); fail(error);
}

// ---- encrypted photo blobs
export async function uploadBlob(path, bytes) {
  if (DEMO) { demo.mutate('objects', 'insert', { path, data: toB64(bytes) }); return path; }
  const { error } = await sb.storage.from('proofs').upload(path, new Blob([bytes], { type: 'application/octet-stream' }), { upsert: false });
  fail(error); return path;
}
export async function downloadBlob(path) {
  if (DEMO) { const o = demo.load().objects.find(x => x.path === path); return o ? Uint8Array.from(atob(o.data), c => c.charCodeAt(0)) : null; }
  const { data, error } = await sb.storage.from('proofs').download(path); fail(error);
  return new Uint8Array(await data.arrayBuffer());
}

export const realtime = (onChange) => {
  if (DEMO) { addEventListener('storage', e => e.key === 'gw-demo' && onChange()); return; }
  sb.channel('gw').on('postgres_changes', { event: '*', schema: 'public' }, () => onChange()).subscribe();
};

// ====================================================================== DEMO STORE
const demo = {
  load() {
    let d = JSON.parse(localStorage.getItem('gw-demo') || 'null');
    if (!d) { d = demoSeed(); localStorage.setItem('gw-demo', JSON.stringify(d)); }
    return d;
  },
  save(d) { localStorage.setItem('gw-demo', JSON.stringify(d)); },
  role() {
    const s = JSON.parse(sessionStorage.getItem('gw-demo-session') || 'null');
    return this.load().profiles.find(p => p.id === s?.user.id)?.role || 'user';
  },
  mutate(table, op, row, match = {}) {
    const d = this.load();
    const isUser = this.role() === 'user';
    const hit = (r) => Object.entries(match).every(([k, v]) => r[k] === v);
    const rows = d[table];
    // Same lock rules as the database triggers.
    if (isUser && (table === 'tasks' || table === 'routines')) {
      for (const r of (op === 'update' || op === 'delete') ? rows.filter(hit) : []) {
        if (!r.locked) continue;
        if (op === 'delete') throw new Error('This was set by Absar and can’t be removed');
        if (table === 'routines') throw new Error('This routine was set by Absar and must be kept');
        if (Object.keys(row).some(k => !['done_at', 'proof_path'].includes(k))) throw new Error('This was set by Absar and can’t be changed');
      }
      if (op === 'insert' && row) row.locked = false;
    }
    if (isUser && table === 'routine_checks' && op === 'delete') {
      const c = rows.find(hit); const r = d.routines.find(x => x.id === c?.routine_id);
      if (r?.locked) throw new Error('Can’t undo a routine set by Absar');
    }
    let out = null;
    if (op === 'insert') { out = { id: uuid(), created_at: new Date().toISOString(), ...row }; rows.push(out); }
    if (op === 'upsert') {
      const keyCols = table === 'routine_checks' ? ['routine_id', 'day'] : table === 'rest_days' ? ['owner', 'day'] : table === 'app_config' ? ['key'] : table === 'push_subscriptions' ? ['endpoint'] : ['id'];
      const i = rows.findIndex(r => keyCols.every(k => r[k] === row[k]));
      if (i >= 0) rows[i] = { ...rows[i], ...row }; else rows.push({ ...row });
    }
    if (op === 'update') rows.forEach(r => hit(r) && Object.assign(r, row));
    if (op === 'delete') d[table] = rows.filter(r => !hit(r));
    this.save(d);
    return out;
  },
};

function demoSeed() {
  const now = new Date();
  const userId = uuid(), adminId = uuid();
  const day = (off, h = 0, m = 0) => { const d = new Date(now); d.setDate(d.getDate() + off); d.setHours(h, m, 0, 0); return d; };
  const key = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const rnd = (i, span) => ((Math.sin(i * 12.9898) * 43758.5453) % 1 + 1) % 1 * span;
  const TRACK = 26, missed = new Set([13, 7]);
  const sleeps = [];
  for (let off = TRACK; off >= 2; off--) {
    const sh = 22 + Math.floor(rnd(off, 3.2));
    const s = day(-off, sh % 24, Math.floor(rnd(off + 3, 59))); if (sh >= 24) s.setDate(s.getDate() + 1);
    const w = day(-off + 1, 7 + Math.floor(rnd(off + 7, 3.5)), Math.floor(rnd(off + 9, 59)));
    sleeps.push({ id: uuid(), owner: userId, sleep_at: off - 1 === 10 ? null : s.toISOString(), wake_at: missed.has(off - 1) ? null : w.toISOString(),
      sleep_source: off - 1 === 10 ? null : 'auto', wake_source: missed.has(off - 1) ? null : 'auto' });
  }
  // Alarms: a run of snoozed / stopped alarms before actually getting up.
  sleeps.forEach((s, i) => {
    if (!s.sleep_at || !s.wake_at || i % 4 === 3) return;
    const w = new Date(s.wake_at), n = 2 + (i % 4), ev = [];
    let t = new Date(w.getTime() - (60 + rnd(i, 150)) * 60e3);
    for (let k = 0; k < n; k++) {
      ev.push({ at: t.toISOString(), action: 'start' }, { at: new Date(+t + 60e3).toISOString(), action: k % 2 ? 'stop' : 'snooze' });
      t = new Date(+t + ((w - t) / (n - k)) * 0.8);
    }
    s.alarms = { starts: n, snoozes: ev.filter(e => e.action === 'snooze').length, stops: ev.filter(e => e.action === 'stop').length,
      firstAlarm: ev[0].at, lastAlarm: ev[ev.length - 1].at, brokenMin: Math.round((w - new Date(ev[0].at)) / 60e3), events: ev };
  });
  const phone_events = [];
  const APPS = ['TikTok', 'Instagram', 'Messages', 'YouTube', 'Safari', 'WhatsApp'];
  sleeps.slice(-6).forEach((s, i) => {
    if (s.sleep_at) phone_events.push({ id: i * 10 + 1, owner: userId, kind: 'app', at: s.sleep_at, detail: APPS[i % 6] });
    if (s.wake_at) phone_events.push({ id: i * 10 + 2, owner: userId, kind: 'app', at: s.wake_at, detail: APPS[(i + 2) % 6] });
    (s.alarms?.events || []).forEach((e, k) => phone_events.push({ id: i * 10 + 3 + k, owner: userId, kind: 'alarm_' + e.action, at: e.at, detail: 'Alarm' }));
  });
  const late = now.getHours() >= 14;
  sleeps.push({ id: uuid(), owner: userId, sleep_at: day(-1, 23, 41).toISOString(), wake_at: late ? day(0, 8, 12).toISOString() : null, sleep_source: 'auto', wake_source: late ? 'auto' : null });

  const R = (title, extra) => ({ id: uuid(), owner: userId, title, freq: 'daily', days: [], dom: 1, due_time: '20:00', start_date: key(day(-TRACK)), proof_required: false, paused: false, snooze_until: null, locked: false, created_at: day(-TRACK).toISOString(), ...extra });
  const routines = [
    R('Take meds', { due_time: '10:00', locked: true }),
    R('Step outside for 5 min', { due_time: '18:00', proof_required: true, locked: true }),
    R('Change bedsheets', { freq: 'weekly', days: [0] }),
    R('Laundry', { freq: 'weekly', days: [3, 6] }),
    R('Pay rent', { freq: 'monthly', dom: 1, locked: true }),
    R('Journal one line', { paused: true, pause_log: [{ from: key(day(-9)), to: null }] }),
  ];
  const checks = [];
  for (let off = TRACK; off >= 1; off--) {
    if (missed.has(off)) continue;
    const dt = day(-off);
    routines.forEach((r, i) => {
      if (r.paused) return;
      const due = r.freq === 'daily' || (r.freq === 'weekly' && r.days.includes(dt.getDay())) || (r.freq === 'monthly' && dt.getDate() === r.dom);
      if (due && !(off === 4 && i === 1)) checks.push({ routine_id: r.id, owner: userId, day: key(dt), done_at: day(-off, 9 + (i % 8), 15).toISOString(), proof_path: null });
    });
  }
  const T = (title, extra) => ({ id: uuid(), owner: userId, title, due_at: null, due_kind: 'date', proof_required: false, proof_path: null, done_at: null, locked: false, created_at: day(-2).toISOString(), ...extra });
  const eod = (off) => day(off, 23, 59).toISOString();
  return {
    profiles: [
      { id: userId, role: 'user', display_name: '', tz: Intl.DateTimeFormat().resolvedOptions().timeZone, created_at: day(-TRACK).toISOString() },
      { id: adminId, role: 'admin', display_name: 'Guide', tz: 'UTC', created_at: day(-TRACK).toISOString() },
    ],
    tasks: [
      T('Drink a glass of water', { due_at: eod(0) }),
      T('Reply to Sam’s message', { due_at: eod(1) }),
      T('Book the dentist', { due_at: day(3, 16, 0).toISOString(), due_kind: 'time', locked: true }),
      T('Open the curtains', { due_at: eod(-1), done_at: day(-1, 9, 20).toISOString() }),
      T('Make the bed', { due_at: eod(0), done_at: day(0, 9, 5).toISOString() }),
      T('Eat breakfast', { due_at: eod(-1), done_at: day(-1, 10, 40).toISOString() }),
    ],
    routines, routine_checks: checks, sleeps, phone_events, rest_days: [], push_subscriptions: [], app_config: [], hook_tokens: [], objects: [],
  };
}
