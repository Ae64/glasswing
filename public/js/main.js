// App shell: navigation, event delegation, sheets, butterfly choreography.
import { store, actions } from './api.js';
import * as L from './logic.js';
import * as V from './views.js';
import { esc, icon, sheet, toast, sparkle, qs, qsa, bindClickSounds } from './ui.js';
import { play } from './sound.js';
import { getPhoto } from './localphotos.js';
import { butterflySVG, Companion } from './butterfly.js';
import { auth, DEMO, realtime } from './db.js';
import * as push from './push.js';

const ui = { tab: 'today', prevLives: null, entering: true, laterOpen: false };
const main = qs('#main');
const bf = new Companion();
bf.onTap = () => hintFor(ui.tab, true);

qs('#logo').innerHTML = butterflySVG({ size: 54, cls: 'logo-mark' });

// ---------- Theme / motion ----------
function applySettings(s) {
  const dark = s.theme === 'dusk'; // light (dawn) is the default
  document.documentElement.dataset.theme = dark ? 'dusk' : 'dawn';
  document.documentElement.dataset.motion = s.reduceMotion ? 'reduced' : 'full';
  qs('meta[name=theme-color]').content = dark ? '#1d2a2a' : '#c9d6ec';
  bf.setMode(s.butterfly || 'full');
}

// ---------- Render ----------
// Full renders only happen on navigation or real structural changes. Check-offs ('quiet') patch the DOM
// in place, so nothing on the page jumps or re-animates.
function render(hint) {
  const s = store.state;
  applySettings(s.settings);
  const lv = L.computeLives(s);
  qs('#headerLives').innerHTML = V.livesTokens(lv);
  if (ui.prevLives != null && lv.lives > ui.prevLives) { qsa('#headerLives .token.lit').pop()?.classList.add('relit'); play('currency'); bf.celebrate(); }
  // A heart lost since the last time the app was open: one soft sound, once.
  const seenKey = 'gw-seen-lives-' + L.todayKey().slice(0, 7);
  const seen = localStorage.getItem(seenKey);
  if (seen != null && lv.lives < +seen) setTimeout(() => play('failure'), 600);
  localStorage.setItem(seenKey, lv.lives);
  ui.prevLives = lv.lives;

  if (hint === 'quiet') return patchLive();
  if (hint === 'poll' && qs('.view') && store.lastSig === signature(s)) return patchLive();
  store.lastSig = signature(s);

  ui.entering = hint === 'tab' || hint === 'boot' || hint === 'reset';
  const open = qs('details.later'); if (open) ui.laterOpen = open.open;
  const html = ui.tab === 'history' ? V.history(s) : ui.tab === 'routines' ? V.routines(s) : V.today(s, ui);
  const y = scrollY;
  main.classList.toggle('animate', ui.entering);
  main.innerHTML = html;
  if (!ui.entering) scrollTo(0, y);
  qsa('.dock [data-tab]').forEach(b => b.classList.toggle('on', b.dataset.tab === ui.tab));
  bf.hide(ui.tab === 'history');
  requestAnimationFrame(() => perchFor(ui.tab, ui.entering));
}

const signature = (s) => JSON.stringify([s.tasks, s.routines, s.sleeps, s.restDays, s.settings]);

/** Update only the small live bits: progress counter, countdowns. */
function patchLive() {
  const pr = V.progress(store.state);
  qsa('[data-progress]').forEach(el => { el.textContent = `${pr.done}/${pr.total} today`; });
  const hl = V.highlights(store.state);
  qsa('[data-highlights]').forEach(el => { el.innerHTML = hl.html; });
  qsa('[data-hl-label]').forEach(el => { el.textContent = hl.label; });
  tickCountdowns();
  store.lastSig = signature(store.state);
}
function tickCountdowns() {
  qsa('[data-deadline]').forEach(el => { el.textContent = L.fmtCountdown(new Date(el.dataset.deadline) - Date.now()); });
}
setInterval(tickCountdowns, 30000);

function perchFor(tab, animate = true) {
  if (tab === 'today') bf.perch(qs('#sleepCard') || qs('#taskCard'), animate);
  else if (tab === 'routines') bf.perch(qs('.view .hero'), animate);
}

const hints = {
  today: () => null,
  routines: () => 'Pausing a routine keeps its history. Nothing gets erased for having a hard week.',
};
function hintFor(tab, force) {
  const s = store.state;
  const f = hints[tab];
  const text = f?.(s, L.computeLives(s));
  if (text) bf.say(text, { essential: force });
}

// ---------- Navigation ----------
function go(tab) {
  if (tab === ui.tab) return scrollTo({ top: 0, behavior: 'smooth' });
  const swap = () => { ui.tab = tab; scrollTo(0, 0); render('tab'); };
  if (document.startViewTransition && document.documentElement.dataset.motion !== 'reduced') document.startViewTransition(swap);
  else swap();
}

// ---------- Delegated actions ----------
document.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-act]');
  if (!el || el.closest('.sheet')) return;
  const { act, id } = el.dataset;
  const s = store.state, tk = L.todayKey();
  switch (act) {
    case 'tab': return go(el.dataset.tab);
    case 'view-proof': return viewProof(el.dataset.path, el.dataset.title);
    case 'scroll-list': return qs('#todayLists')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    case 'task': {
      const t = s.tasks.find(x => x.id === id);
      if (!t.done && t.proof) return proofSheet(t.title, url => tick(el, () => actions.toggleTask(id, true, url)));
      return tick(el, () => actions.toggleTask(id, !t.done), !t.done);
    }
    case 'routine': {
      const r = s.routines.find(x => x.id === id);
      const done = !r.log?.[tk];
      if (done && r.proof) return proofSheet(r.title, url => tick(el, () => actions.checkRoutine(id, tk, true, url)));
      return tick(el, () => actions.checkRoutine(id, tk, done), done);
    }
    case 'add': return addSheet(el.dataset.kind || 'task');
    case 'lives': return livesSheet();
    case 'settings': return settingsSheet();
    case 'checkin': { const n = s.sleeps.find(x => x.id === id); return n && checkInSheet(n); }
    case 'manual-wake': { await actions.wakeNow(); bf.celebrate(); return; }
    case 'open-night': return id ? nightSheet(s.sleeps.find(x => x.id === id)) : null;
    case 'new-night': return nightSheet(null);
    case 'open-day': return daySheet(el.dataset.day);
    case 'pause': {
      const r = s.routines.find(x => x.id === id);
      await actions.patchRoutine(id, { paused: !r.paused });
      play(r.paused ? 'unpause' : 'pause');
      return toast(r.paused ? 'Resumed' : 'Paused · history kept', { icon: r.paused ? 'play' : 'pause' });
    }
    case 'snooze': return snoozeSheet(s.routines.find(x => x.id === id));
    case 'edit-routine': return addSheet('routine', s.routines.find(x => x.id === id));
  }
});

/** Flip the row in place with a press animation; the server catches up in the background. */
async function tick(btn, save, done = true) {
  const row = btn.closest('.check-row');
  const wasCounting = L.computeLives(store.state).today.counts;
  row.classList.toggle('done', done);
  btn.setAttribute('aria-pressed', done);
  row.classList.remove('just', 'unjust'); void row.offsetWidth;
  row.classList.add(done ? 'just' : 'unjust');
  play(done ? 'confirm' : 'clicked_out');
  if (done) sparkle(row.querySelector('.tick'));
  try { await save(); }
  catch (e) { row.classList.toggle('done', !done); btn.setAttribute('aria-pressed', !done); return toast(e.message, { icon: 'x' }); }
  // Photo badge appears without a re-render.
  if (done && row) {
    const id = row.dataset.id, s = store.state, tk = L.todayKey();
    const sent = s.tasks.find(t => t.id === id)?.proofPath || s.routines.find(r => r.id === id)?.proofs?.[tk];
    if (sent && !row.querySelector('[data-act=view-proof]')) {
      row.querySelector('.check .proof-badge')?.remove();
      row.insertAdjacentHTML('beforeend', V.viewBtn(sent, row.querySelector('.t')?.textContent || ''));
    }
  } else row?.querySelector('[data-act=view-proof]')?.remove();
  if (done && !wasCounting && L.computeLives(store.state).today.counts) bf.celebrate();
  const pr = V.progress(store.state);
  if (done && pr.total && pr.done === pr.total) setTimeout(() => play('success'), 350); // everything due today is done
}

/** Ask for a photo, downscale it on the device, encrypt it to the guide's key and upload it.
 *  The preview lives only in this sheet's memory; nothing is stored on the phone. */
async function viewProof(path, title) {
  const blob = await getPhoto(path);
  const url = blob && URL.createObjectURL(blob);
  sheet(`<h2 class="sheet-title">${esc(title)}</h2>
    ${url ? `<img class="proof-view" src="${url}" alt="Your photo for ${esc(title)}">
      <p class="soft tiny center">Only on this phone. Absar can see it too.</p>`
    : `<p class="soft center">This photo was sent from another device, so it isn't saved here. Absar still has it.</p>`}
    <div class="sheet-actions"><button class="pill-btn solid grow" data-close data-sound="menu_close">Close</button></div>`,
  { onMount: (p) => { const img = qs('.proof-view', p); if (img) img.onload = () => URL.revokeObjectURL(url); } });
}

function proofSheet(title, onDone) {
  sheet(`
    <h2 class="sheet-title">${icon('check', 18)} Photo for “${esc(title)}”</h2>
    <p class="soft center">A quick picture to mark it done. It’s sealed so only Absar can open it — it isn’t kept on this phone.</p>
    <label class="proof-drop glass">
      <input type="file" accept="image/*" capture="environment" hidden>
      <img alt="" hidden><span class="proof-cta">${icon('plus', 22)}<b>Take or choose a photo</b></span>
    </label>
    <div class="sheet-actions"><button class="pill-btn ghost" data-close>Not now</button><button class="pill-btn solid grow" data-save data-sound="none" disabled>Mark done</button></div>`, {
    onMount(p, close) {
      let bytes = null, preview = null;
      const input = qs('input', p), img = qs('img', p), save = qs('[data-save]', p);
      input.onchange = async () => {
        const f = input.files[0]; if (!f) return;
        const blob = await shrink(f, 1200);
        bytes = new Uint8Array(await blob.arrayBuffer());
        if (preview) URL.revokeObjectURL(preview);
        preview = URL.createObjectURL(blob);
        img.src = preview; img.hidden = false; qs('.proof-cta', p).hidden = true; save.disabled = false;
        input.value = '';
      };
      save.onclick = async () => {
        save.disabled = true; save.textContent = 'Sealing…';
        try { const path = await actions.uploadProof(bytes); URL.revokeObjectURL(preview); img.removeAttribute('src'); close(); onDone(path); }
        catch (e) { save.disabled = false; save.textContent = 'Try again'; toast(e.message || 'Couldn’t send the photo', { icon: 'x' }); }
      };
    },
  });
}

function shrink(file, max) {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(img.src);
      c.toBlob(b => b ? res(b) : rej(new Error('Could not read photo')), 'image/jpeg', 0.82); // re-encoding also strips location metadata
    };
    img.onerror = () => rej(new Error('Could not read photo')); img.src = URL.createObjectURL(file);
  });
}

// ---------- Sheets ----------
// A horizontal strip of the next 30 days, starting today.
function dateSlider(selected, name = 'date') {
  const days = Array.from({ length: 30 }, (_, i) => L.addDays(new Date(), i));
  return `<div class="date-slider" data-slider="${name}" role="listbox" aria-label="Pick a day">
    ${days.map((d, i) => { const k = L.key(d); return `<button type="button" class="ds-day ${k === selected ? 'on' : ''}" data-day="${k}" role="option" aria-selected="${k === selected}">
      <span class="ds-w">${i === 0 ? 'Today' : i === 1 ? 'Tmrw' : L.fmtDay(d, { weekday: 'short' })}</span><span class="ds-n">${d.getDate()}</span><span class="ds-m">${L.fmtDay(d, { month: 'short' })}</span></button>`; }).join('')}
  </div>`;
}
function wireSlider(root, onPick) {
  const strip = qs('.date-slider', root);
  strip.addEventListener('click', e => {
    const b = e.target.closest('.ds-day'); if (!b) return;
    qsa('.ds-day', strip).forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-selected', x === b); });
    b.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
    onPick(b.dataset.day);
  });
}

function addSheet(kind, existing) {
  if (kind === 'routine') return routineWizard(existing);
  let pick = L.todayKey(), mode = 'day'; // 'day' | 'week' | 'none' | 'custom'
  sheet(`
    <div class="seg" role="tablist">
      <button class="seg-b on" data-k="task">To-do</button>
      <button class="seg-b" data-k="routine">Routine</button>
    </div>
    <h2 class="sheet-title">Something small</h2>
    <form class="form" autocomplete="off">
      <input class="field" name="title" placeholder="e.g. Text mum back" autofocus required maxlength="120">
      <p class="label">When</p>
      ${dateSlider(pick)}
      <div class="chips wrap">
        <button type="button" class="chip" data-due="week">This week</button>
        <button type="button" class="chip" data-due="none">Whenever</button>
        <button type="button" class="chip" data-due="custom">Pick…</button>
      </div>
      <input class="field" type="date" name="custom" min="${L.todayKey()}" hidden>
      <label class="time-row" data-timerow><span>Time <small>(optional — otherwise 11:59 pm)</small></span><input class="field sm wide-t" type="time" name="time"></label>
      <label class="toggle-row"><span>${icon('check', 16)} Needs a photo to finish</span><input type="checkbox" name="proof"><i class="sw"></i></label>
      <div class="sheet-actions"><button class="pill-btn solid grow" type="submit">Add</button></div>
    </form>`, {
    onMount(p, close) {
      const chips = qsa('[data-due]', p);
      wireSlider(p, k => { pick = k; mode = 'day'; chips.forEach(c => c.classList.remove('on')); qs('[name=custom]', p).hidden = true; });
      p.addEventListener('click', ev => {
        const b = ev.target.closest('button'); if (!b) return;
        if (b.dataset.k === 'routine') { close(); setTimeout(() => routineWizard(), 250); }
        if (b.dataset.due) {
          mode = b.dataset.due;
          chips.forEach(c => c.classList.toggle('on', c === b));
          qsa('.ds-day', p).forEach(x => x.classList.remove('on'));
          qs('[name=custom]', p).hidden = mode !== 'custom';
          qs('[data-timerow]', p).hidden = mode === 'none';
        }
      });
      qs('form', p).onsubmit = async ev => {
        ev.preventDefault();
        const title = qs('[name=title]', p).value.trim(); if (!title) return;
        const time = qs('[name=time]', p).value;
        let day = null;
        if (mode === 'day') day = pick;
        if (mode === 'week') day = L.key(L.addDays(new Date(), (7 - new Date().getDay()) % 7));
        if (mode === 'custom') day = qs('[name=custom]', p).value || null;
        let at = day ? L.endOfDay(day) : null;
        if (at && time) { const [h, m] = time.split(':').map(Number); at.setHours(h, m, 0, 0); }
        const dueKind = !at ? 'none' : time ? 'time' : mode === 'week' ? 'week' : 'date';
        close();
        try { await actions.addTask({ title, due: at?.toISOString() || null, dueKind, proof: qs('[name=proof]', p).checked }); play('purchase'); toast('Added'); }
        catch (e) { toast(e.message, { icon: 'x' }); }
      };
    },
  });
}

/**
 * Routine creation as a short conversation with the butterfly: one question at a time,
 * answers as big tappable choices, a summary at the end. Also used for editing.
 */
function routineWizard(existing) {
  const a = existing ? { ...existing, days: [...(existing.days || [])] }
    : { title: '', freq: null, days: [], dom: new Date().getDate(), dueTime: null, proof: null, startDate: L.todayKey() };
  const ORD = (n) => n + (n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th');
  const TIMES = [['09:00', 'Morning', 'by 9 am'], ['13:00', 'Midday', 'by 1 pm'], ['19:00', 'Evening', 'by 7 pm'], ['23:59', 'Any time', 'before bed']];
  const steps = [
    { q: 'What would you like to make a habit of?', done: () => a.title, say: () => a.title,
      ui: () => `<form class="w-form"><input class="field" name="t" value="${esc(a.title)}" placeholder="e.g. Take meds" maxlength="120" autofocus><button class="pill-btn solid">Next</button></form>
        <div class="chips wrap">${['Take meds', 'Drink water', 'Step outside', 'Tidy one thing', 'Shower'].map(x => `<button class="chip" data-title="${x}">${x}</button>`).join('')}</div>` },
    { q: () => `How often should “${esc(a.title)}” happen?`, done: () => a.freq, say: () => ({ daily: 'Every day', weekly: 'On certain days of the week', monthly: 'Once a month' }[a.freq]),
      ui: () => `<div class="w-opts">
        <button class="w-opt ${a.freq === 'daily' ? 'on' : ''}" data-freq="daily"><b>Every day</b><small>Shows up daily</small></button>
        <button class="w-opt ${a.freq === 'weekly' ? 'on' : ''}" data-freq="weekly"><b>Some days of the week</b><small>e.g. Mon, Wed, Fri</small></button>
        <button class="w-opt ${a.freq === 'monthly' ? 'on' : ''}" data-freq="monthly"><b>Once a month</b><small>On a date you pick</small></button></div>` },
    { skip: () => a.freq === 'daily', q: () => a.freq === 'weekly' ? 'Which days?' : 'Which day of the month?',
      done: () => a.freq === 'weekly' ? a.days.length : a.dom,
      say: () => a.freq === 'weekly' ? (a.days.length === 5 && !a.days.includes(0) && !a.days.includes(6) ? 'Weekdays' : a.days.slice().sort().map(i => L.DOW[i]).join(', ')) : `The ${ORD(a.dom)}`,
      ui: () => a.freq === 'weekly'
        ? `<div class="chips wrap"><button class="chip" data-preset="1,2,3,4,5">Weekdays</button><button class="chip" data-preset="0,6">Weekends</button></div>
           <div class="weekdays">${L.DOW.map((d, i) => `<button class="wd ${a.days.includes(i) ? 'on' : ''}" data-wd="${i}" aria-label="${d}">${d.slice(0, 2)}</button>`).join('')}</div>
           <button class="pill-btn solid wide" data-next ${a.days.length ? '' : 'disabled'}>Next</button>`
        : `<div class="dom-slider">${Array.from({ length: 31 }, (_, i) => `<button class="dom-n ${a.dom === i + 1 ? 'on' : ''}" data-dom="${i + 1}">${i + 1}</button>`).join('')}</div>
           <p class="soft tiny center">Short months use their last day.</p>
           <button class="pill-btn solid wide" data-next data-sound="none">Next</button>` },
    { q: 'When should it be done by?', done: () => a.dueTime, say: () => (TIMES.find(t => t[0] === a.dueTime) || [0, L.fmtClock(a.dueTime)])[1],
      ui: () => `<div class="w-opts two">${TIMES.map(([v, l, s]) => `<button class="w-opt ${a.dueTime === v ? 'on' : ''}" data-time="${v}"><b>${l}</b><small>${s}</small></button>`).join('')}</div>
        <label class="w-custom">Or exactly <input class="field sm wide-t" type="time" name="tm" value="${a.dueTime && !TIMES.some(t => t[0] === a.dueTime) ? a.dueTime : ''}"></label>` },
    { q: 'Should finishing it need a photo?', done: () => a.proof != null, say: () => a.proof ? 'Yes, ask for a photo' : 'No photo needed',
      ui: () => `<div class="w-opts two"><button class="w-opt ${a.proof === false ? 'on' : ''}" data-proof="0"><b>No</b><small>Just tick it</small></button><button class="w-opt ${a.proof ? 'on' : ''}" data-proof="1"><b>Yes</b><small>Snap a quick photo</small></button></div>` },
    { q: 'When should it start?', done: () => a._startPicked || existing, say: () => a.startDate === L.todayKey() ? 'Today' : L.fmtDay(L.fromKey(a.startDate)),
      ui: () => `${dateSlider(a.startDate, 'start')}<button class="pill-btn solid wide" data-next data-sound="none">Next</button>` },
  ];

  sheet(`<div class="wizard">
      <div class="w-head">${butterflySVG({ size: 40, cls: 'float' })}<span>${existing ? 'Edit routine' : 'New routine'}</span></div>
      <div class="w-chat" aria-live="polite"></div>
      <div class="w-input"></div>
    </div>`, {
    cls: 'wizard-sheet',
    onMount(p, close) {
      const chat = qs('.w-chat', p), input = qs('.w-input', p);
      let i = 0;
      const active = () => steps.filter(st => !st.skip?.());
      const qText = (st) => typeof st.q === 'function' ? st.q() : st.q;

      const draw = () => {
        const list = active();
        // Transcript: answered questions so far, each answer tappable to go back.
        chat.innerHTML = list.slice(0, i).map((st, j) => `<div class="msg bot">${qText(st)}</div><button class="msg me" data-back="${j}">${esc(st.say())}</button>`).join('')
          + (i < list.length ? `<div class="msg bot new">${qText(list[i])}</div>` : `<div class="msg bot new">Here it is. Look right?</div>`);
        if (i < list.length) input.innerHTML = list[i].ui();
        else input.innerHTML = `<div class="w-summary glass"><p class="t">${esc(a.title)}</p><p class="s">${L.describeRoutine(a)} · by ${L.fmtClock(a.dueTime)}${a.proof ? ' · photo' : ''}</p></div>
          <div class="sheet-actions">${existing ? `<button class="pill-btn ghost danger" data-del data-sound="none">${icon('trash', 16)}</button>` : ''}<button class="pill-btn solid grow" data-create data-sound="none">${existing ? 'Save' : 'Create routine'}</button></div>`;
        input.classList.remove('swap'); void input.offsetWidth; input.classList.add('swap');
        play('highlight');
        chat.scrollTop = chat.scrollHeight;
        if (list[i]?.ui && i === 0) setTimeout(() => qs('[name=t]', input)?.focus(), 350);
        if (qs('.date-slider', input)) { wireSlider(input, k => { a.startDate = k; }); qs('.ds-day.on', input)?.scrollIntoView({ inline: 'center', block: 'nearest' }); }
        qs('.dom-n.on', input)?.scrollIntoView({ inline: 'center', block: 'nearest' });
      };
      const next = () => { i++; draw(); };

      p.addEventListener('submit', e => { e.preventDefault(); const v = qs('[name=t]', p)?.value.trim(); if (v) { a.title = v; next(); } });
      p.addEventListener('change', e => { if (e.target.name === 'tm' && e.target.value) { a.dueTime = e.target.value; next(); } });
      p.addEventListener('click', async e => {
        const b = e.target.closest('button'); if (!b) return;
        const d = b.dataset;
        if (d.back != null) { i = +d.back; return draw(); }
        if (d.title) { a.title = d.title; return next(); }
        if (d.freq) { a.freq = d.freq; if (a.freq === 'weekly' && !a.days.length) a.days = []; return next(); }
        if (d.preset) { a.days = d.preset.split(',').map(Number); qsa('.wd', input).forEach(w => w.classList.toggle('on', a.days.includes(+w.dataset.wd))); qs('[data-next]', input).disabled = false; return; }
        if (d.wd) { const n = +d.wd; a.days = a.days.includes(n) ? a.days.filter(x => x !== n) : [...a.days, n]; b.classList.toggle('on'); qs('[data-next]', input).disabled = !a.days.length; return; }
        if (d.dom) { a.dom = +d.dom; qsa('.dom-n', input).forEach(x => x.classList.toggle('on', x === b)); return; }
        if (d.time) { a.dueTime = d.time; return next(); }
        if (d.proof) { a.proof = d.proof === '1'; return next(); }
        if ('next' in d) { if (qs('.date-slider', input)) a._startPicked = true; return next(); }
        if ('del' in d) { close(); await actions.deleteRoutine(existing.id); play('sell'); return toast('Removed', { icon: 'trash' }); }
        if ('create' in d) {
          const body = { title: a.title, freq: a.freq, days: a.days, dom: a.dom, dueTime: a.dueTime, proof: a.proof, startDate: a.startDate };
          close();
          try {
            if (existing) { await actions.patchRoutine(existing.id, body); play('confirm'); toast('Saved'); }
            else { await actions.addRoutine(body); play('purchase'); toast('Routine added', { icon: 'loop' }); }
          } catch (err) { toast(err.message, { icon: 'x' }); }
        }
      });
      if (existing) i = active().length; // jump to the summary; tap any answer to change it
      draw();
    },
  });
}

function livesSheet() {
  const s = store.state, lv = L.computeLives(s);
  const lost = lv.events.filter(e => e.kind === 'lost').length;
  const msg = lv.lives === 3 ? 'All three are glowing.'
    : lv.lives === 0 ? 'Your lights are resting. Nothing is locked, nothing is lost — and three good days bring one back.'
    : `Just ${lv.toRestore} more good ${lv.toRestore === 1 ? 'day' : 'days'} in a row to relight one.`;
  sheet(`
    <div class="lives-hero">
      <div class="bf-guide">${butterflySVG({ size: 64, cls: 'float' })}</div>
      ${V.livesTokens(lv, { big: true })}
      <p class="lead">${msg}</p>
    </div>
    <ul class="rules">
      <li>${icon('heart', 18)}<span><b>Three hearts</b> each month. One fades on a day when ${[lv.rules.missed && 'something due that day isn’t done in time', lv.rules.lateSleep && `you fall asleep after ${L.fmtHour(lv.rules.lateHour)}`].filter(Boolean).join(', or ') || 'nothing — hearts are resting'}. Never below zero, and nothing is ever locked.</span></li>
      <li>${icon('bolt', 18)}<span><b>Three good days</b> in a row bring one back.</span></li>
      <li>${icon('moon', 18)}<span><b>Rest days</b>: ${lv.restLeft} of 2 left this month. Mark one, even afterwards, and that day is simply skipped.</span></li>
      <li>${icon('loop', 18)}<span><b>Fresh start</b> on the 1st of every month.</span></li>
    </ul>
    <p class="soft center">${lost ? `${lost} harder ${lost === 1 ? 'day' : 'days'} this month. They happen.` : 'No hearts lost this month.'} Current streak: ${lv.streak}.</p>
    <div class="sheet-actions">
      ${!lv.today.counts ? `<button class="pill-btn ghost grow" data-rest-today data-sound="none" ${lv.restLeft || lv.today.rest ? '' : 'disabled'}>${icon('moon', 16)} ${lv.today.rest ? 'Undo rest day' : 'Make today a rest day'}</button>` : ''}
      <button class="pill-btn solid grow" data-close>Okay</button>
    </div>`, {
    onMount(p, close) {
      qs('[data-rest-today]', p)?.addEventListener('click', async () => { await actions.toggleRest(L.todayKey()); close(); play(store.state.restDays.includes(L.todayKey()) ? 'pause' : 'unpause'); toast('Rest day. Be soft with yourself.', { icon: 'moon' }); });
    },
  });
}

const toLocalInput = (iso) => { if (!iso) return ''; const d = new Date(iso); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); };

function nightSheet(n) {
  sheet(`
    <h2 class="sheet-title">${n ? 'Night of ' + L.fmtDay(n.sleepAt || L.addDays(n.wakeAt, -1), { weekday: 'long', month: 'short', day: 'numeric' }) : 'Add a night'}</h2>
    ${n ? `<p class="big-num center">${L.fmtDur(L.nightMinutes(n))}</p>` : ''}
    ${n?.checkedInAt ? nightSummary(n) : L.brokenSleep(n) ? `<div class="night-summary glass">${alarmRows(n)}</div>` : ''}
    ${n ? `<button type="button" class="pill-btn ghost wide" data-ci>${n.checkedInAt ? 'Change check-in' : 'How did you sleep?'}</button>` : ''}
    <form class="form">
      <label class="label">${icon('moon', 14)} Fell asleep</label>
      <input class="field" type="datetime-local" name="sleepAt" value="${toLocalInput(n?.sleepAt)}">
      <label class="label">${icon('sun', 14)} Woke up</label>
      <input class="field" type="datetime-local" name="wakeAt" value="${toLocalInput(n?.wakeAt)}">
      <p class="soft tiny">Something missing? Fill it in here — or don’t. Gaps are fine.</p>
      <div class="sheet-actions">
        ${n ? `<button type="button" class="pill-btn ghost danger" data-del>${icon('trash', 16)}</button>` : ''}
        <button class="pill-btn solid grow" type="submit">Save</button>
      </div>
    </form>`, {
    onMount(p, close) {
      qs('[data-ci]', p)?.addEventListener('click', () => { close(); setTimeout(() => checkInSheet(n), 300); });
      qs('[data-del]', p)?.addEventListener('click', () => { actions.deleteSleep(n.id); close(); play('sell'); toast('Removed', { icon: 'trash' }); });
      qs('form', p).onsubmit = async ev => {
        ev.preventDefault();
        const v = (k) => { const x = qs(`[name=${k}]`, p).value; return x ? new Date(x).toISOString() : null; };
        const body = { sleepAt: v('sleepAt'), wakeAt: v('wakeAt') };
        if (!body.sleepAt && !body.wakeAt) return;
        if (n) body.id = n.id;
        close(); await actions.saveSleep(body); play('confirm'); toast('Saved');
      };
    },
  });
}

function daySheet(dk) {
  const s = store.state, a = L.dayAnchors(s, dk), lv = L.computeLives(s);
  const n = L.nightFor(s, dk);
  const isPast = dk < L.todayKey();
  const tasks = s.tasks.filter(t => t.doneAt && L.key(t.doneAt) === dk);
  const rts = s.routines.filter(r => r.log?.[dk]);
  sheet(`
    <h2 class="sheet-title">${L.fmtDay(L.fromKey(dk), { weekday: 'long', month: 'long', day: 'numeric' })}</h2>
    <div class="day-facts">
      <div class="fact glass">${icon('moon', 16)}<span>${n ? L.fmtTime(n.sleepAt) : '—'}</span></div>
      <div class="fact glass">${icon('sun', 16)}<span>${n ? L.fmtTime(n.wakeAt) : '—'}</span></div>
      <div class="fact glass">${icon('check', 16)}<span>${a.done} done</span></div>
    </div>
    ${tasks.length + rts.length ? `<ul class="done-list">${[...tasks.map(t => t.title), ...rts.map(r => r.title)].map(t => `<li>${icon('check', 14)} ${esc(t)}</li>`).join('')}</ul>` : ''}
    <p class="soft center">${a.rest ? 'A rest day.' : a.counts ? 'This day counted.' : isPast ? 'A quiet day. That’s okay.' : 'Still unfolding.'}</p>
    <div class="sheet-actions">
      ${n ? `<button class="pill-btn ghost grow" data-night>${icon('edit', 16)} Edit night</button>` : `<button class="pill-btn ghost grow" data-night>${icon('plus', 16)} Add night</button>`}
      ${!a.counts ? `<button class="pill-btn ghost grow" data-rest data-sound="none" ${lv.restLeft || a.rest ? '' : 'disabled'}>${icon('moon', 16)} ${a.rest ? 'Undo rest' : 'Rest day'}</button>` : ''}
    </div>`, {
    onMount(p, close) {
      qs('[data-night]', p).onclick = () => { close(); setTimeout(() => nightSheet(n || null), 200); };
      qs('[data-rest]', p)?.addEventListener('click', async () => { await actions.toggleRest(dk); close(); play(a.rest ? 'unpause' : 'pause'); toast(a.rest ? 'Rest day removed' : 'Marked as rest. That day is skipped.', { icon: 'moon' }); });
    },
  });
}

function snoozeSheet(r) {
  const opts = [['1', 'Tomorrow'], ['3', '3 days'], ['7', 'A week'], ['14', 'Two weeks']];
  sheet(`<h2 class="sheet-title">Snooze “${esc(r.title)}”</h2>
    <p class="soft center">It just won’t show up for a bit. History stays.</p>
    <div class="stack">${opts.map(([d, l]) => `<button class="pill-btn ghost wide" data-d="${d}">${l}</button>`).join('')}
    ${r.snoozeUntil ? '<button class="pill-btn solid wide" data-d="0">Wake it up now</button>' : ''}</div>`, {
    onMount(p, close) {
      p.addEventListener('click', async ev => {
        const b = ev.target.closest('[data-d]'); if (!b) return;
        const d = +b.dataset.d;
        close();
        await actions.patchRoutine(r.id, { snoozeUntil: d ? L.key(L.addDays(new Date(), d - 1)) : null });
        play(d ? 'pause' : 'unpause');
        toast(d ? 'Snoozed' : 'Back on', { icon: 'snooze' });
      });
    },
  });
}

function settingsSheet() {
  const st = store.state.settings;
  const seg = (name, val, opts) => `<div class="seg" data-setting="${name}">${opts.map(([v, l]) => `<button class="seg-b ${val === v ? 'on' : ''}" data-v="${v}">${l}</button>`).join('')}</div>`;
  sheet(`
    <h2 class="sheet-title">Settings</h2>
    <div class="form">
      <p class="label">Your name <small>(optional)</small></p>
      <input class="field" name="name" value="${esc(st.name)}" placeholder="What should we call you?">
      <p class="label">Light</p>
      ${seg('theme', st.theme === 'dusk' ? 'dusk' : 'dawn', [['dawn', 'Light'], ['dusk', 'Dusk · low glare']])}
      <p class="label">Butterfly</p>
      ${seg('butterfly', st.butterfly, [['full', 'Guide me'], ['quiet', 'Quiet'], ['still', 'Still']])}
      <p class="soft tiny">Quiet: only important moments. Still: no movement, no hints.</p>
      <label class="toggle-row"><span>Reduce motion</span><input type="checkbox" name="reduceMotion" ${st.reduceMotion ? 'checked' : ''}><i class="sw"></i></label>
      <label class="toggle-row"><span>Sounds</span><input type="checkbox" name="sound" ${st.sound !== false ? 'checked' : ''}><i class="sw"></i></label>
      <label class="vol-row"><span>Volume</span><input type="range" name="volume" min="0" max="1" step="0.05" value="${st.volume ?? 0.6}"></label>
      <p class="label">Reminders</p>
      <button class="pill-btn ghost wide" data-notify ${push.status() === 'granted' ? 'disabled' : ''}>${push.status() === 'granted' ? 'Reminders are on' : 'Turn on reminders'}</button>
      <p class="soft tiny">A gentle nudge 24 hours and 2 hours before anything is due. On iPhone, add this app to your Home Screen first (Share › Add to Home Screen).</p>
      <div class="sheet-actions">
        <button class="pill-btn ghost grow" data-intro>Replay intro</button>
        <button class="pill-btn ghost grow" data-signout data-sound="none">Sign out</button>
      </div>
    </div>`, {
    onMount(p, close) {
      p.addEventListener('click', ev => {
        const b = ev.target.closest('.seg-b'); if (!b) return;
        const wrap = b.closest('[data-setting]');
        qsa('.seg-b', wrap).forEach(x => x.classList.toggle('on', x === b));
        actions.settings({ [wrap.dataset.setting]: b.dataset.v });
      });
      qs('[name=reduceMotion]', p).onchange = e => actions.settings({ reduceMotion: e.target.checked });
      qs('[name=sound]', p).onchange = e => { actions.settings({ sound: e.target.checked }); play('clicked_in'); };
      qs('[name=volume]', p).onchange = e => { actions.settings({ volume: +e.target.value }); play('button_pressed'); };
      qs('[name=name]', p).onchange = e => actions.settings({ name: e.target.value.trim().slice(0, 40) });
      qs('[data-intro]', p).onclick = () => { close(); setTimeout(onboarding, 300); };
      qs('[data-notify]', p).onclick = async (e) => {
        try { await push.enable(store.uid); e.target.textContent = 'Reminders are on'; e.target.disabled = true; toast('Reminders on', { icon: 'check' }); }
        catch (err) { toast(err.message, { icon: 'x' }); }
      };
      qs('[data-signout]', p).onclick = async () => { play('lock'); await auth.signOut(); setTimeout(() => location.reload(), 300); };
    },
  });
}

// ---------- Morning check-in ----------
const DREAMS = { nightmare: 'A nightmare', neutral: 'A neutral dream', good: 'A good dream' };
const SLEEP_WORDS = ['', 'Rough', 'Not great', 'Okay', 'Good', 'Great'];
const PAIN_WORDS = ['', 'A little', 'Mild', 'Moderate', 'Strong', 'Severe'];

/** The night they've just woken from: ended today, or still open and started 3+ hours ago. */
function nightToCheckIn(s) {
  const tk = L.todayKey();
  const ended = [...s.sleeps].reverse().find(n => n.wakeAt && L.key(n.wakeAt) === tk);
  if (ended) return ended;
  return [...s.sleeps].reverse().find(n => n.sleepAt && !n.wakeAt && Date.now() - new Date(n.sleepAt) > 3 * 3600e3 && Date.now() - new Date(n.sleepAt) < 20 * 3600e3);
}

function maybeCheckIn() {
  const s = store.state, n = nightToCheckIn(s);
  if (!n || n.checkedInAt || localStorage.getItem('gw-checkin-later-' + L.todayKey())) return;
  checkInSheet(n);
}

const scale = (name, val, words, icn) => `<div class="scale" data-scale="${name}">${[1, 2, 3, 4, 5].map(v =>
  `<button class="scale-b ${val === v ? 'on' : ''}" data-v="${v}" aria-label="${v} of 5 — ${words[v]}"><span class="scale-ic">${icn(v)}</span><small>${words[v]}</small></button>`).join('')}</div>`;
const moonIc = (v) => `<svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z" fill="currentColor" opacity="${0.3 + v * 0.14}"/></svg>`;
const dotIc = (v) => `<span class="pain-dot" style="--p:${v}"></span>`;

function alarmRows(n) {
  const b = L.brokenSleep(n);
  if (!b) return '';
  return `<div class="ns-row broken"><span>${icon('bell', 16)} Alarms</span><b>${b.starts} · ${b.snoozes} snoozed</b></div>
    <div class="ns-row broken"><span>Broken sleep</span><b>${L.fmtDur(b.brokenMin)}</b></div>
    <p class="ns-note">From the first alarm at ${L.fmtTime(b.firstAlarm)} until you got up at ${L.fmtTime(n.wakeAt)}, sleep kept being cut short. One alarm at ${L.fmtTime(n.wakeAt)} would have kept it in one piece.</p>`;
}

function nightSummary(n) {
  return `<div class="night-summary glass">
    <div class="ns-row"><span>${icon('moon', 16)} Fell asleep</span><b>${L.fmtTime(n.sleepAt)}</b></div>
    <div class="ns-row"><span>${icon('sun', 16)} Woke up</span><b>${L.fmtTime(n.wakeAt)}</b></div>
    <div class="ns-row"><span>Total</span><b>${L.fmtDur(L.nightMinutes(n))}</b></div>
    ${alarmRows(n)}
    <div class="ns-row"><span>Sleep</span><b>${n.quality ? `${n.quality}/5 · ${SLEEP_WORDS[n.quality]}` : '—'}</b></div>
    <div class="ns-row"><span>Dreams</span><b>${n.dream ? DREAMS[n.dream] : '—'}</b></div>
    <div class="ns-row"><span>Pain</span><b>${n.pain == null ? '—' : n.pain ? `Yes · ${n.painLevel}/5` : 'None'}</b></div>
  </div>`;
}

function checkInSheet(night) {
  const a = { quality: night.quality, dream: night.dream, pain: night.pain, painLevel: night.painLevel };
  const steps = [
    { q: 'Good morning. How did you sleep?', ui: () => scale('quality', a.quality, SLEEP_WORDS, moonIc) },
    { q: 'Any dreams you remember?', ui: () => `<div class="w-opts">${Object.entries(DREAMS).map(([k, l]) => `<button class="w-opt ${a.dream === k ? 'on' : ''}" data-dream="${k}"><b>${l}</b></button>`).join('')}</div>` },
    { q: 'Were you in any pain?', ui: () => `<div class="w-opts two"><button class="w-opt ${a.pain === false ? 'on' : ''}" data-pain="0"><b>No</b></button><button class="w-opt ${a.pain ? 'on' : ''}" data-pain="1"><b>Yes</b></button></div>` },
    { q: 'How strong was the pain?', skip: () => !a.pain, ui: () => scale('painLevel', a.painLevel, PAIN_WORDS, dotIc) },
  ];
  sheet(`<div class="checkin">
      <div class="w-head">${butterflySVG({ size: 40, cls: 'float' })}<span>Morning check-in</span></div>
      <h2 class="sheet-title ci-q"></h2>
      <div class="ci-body"></div>
      <div class="pager"></div>
      <div class="sheet-actions ci-actions"></div>
    </div>`, {
    cls: 'checkin-sheet',
    onMount(p, close) {
      let i = 0, saved = false;
      const active = () => steps.filter(st => !st.skip?.());
      const draw = () => {
        const list = active(), body = qs('.ci-body', p), box = qs('.checkin', p);
        box.classList.remove('swap'); void box.offsetWidth; box.classList.add('swap');
        if (saved) {
          const n = store.state.sleeps.find(x => x.id === night.id) || night;
          qs('.ci-q', p).textContent = 'Your night';
          body.innerHTML = nightSummary(n);
          qs('.pager', p).innerHTML = '';
          qs('.ci-actions', p).innerHTML = '<button class="pill-btn solid grow" data-close data-sound="menu_close">Done</button>';
          return;
        }
        qs('.ci-q', p).textContent = list[i].q;
        body.innerHTML = list[i].ui();
        qs('.pager', p).innerHTML = list.map((_, j) => `<i class="${j === i ? 'on' : ''}"></i>`).join('');
        qs('.ci-actions', p).innerHTML = i === 0
          ? '<button class="pill-btn ghost grow" data-later data-sound="cancel">Later</button>'
          : '<button class="pill-btn ghost grow" data-back data-sound="clicked_out">Back</button>';
        play('highlight');
      };
      const next = async () => {
        if (i < active().length - 1) { i++; return draw(); }
        try { await actions.saveCheckin(night.id, a); await store.refresh('checkin'); saved = true; play('confirm'); draw(); }
        catch (e) { toast(e.message, { icon: 'x' }); }
      };
      p.addEventListener('click', e => {
        const b = e.target.closest('button'); if (!b) return;
        const sc = b.closest('[data-scale]');
        if (sc) { a[sc.dataset.scale] = +b.dataset.v; qsa('.scale-b', sc).forEach(x => x.classList.toggle('on', x === b)); return setTimeout(next, 260); }
        if (b.dataset.dream) { a.dream = b.dataset.dream; b.classList.add('on'); return setTimeout(next, 200); }
        if (b.dataset.pain) { a.pain = b.dataset.pain === '1'; if (!a.pain) a.painLevel = null; b.classList.add('on'); return setTimeout(next, 200); }
        if ('back' in b.dataset) { i = Math.max(0, i - 1); return draw(); }
        if ('later' in b.dataset) { localStorage.setItem('gw-checkin-later-' + L.todayKey(), '1'); close(); }
      });
      draw();
    },
  });
}

function onboarding() {
  const steps = [
    ['Hi. I’m here to keep things light.', 'This app asks very little of you. I’ll stay quiet unless something matters.'],
    ['Small and steady', 'Do what’s due each day. Your hearts show how the month is going — gently.'],
    ['Three hearts', 'You get three each month. A missed day fades one; three good days bring one back. Nothing ever locks.'],
    ['Rest is allowed', 'Two rest days a month, even marked afterwards. And you can make me still in settings.'],
  ];
  let i = 0;
  sheet(`<div class="onboard">
      <div class="bf-guide big">${butterflySVG({ size: 110, cls: 'float' })}</div>
      <h2 class="sheet-title"></h2><p class="lead"></p>
      <div class="pager">${steps.map(() => '<i></i>').join('')}</div>
      <div class="sheet-actions"><button class="pill-btn ghost" data-skip data-sound="cancel">Skip</button><button class="pill-btn solid grow" data-next data-sound="highlight">Next</button></div>
    </div>`, {
    cls: 'onboard-sheet',
    onMount(p, close) {
      const show = () => {
        const box = qs('.onboard', p); box.classList.remove('swap'); void box.offsetWidth; box.classList.add('swap');
        qs('.sheet-title', p).textContent = steps[i][0];
        qs('.lead', p).textContent = steps[i][1];
        qsa('.pager i', p).forEach((d, j) => d.classList.toggle('on', j === i));
        qs('[data-next]', p).textContent = i === steps.length - 1 ? 'Let’s begin' : 'Next';
      };
      const finish = () => { close(); actions.settings({ onboarded: true }); setTimeout(maybeCheckIn, 700); };
      qs('[data-next]', p).onclick = () => (++i < steps.length ? show() : finish());
      qs('[data-skip]', p).onclick = finish;
      show();
    },
  });
}

// ---------- Login ----------
function loginScreen(msg = '') {
  document.body.classList.add('signed-out');
  bf.hide(true);
  main.innerHTML = `<section class="login">
    <div class="login-mark">${butterflySVG({ size: 120, cls: 'float' })}</div>
    <h1 class="home-title login-title"><span>Welcome</span><span>back</span></h1>
    <form class="login-card glass" autocomplete="on">
      ${DEMO ? '<p class="demo-note">Demo mode — any email and password work, and data stays in this browser.</p>' : ''}
      <label class="label" for="em">Email</label>
      <input class="field" id="em" name="email" type="email" autocomplete="username" required>
      <label class="label" for="pw">Password</label>
      <input class="field" id="pw" name="password" type="password" autocomplete="current-password" required minlength="${DEMO ? 1 : 10}">
      <p class="login-err" role="alert" ${msg ? '' : 'hidden'}>${esc(msg)}</p>
      <button class="pill-btn solid wide">Sign in</button>
    </form>
  </section>`;
  let fails = 0;
  qs('.login-card').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target, btn = qs('button', f), err = qs('.login-err', f);
    btn.disabled = true; err.hidden = true;
    try {
      await auth.signIn(f.email.value.trim(), f.password.value, 'user');
      f.password.value = '';
      document.body.classList.remove('signed-out');
      play('unlock');
      await start();
    } catch (ex) {
      console.error(ex);
      fails++;
      err.textContent = /invalid login/i.test(ex?.message || '') ? 'Wrong email or password.' : 'That didn’t work: ' + (ex?.message || 'unknown error'); err.hidden = false;
      // Slow down repeated guesses (the server also rate-limits).
      await new Promise(r => setTimeout(r, Math.min(30000, 600 * 2 ** fails)));
      btn.disabled = false;
    }
  };
}

// ---------- Boot ----------
async function start() {
  const session = await auth.session();
  if (!session) return loginScreen();
  store.uid = session.user.id;
  try { await store.refresh('boot'); }
  catch (e) { console.error(e); await auth.signOut().catch(() => {}); return loginScreen('Signed in, but couldn’t load data: ' + (e?.message || 'check your connection')); }
  if (store.state.profile?.role === 'admin' || store.state.userId !== store.uid) { location.replace('admin.html'); return; }
  bf.hide(false);
  actions.syncTimeZone();
  push.register().catch(() => {});
  realtime(() => store.refresh('poll'));
  if (!store.state.settings.onboarded) setTimeout(onboarding, 500);
  else setTimeout(maybeCheckIn, 900);
  setInterval(() => !document.hidden && !document.body.classList.contains('sheet-open') && store.refresh('poll'), 60000);
  document.addEventListener('visibilitychange', () => !document.hidden && store.refresh('poll'));
}

store.subscribe((_, hint) => render(hint));
bindClickSounds();
addEventListener('unhandledrejection', (e) => toast(e.reason?.message || 'Something went wrong', { icon: 'x' }));
start();
