// Guide portal: sign in with password + authenticator code, then see and manage everything.
// Items made here are locked: the user can complete them but never edit, pause or remove them.
import * as db from './db.js';
import { auth, DEMO } from './db.js';
import * as L from './logic.js';
import * as V from './views.js';
import { loadAll, recentDone, routineRow, withPauseLog } from './model.js';
import { createAdminKeys, restoreFromBackup, deviceKey, forgetDeviceKey, decryptWith } from './crypto.js';
import { esc, icon, sheet, toast, qs, qsa, bindClickSounds } from './ui.js';
import { play } from './sound.js';
import { butterflySVG } from './butterfly.js';

const CFG = window.GLASSWING || {};
const root = qs('#admin');
const tabsEl = qs('.admin-tabs');
const TABS = [['overview', 'Overview'], ['todos', 'To-dos'], ['routines', 'Routines'], ['nights', 'Nights'], ['photos', 'Photos'], ['setup', 'Setup']];
let state = null, tab = location.hash.slice(1) || 'overview', me = null;
const photoCache = new Map(); // path -> object URL (memory only, cleared on sign-out/reload)

qs('#logo').innerHTML = butterflySVG({ size: 46, cls: 'logo-mark' });

// ====================================================================== auth
async function boot() {
  const s = await auth.session();
  if (!s) return loginView();
  me = s.user;
  if (!DEMO) {
    const m = await auth.mfaState();
    if (m.current !== 'aal2') return m.factors.length ? mfaChallenge(m.factors[0].id) : mfaEnroll();
  }
  const mine = await db.list('profiles', { id: me.id });
  if (mine[0]?.role !== 'admin') { await auth.signOut(); return loginView('This account isn’t a guide account.'); }
  document.body.classList.remove('signed-out');
  await reload();
  db.realtime(() => reload());
  setInterval(() => !document.hidden && reload(), 60000);
}

function centerCard(html) {
  document.body.classList.add('signed-out');
  root.innerHTML = `<section class="login"><div class="login-mark">${butterflySVG({ size: 96, cls: 'float' })}</div>
    <h1 class="home-title login-title"><span>Guide</span><span>portal</span></h1>${html}</section>`;
}

function loginView(msg = '') {
  centerCard(`<form class="login-card glass" autocomplete="on">
      ${DEMO ? '<p class="demo-note">Demo mode — any email and password work. Data stays in this browser.</p>' : ''}
      <label class="label" for="em">Email</label><input class="field" id="em" name="email" type="email" autocomplete="username" required>
      <label class="label" for="pw">Password</label><input class="field" id="pw" name="password" type="password" autocomplete="current-password" required minlength="${DEMO ? 1 : 12}">
      <p class="login-err" role="alert" ${msg ? '' : 'hidden'}>${esc(msg)}</p>
      <button class="pill-btn solid wide">Continue</button></form>`);
  let fails = 0;
  qs('.login-card').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target, btn = qs('button', f), err = qs('.login-err', f);
    btn.disabled = true; err.hidden = true;
    try { await auth.signIn(f.email.value.trim(), f.password.value, 'admin'); f.password.value = ''; play('unlock'); await boot(); }
    catch { fails++; err.textContent = 'That didn’t work.'; err.hidden = false; await new Promise(r => setTimeout(r, Math.min(30000, 800 * 2 ** fails))); btn.disabled = false; }
  };
}

function codeForm(intro, onCode) {
  return { html: `<form class="login-card glass code-form">${intro}
      <label class="label" for="code">6-digit code from your authenticator app</label>
      <input class="field code" id="code" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required autofocus>
      <p class="login-err" role="alert" hidden></p>
      <button class="pill-btn solid wide">Verify</button>
      <button type="button" class="pill-btn ghost wide" data-out>Sign out</button></form>`,
    wire() {
      const f = qs('.code-form');
      qs('[data-out]', f).onclick = async () => { play('lock'); await auth.signOut(); setTimeout(() => location.reload(), 300); };
      f.onsubmit = async (e) => {
        e.preventDefault();
        const err = qs('.login-err', f); err.hidden = true;
        try { await onCode(f.code.value.trim()); play('unlock'); await boot(); }
        catch { err.textContent = 'That code didn’t match. Try the newest one.'; err.hidden = false; f.code.value = ''; }
      };
    } };
}
async function mfaChallenge(factorId) {
  const c = codeForm('', (code) => auth.mfaVerify(factorId, code));
  centerCard(c.html); c.wire();
}
async function mfaEnroll() {
  const { factorId, qr, secret } = await auth.mfaEnroll();
  const c = codeForm(`<p class="soft">The guide account needs a second step. Scan this with an authenticator app (1Password, Google Authenticator, Authy…).</p>
    <img class="qr" src="${esc(qr)}" alt="Authenticator QR code"><p class="tiny soft">Or enter: <code class="code">${esc(secret)}</code></p>`, (code) => auth.mfaVerify(factorId, code));
  centerCard(c.html); c.wire();
}

// ====================================================================== data + render
async function reload() {
  state = await loadAll();
  state.phone = await db.list('phone_events').catch(() => []);
  render();
}

function render() {
  tabsEl.innerHTML = TABS.map(([k, l]) => `<button class="${tab === k ? 'on' : ''}" data-tab="${k}">${l}</button>`).join('');
  const views = { overview, todos, routines, nights, photos, setup };
  root.innerHTML = `<section class="admin-view">${views[tab]()}</section>`;
  if (tab === 'photos') hydratePhotos();
  if (tab === 'setup') buildLink();
}

tabsEl.addEventListener('click', e => { const b = e.target.closest('[data-tab]'); if (b) { tab = b.dataset.tab; history.replaceState(null, '', '#' + tab); render(); } });

const whoChip = (locked) => locked ? `<span class="who mine">${icon('check', 12)} Yours · locked</span>` : '<span class="who theirs">Theirs</span>';
const dt = (iso) => iso ? new Date(iso).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—';

function overview() {
  const lv = L.computeLives(state), pr = V.progress(state);
  const last = [...state.sleeps].reverse().find(s => s.wakeAt || s.sleepAt);
  const recent = recentDone(state, 10);
  const overdue = state.tasks.filter(t => !t.done && t.due && new Date(t.due) < new Date());
  return `<div class="grid">
    <article class="card glass"><h3>Lives this month</h3>${V.livesTokens(lv, { big: true })}
      <p class="soft center">Streak ${lv.streak} · ${lv.events.filter(e => e.kind === 'lost').length} quiet days · ${lv.restLeft} rest days left</p></article>
    <article class="card glass"><h3>Today</h3><p class="big-num">${pr.done}<small>/${pr.total}</small></p>
      <p class="soft">${lv.today.counts ? 'Today counts already.' : 'Nothing logged yet today.'}</p></article>
    <article class="card glass"><h3>Last night</h3><p class="big-num">${L.fmtDur(L.nightMinutes(last))}</p>
      <p class="soft">${last ? `${L.fmtTime(last.sleepAt)} → ${L.fmtTime(last.wakeAt)}` : 'No data'}</p>${last ? checkinLine(last) || '<p class="tiny soft">No check-in yet</p>' : ''}</article>
    <article class="card glass wide"><h3>Recently done</h3>
      <ul class="plain">${recent.map(x => `<li><b>${esc(x.title)}</b><span>${dt(x.at)}${x.photo ? ' · ' + icon('check', 12) + ' photo' : ''}</span></li>`).join('') || '<li>Nothing yet.</li>'}</ul></article>
    <article class="card glass wide"><h3>Hearts lost this month</h3>
      <ul class="plain">${lv.events.filter(e => e.kind === 'lost').map(e => `<li><b>${L.fmtDay(L.fromKey(e.date))}</b><span>${e.reasons.map(esc).join(' · ')}</span></li>`).join('') || '<li>None.</li>'}</ul></article>
    <article class="card glass wide"><h3>Past due</h3>
      <ul class="plain">${overdue.map(t => `<li><b>${esc(t.title)}</b><span>was due ${dt(t.due)}</span></li>`).join('') || '<li>Nothing past due.</li>'}</ul></article>
  </div>`;
}

function todos() {
  const list = [...state.tasks].sort((a, b) => (a.done - b.done) || String(a.due || '9').localeCompare(String(b.due || '9')));
  return `<article class="card glass"><h3>New to-do <small class="soft">(locked — they can only complete it)</small></h3>
    <form class="admin-form" data-form="task">
      <input class="field" name="title" placeholder="What needs doing" required maxlength="200">
      <div class="row"><label>Day <input class="field" type="date" name="day" value="${L.todayKey()}"></label>
      <label>Time <small>(optional)</small> <input class="field" type="time" name="time"></label>
      <label class="check-label"><input type="checkbox" name="proof"> Needs a photo</label></div>
      <button class="pill-btn solid">Add to-do</button></form></article>
    <div class="table glass">${list.map(t => `<div class="tr ${t.done ? 'is-done' : ''}">
      <span class="td grow"><b>${esc(t.title)}</b><small>${t.done ? 'Done ' + dt(t.doneAt) : t.due ? 'Due ' + dt(t.due) : 'No deadline'}${t.proof ? ' · photo' : ''}</small></span>
      ${whoChip(t.locked)}
      <button class="icon-btn sm" data-sound="none" data-del-task="${t.id}" aria-label="Delete">${icon('trash', 16)}</button></div>`).join('') || '<p class="soft">No to-dos.</p>'}</div>`;
}

function routines() {
  const last14 = Array.from({ length: 14 }, (_, i) => L.addDays(new Date(), i - 13));
  return `<article class="card glass"><h3>New routine <small class="soft">(locked — can’t be paused or skipped by them)</small></h3>
    <form class="admin-form" data-form="routine">
      <input class="field" name="title" placeholder="Routine" required maxlength="120">
      <div class="row">
        <label>Repeats <select class="field" name="freq"><option value="daily">Every day</option><option value="weekly">Weekly</option><option value="monthly">Monthly</option></select></label>
        <label>Done by <input class="field" type="time" name="dueTime" value="20:00" required></label>
        <label>Starts <input class="field" type="date" name="startDate" value="${L.todayKey()}"></label>
      </div>
      <div class="row days">${L.DOW.map((d, i) => `<label class="check-label"><input type="checkbox" name="days" value="${i}"> ${d}</label>`).join('')}</div>
      <div class="row"><label>Day of month <input class="field" type="number" name="dom" min="1" max="31" value="1"></label>
      <label class="check-label"><input type="checkbox" name="proof"> Needs a photo</label></div>
      <button class="pill-btn solid">Add routine</button></form></article>
    <div class="table glass">${state.routines.map(r => `<div class="tr">
      <span class="td grow"><b>${esc(r.title)}</b><small>${L.describeRoutine(r)} · by ${L.fmtClock(r.dueTime)}${r.proof ? ' · photo' : ''}${r.paused ? ' · paused' : ''}</small>
        <span class="mini-dots">${last14.map(d => { const k = L.key(d); const due = L.routineDueOn({ ...r, paused: false, snoozeUntil: null }, d); return `<i class="${r.log[k] ? 'on' : due ? 'due' : 'off'}" title="${L.fmtDay(d)}"></i>`; }).join('')}</span></span>
      ${whoChip(r.locked)}
      <button class="pill-btn ghost sm" data-sound="none" data-lock="${r.id}">${r.locked ? 'Unlock' : 'Lock'}</button>
      <button class="pill-btn ghost sm" data-sound="none" data-pause="${r.id}">${r.paused ? 'Resume' : 'Pause'}</button>
      <button class="icon-btn sm" data-sound="none" data-del-routine="${r.id}" aria-label="Delete">${icon('trash', 16)}</button></div>`).join('') || '<p class="soft">No routines.</p>'}</div>`;
}

const DREAM = { nightmare: 'Nightmare', neutral: 'Neutral dream', good: 'Good dream' };
function checkinLine(s) {
  if (!s.checkedInAt) return '';
  return `<span class="ci-line"><span class="ci-pill">Sleep ${s.quality}/5</span><span class="ci-pill ${s.dream === 'nightmare' ? 'warn' : ''}">${DREAM[s.dream] || '—'}</span><span class="ci-pill ${s.pain ? 'warn' : ''}">${s.pain ? `Pain ${s.painLevel}/5` : 'No pain'}</span></span>`;
}

function phoneLine(s) {
  const b = L.brokenSleep(s);
  const apps = (state.phone || []).filter(e => e.kind.startsWith('app'));
  const near = (iso) => iso && apps.find(e => Math.abs(new Date(e.at) - new Date(iso)) < 60e3)?.detail;
  const last = near(s.sleepAt), first = near(s.wakeAt);
  const bits = [];
  if (b) bits.push(`<span class="ci-pill alarm">${b.starts} alarms · ${b.snoozes} snoozed · ${L.fmtDur(b.brokenMin)} broken</span>`);
  if (last) bits.push(`<span class="ci-pill">Last app: ${esc(last)}</span>`);
  if (first) bits.push(`<span class="ci-pill">First app: ${esc(first)}</span>`);
  return bits.length ? `<span class="ci-line">${bits.join('')}</span>` : '';
}

function nights() {
  return `<div class="table glass">${[...state.sleeps].reverse().slice(0, 60).map(s => `<div class="tr">
      <span class="td grow"><b>${L.fmtDay(s.wakeAt || s.sleepAt, { weekday: 'short', month: 'short', day: 'numeric' })}</b>
      <small>${L.fmtTime(s.sleepAt)} → ${L.fmtTime(s.wakeAt)}</small>${checkinLine(s)}${phoneLine(s)}</span>
      <span class="dur">${L.fmtDur(L.nightMinutes(s))}</span>
      <button class="icon-btn sm" data-sound="none" data-del-sleep="${s.id}" aria-label="Delete">${icon('trash', 16)}</button></div>`).join('') || '<p class="soft">No nights yet.</p>'}</div>`;
}

function photos() {
  const items = [
    ...state.tasks.filter(t => t.proofPath).map(t => ({ title: t.title, at: t.doneAt, path: t.proofPath })),
    ...state.routines.flatMap(r => Object.entries(r.proofs).map(([d, path]) => ({ title: r.title, at: r.log[d] || d, path }))),
  ].sort((a, b) => String(b.at).localeCompare(String(a.at)));
  return `<p class="soft plate-note">Photos are sealed on their phone with your key. They can only be opened on a device that holds your private key.</p>
    <div class="photo-grid">${items.map(x => `<figure class="ph glass" data-path="${esc(x.path)}"><div class="ph-img">${icon('check', 20)}</div>
      <figcaption><b>${esc(x.title)}</b><small>${dt(x.at)}</small></figcaption></figure>`).join('') || '<p class="soft">No photos yet.</p>'}</div>`;
}

async function hydratePhotos() {
  const figs = qsa('.ph');
  if (!figs.length) return;
  const key = await deviceKey();
  if (!key) { qs('.plate-note').insertAdjacentHTML('beforeend', ' <b>This device has no key yet — restore it in Setup.</b>'); return; }
  for (const f of figs) {
    const path = f.dataset.path, box = qs('.ph-img', f);
    try {
      if (!photoCache.has(path)) {
        const blob = await db.downloadBlob(path);
        const plain = await decryptWith(key, blob);
        photoCache.set(path, URL.createObjectURL(new Blob([plain], { type: 'image/jpeg' })));
      }
      box.innerHTML = `<img src="${photoCache.get(path)}" alt="">`;
      f.onclick = () => sheet(`<img class="ph-full" src="${photoCache.get(path)}" alt="">${qs('figcaption', f).outerHTML}`);
    } catch { box.innerHTML = '<small>Can’t open</small>'; }
  }
}

function setup() {
  const rules = L.rulesOf(state);
  return `<div class="grid">
    <article class="card glass wide"><h3>When a heart is lost</h3>
      <form class="admin-form" data-form="rules">
        <label class="check-label rule"><input type="checkbox" name="missed" ${rules.missed ? 'checked' : ''}> A to-do or routine due that day isn’t done in time</label>
        <label class="check-label rule"><input type="checkbox" name="lateSleep" ${rules.lateSleep ? 'checked' : ''}> They fall asleep late</label>
        <div class="row"><label>Late means after <select class="field" name="lateHour">${[21, 22, 23, 0, 1, 2, 3, 4].map(h => `<option value="${h}" ${rules.lateHour === h ? 'selected' : ''}>${L.fmtHour(h)}</option>`).join('')}</select></label></div>
        <p class="tiny soft">At most one heart per day. Rest days never cost one, and three good days in a row bring one back. Changes apply to the whole month straight away.</p>
        <button class="pill-btn solid">Save rules</button>
      </form></article>
    <article class="card glass wide"><h3>Photo key</h3>
      <p class="soft" data-keystate>Checking…</p>
      <div class="row">
        <button class="pill-btn solid" data-newkey>Create a new key</button>
        <label class="pill-btn ghost file-btn">Restore from backup<input type="file" accept=".json,application/json" data-restore hidden></label>
        <button class="pill-btn ghost" data-forget>Remove key from this device</button>
      </div>
      <p class="tiny soft">Creating a new key means older photos can only be opened with the old backup file.</p></article>
    <article class="card glass wide"><h3>Webhook token</h3>
      <p class="soft">For automatic sleep and wake logging. Making a new one replaces the old one. It’s shown once — only a hash is stored.</p>
      <button class="pill-btn solid" data-token>Make a new token</button>
      <div data-tokenout></div></article>
    <article class="card glass wide"><h3>Shortcut links</h3>
      <p class="soft">Each iOS Shortcut gets its own link. Pick what it reports, give it a label (the app or alarm name), and paste the link into that Shortcut’s “Get contents of URL” step.</p>
      <div class="link-builder">
        <label class="label">Event<select class="field" data-lb="event">
          <option value="app_open">App opened</option><option value="app_close">App closed</option>
          <option value="alarm_start">Alarm went off</option><option value="alarm_snooze">Alarm snoozed</option><option value="alarm_stop">Alarm stopped</option>
          <option value="sleep">Went to sleep (manual)</option><option value="wake">Woke up (manual)</option></select></label>
        <label class="label">Label<input class="field" data-lb="label" placeholder="e.g. TikTok or 7am alarm" maxlength="80"></label>
        <label class="label">Token<input class="field" data-lb="token" placeholder="Paste your token" autocomplete="off" spellcheck="false"></label>
      </div>
      <code class="code" data-lb-out></code>
      <button class="pill-btn ghost" data-lb-copy>Copy link</button></article>
    <article class="card glass wide"><h3>Test a hook</h3>
      <div class="row"><button class="pill-btn ghost" data-sim="sleep">Log sleep now</button><button class="pill-btn ghost" data-sim="wake">Log wake now</button></div>
      <p class="tiny soft">Writes straight into their sleep history, the same way the hooks do.</p></article>
    <article class="card glass wide"><h3>Account</h3>
      <p class="soft">Signed in as ${esc(me?.email || '')}${DEMO ? ' (demo)' : ''}. Their time zone: ${esc(state.profile?.tz || '—')}.</p>
      <button class="pill-btn ghost" data-signout>Sign out</button></article>
  </div>`;
}

// ====================================================================== actions
root.addEventListener('submit', async (e) => {
  const f = e.target.closest('[data-form]'); if (!f) return;
  e.preventDefault();
  const v = (n) => f.elements[n]?.value;
  try {
    if (f.dataset.form === 'rules') {
      await db.upsert('app_config', { key: 'lives_rules', value: { missed: f.elements.missed.checked, lateSleep: f.elements.lateSleep.checked, lateHour: +v('lateHour') }, updated_at: new Date().toISOString() });
      play('confirm'); toast('Rules saved'); return reload();
    }
    if (f.dataset.form === 'task') {
      const day = v('day'), time = v('time');
      let at = day ? L.endOfDay(day) : null;
      if (at && time) { const [h, m] = time.split(':').map(Number); at.setHours(h, m, 0, 0); }
      await db.insert('tasks', { owner: state.userId, title: v('title').trim(), due_at: at?.toISOString() || null, due_kind: !at ? 'none' : time ? 'time' : 'date', proof_required: f.elements.proof.checked, locked: true });
    } else {
      const days = [...f.querySelectorAll('[name=days]:checked')].map(x => +x.value);
      if (v('freq') === 'weekly' && !days.length) return toast('Pick at least one day', { icon: 'x' });
      await db.insert('routines', { owner: state.userId, ...routineRow({ title: v('title').trim(), freq: v('freq'), days, dom: +v('dom') || 1, dueTime: v('dueTime'), startDate: v('startDate'), proof: f.elements.proof.checked, locked: true }) });
    }
    play('purchase'); toast('Added'); f.reset(); await reload();
  } catch (err) { toast(err.message, { icon: 'x' }); }
});

root.addEventListener('click', async (e) => {
  const b = e.target.closest('button'); if (!b) return;
  const d = b.dataset;
  try {
    if (d.delTask && confirm('Delete this to-do?')) { await db.remove('tasks', { id: d.delTask }); play('sell'); await reload(); }
    if (d.delRoutine && confirm('Delete this routine and its history?')) { await db.remove('routines', { id: d.delRoutine }); play('sell'); await reload(); }
    if (d.delSleep && confirm('Delete this night?')) { await db.remove('sleeps', { id: d.delSleep }); play('sell'); await reload(); }
    if (d.lock) { const r = state.routines.find(x => x.id === d.lock); play(r.locked ? 'unlock' : 'lock'); await db.update('routines', { id: r.id }, { locked: !r.locked, ...(r.locked ? {} : { paused: false, snooze_until: null }) }); await reload(); }
    if (d.pause) { const r = state.routines.find(x => x.id === d.pause); play(r.paused ? 'unpause' : 'pause'); await db.update('routines', { id: r.id }, routineRow(withPauseLog(r, { paused: !r.paused }))); await reload(); }
    if ('signout' in d) { photoCache.forEach(u => URL.revokeObjectURL(u)); play('lock'); await auth.signOut(); setTimeout(() => location.reload(), 300); }
    if ('newkey' in d) newKeySheet();
    if ('forget' in d && confirm('Remove the photo key from this device? You’ll need the backup file to view photos here again.')) { await forgetDeviceKey(); render(); }
    if ('token' in d) await makeToken();
    if (d.sim) await simulate(d.sim);
  } catch (err) { toast(err.message, { icon: 'x' }); }
});

root.addEventListener('change', async (e) => {
  if (!e.target.matches('[data-restore]')) return;
  const file = e.target.files[0]; if (!file) return;
  const text = await file.text(); e.target.value = '';
  passphraseSheet('Unlock your backup', false, async (pass) => { await restoreFromBackup(text, pass); play('unlock'); toast('Key restored on this device'); render(); });
});

// Key status line in Setup.
new MutationObserver(async () => {
  const el = qs('[data-keystate]'); if (!el || el.dataset.done) return;
  el.dataset.done = 1;
  const pub = (await db.list('app_config', { key: 'proof_public_key' }))[0];
  const local = await deviceKey();
  el.textContent = !pub ? 'No key yet. Photos can’t be sent until you create one.'
    : local ? 'Key is set up, and this device can open photos.' : 'Key is set up, but this device can’t open photos yet — restore your backup here.';
}).observe(root, { childList: true });

function passphraseSheet(title, confirmTwice, onOk) {
  sheet(`<h2 class="sheet-title">${title}</h2><form class="form">
    <input class="field" type="password" name="p1" placeholder="Passphrase (12+ characters)" minlength="12" required autocomplete="new-password">
    ${confirmTwice ? '<input class="field" type="password" name="p2" placeholder="Same again" minlength="12" required autocomplete="new-password">' : ''}
    <p class="login-err" hidden></p><button class="pill-btn solid wide">Continue</button></form>`, {
    onMount(p, close) {
      qs('form', p).onsubmit = async (e) => {
        e.preventDefault();
        const f = e.target, err = qs('.login-err', f);
        if (confirmTwice && f.p1.value !== f.p2.value) { err.textContent = 'Those don’t match.'; err.hidden = false; return; }
        qs('button', f).disabled = true;
        try { await onOk(f.p1.value); close(); } catch (x) { err.textContent = x.message; err.hidden = false; qs('button', f).disabled = false; }
      };
    },
  });
}

function newKeySheet() {
  passphraseSheet('Protect your backup', true, async (pass) => {
    const backup = await createAdminKeys(pass);
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([backup], { type: 'application/json' })), download: `glasswing-photo-key-${L.todayKey()}.json` });
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    play('success');
    toast('Key created — keep the backup file somewhere safe');
    render();
  });
}

async function makeToken() {
  if (!confirm('Make a new token? Anything using the old token will need the new one.')) return;
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  const token = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)))].map(b => b.toString(16).padStart(2, '0')).join('');
  await db.upsert('hook_tokens', { id: 1, token_hash: hash, created_at: new Date().toISOString() });
  const base = CFG.SUPABASE_URL ? CFG.SUPABASE_URL.replace(/\/$/, '') + '/functions/v1/hooks' : 'https://<project>.supabase.co/functions/v1/hooks';
  qs('[data-tokenout]').innerHTML = `<p class="label">Token (copy it now)</p><code class="code">${esc(token)}</code>
    <p class="label">Sleep hook</p><code class="code">curl -X POST "${esc(base)}?kind=sleep" -H "Authorization: Bearer ${esc(token)}" -H "content-type: application/json" -d '{"at":1767225600}'</code>
    <p class="soft tiny">It’s been filled into Shortcut links below.</p>`;
  const t = qs('[data-lb=token]'); if (t) { t.value = token; buildLink(); }
}

const HOOK_BASE = () => CFG.SUPABASE_URL ? CFG.SUPABASE_URL.replace(/\/$/, '') + '/functions/v1/hooks' : 'https://<project>.supabase.co/functions/v1/hooks';
function buildLink() {
  const out = qs('[data-lb-out]'); if (!out) return;
  const ev = qs('[data-lb=event]').value, label = qs('[data-lb=label]').value.trim(), token = qs('[data-lb=token]').value.trim() || 'YOUR_TOKEN';
  const q = new URLSearchParams(ev === 'sleep' || ev === 'wake' ? { kind: ev } : { event: ev });
  if (label) q.set('label', label);
  q.set('token', token);
  out.textContent = `${HOOK_BASE()}?${q}`;
}
root.addEventListener('input', (e) => { if (e.target.closest('[data-lb]')) buildLink(); });
root.addEventListener('click', async (e) => {
  if (!e.target.closest('[data-lb-copy]')) return;
  try { await navigator.clipboard.writeText(qs('[data-lb-out]').textContent); toast('Link copied'); } catch { toast('Couldn’t copy — select the link instead', { icon: 'x' }); }
});

async function simulate(kind) {
  const now = new Date().toISOString();
  if (kind === 'sleep') await db.insert('sleeps', { owner: state.userId, sleep_at: now, sleep_source: 'admin' });
  else {
    const open = [...state.sleeps].reverse().find(s => s.sleepAt && !s.wakeAt);
    if (open) await db.update('sleeps', { id: open.id }, { wake_at: now, wake_source: 'admin' });
    else await db.insert('sleeps', { owner: state.userId, wake_at: now, wake_source: 'admin' });
  }
  toast(kind === 'sleep' ? 'Sleep logged' : 'Wake logged'); await reload();
}

bindClickSounds();
boot().catch(e => { console.error(e); toast('Couldn’t load. Check config.js and your connection.', { icon: 'x' }); });
