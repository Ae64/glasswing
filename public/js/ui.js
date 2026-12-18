// Small UI toolkit: escaping, icons, sheets (bottom drawers), toasts, sparkles.
import { play, playDefault } from './sound.js';

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const P = {
  plus: '<path d="M12 5v14M5 12h14"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z"/>',
  home: '<path d="M4 11l8-6 8 6v8a1 1 0 0 1-1 1h-4v-5h-6v5H5a1 1 0 0 1-1-1Z"/>',
  history: '<rect x="4" y="5" width="16" height="15" rx="3"/><path d="M4 10h16M9 3v4M15 3v4"/>',
  loop: '<path d="M17 2l3 3-3 3"/><path d="M4 11V9a4 4 0 0 1 4-4h12M7 22l-3-3 3-3"/><path d="M20 13v2a4 4 0 0 1-4 4H4"/>',
  dots: '<circle cx="8" cy="8" r="1.3"/><circle cx="16" cy="8" r="1.3"/><circle cx="8" cy="16" r="1.3"/><circle cx="16" cy="16" r="1.3"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  pause: '<path d="M9 6v12M15 6v12"/>',
  play: '<path d="M8 5l11 7-11 7Z"/>',
  snooze: '<path d="M12 7v5l3 2"/><circle cx="12" cy="12" r="8"/>',
  trash: '<path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16Z"/>',
  bell: '<path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15Z"/><path d="M10 20a2 2 0 0 0 4 0"/>',
  chat: '<path d="M5 5h14v10H9l-4 4Z"/>',
  bolt: '<path d="M13 3L5 13h6l-1 8 8-10h-6Z"/>',
  heart: '<path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10Z"/>',
  chev: '<path d="M9 6l6 6-6 6"/>',
  back: '<path d="M15 6l-6 6 6 6"/>',
};
export const icon = (n, size = 20) => `<svg class="ic" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[n] || ''}</svg>`;

// ---------- Sheets ----------
const layer = () => document.getElementById('sheets');
let openCount = 0;

export function sheet(html, { onMount, cls = '' } = {}) {
  const wrap = document.createElement('div');
  wrap.className = 'sheet-wrap';
  wrap.innerHTML = `<div class="scrim"></div><section class="sheet glass ${cls}" role="dialog" aria-modal="true"><div class="grabber"></div>${html}</section>`;
  layer().appendChild(wrap);
  openCount++;
  document.body.classList.add('sheet-open');
  play('menu_open');
  requestAnimationFrame(() => wrap.classList.add('in'));
  const panel = wrap.querySelector('.sheet');
  const close = (how) => {
    if (wrap.classList.contains('out')) return;
    play(how === 'cancel' ? 'cancel' : 'menu_close');
    wrap.classList.add('out'); wrap.classList.remove('in');
    setTimeout(() => { wrap.remove(); if (--openCount <= 0) { openCount = 0; document.body.classList.remove('sheet-open'); } }, 380);
    removeEventListener('keydown', onKey);
  };
  const onKey = (e) => e.key === 'Escape' && close('cancel');
  addEventListener('keydown', onKey);
  wrap.querySelector('.scrim').onclick = () => close('cancel');
  panel.addEventListener('click', e => { if (e.target.closest('[data-close]')) close('cancel'); });

  // Drag the grabber down to dismiss.
  let y0 = null, dy = 0;
  const grab = panel.querySelector('.grabber');
  grab.addEventListener('pointerdown', e => { y0 = e.clientY; grab.setPointerCapture(e.pointerId); panel.style.transition = 'none'; });
  grab.addEventListener('pointermove', e => { if (y0 == null) return; dy = Math.max(0, e.clientY - y0); panel.style.transform = `translateY(${dy}px)`; });
  grab.addEventListener('pointerup', () => { panel.style.transition = ''; panel.style.transform = ''; if (dy > 90) close('cancel'); y0 = null; dy = 0; });

  onMount?.(panel, close);
  setTimeout(() => panel.querySelector('[autofocus]')?.focus({ preventScroll: true }), 300);
  return close;
}

// ---------- Toast ----------
export function toast(text, { icon: ic = 'check' } = {}) {
  if (ic === 'x') play('warning');
  const t = document.createElement('div');
  t.className = 'toast glass';
  t.innerHTML = `${icon(ic, 18)}<span>${esc(text)}</span>`;
  document.body.appendChild(t);
  requestAnimationFrame(() => t.classList.add('in'));
  setTimeout(() => { t.classList.remove('in'); setTimeout(() => t.remove(), 500); }, 2600);
}

// ---------- Soft sparkle on check-off ----------
export function sparkle(el) {
  if (!el || document.documentElement.dataset.motion === 'reduced' || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const r = el.getBoundingClientRect();
  for (let i = 0; i < 7; i++) {
    const s = document.createElement('i');
    s.className = 'spark';
    const a = (Math.PI * 2 * i) / 7 + Math.random() * 0.4;
    const d = 18 + Math.random() * 16;
    s.style.left = r.left + r.width / 2 + 'px';
    s.style.top = r.top + r.height / 2 + 'px';
    s.style.setProperty('--dx', Math.cos(a) * d + 'px');
    s.style.setProperty('--dy', Math.sin(a) * d - 10 + 'px');
    s.style.animationDelay = i * 18 + 'ms';
    document.body.appendChild(s);
    setTimeout(() => s.remove(), 1000);
  }
}

export const qs = (s, r = document) => r.querySelector(s);
export const qsa = (s, r = document) => [...r.querySelectorAll(s)];

// ---------- Default click sounds ----------
// Specific moments (ticks, adds, deletes, pauses…) play their own sound; everything else gets a light
// click. An element can choose its own with data-sound="name", or none with data-sound="none".
const PICK = '[data-tab], .chip, .ds-day, .wd, .dom-n, .seg-b, .w-opt, .day-dot, .msg.me, .admin-tabs button, select, input[type=checkbox]';
const PRESS = '.fab, .pill-btn, .icon-btn, .float-card, .night-row, .lives, .dev-btn, .proof-drop, .routine .r-main, .card[data-act]';
export function bindClickSounds(root = document) {
  root.addEventListener('click', (e) => {
    const t = e.target;
    const own = t.closest('[data-sound]');
    if (own) { if (own.dataset.sound !== 'none') play(own.dataset.sound); return; }
    if (t.closest('.check, [data-close], .bubble-x')) return;  // handled elsewhere
    if (t.closest('.lock-chip, .routine.locked')) return play('lock');
    if (t.closest(PICK)) return playDefault('clicked_in');
    if (t.closest(PRESS)) return playDefault('button_pressed');
  }, true);
}
