import { play } from './sound.js';
// The white butterfly: logo mark + quiet companion.
// Modes (settings.butterfly): 'full' (flies + hints), 'quiet' (perches, only essential hints), 'still' (no motion, no hints).

let uid = 0;
export function butterflySVG({ size = 48, cls = '' } = {}) {
  const g = `bfg${++uid}`, s = `bfs${uid}`;
  const upper = 'M50 40 C55 18 76 6 90 12 C99 17 94 34 79 41 C69 45 58 43 50 40 Z';
  const lower = 'M50 40 C60 43 74 49 76 61 C77 71 66 73 59 66 C53 59 51 50 50 40 Z';
  const veinU = 'M52 39 C62 30 72 22 84 17';
  const veinL = 'M52 42 C59 49 64 56 66 64';
  const wing = (side) => `
    <g class="wing wing-${side}">
      <g ${side === 'l' ? 'transform="translate(100 0) scale(-1 1)"' : ''}>
        <path d="${upper}" fill="url(#${g})" stroke="url(#${s})" stroke-width="1.1"/>
        <path d="${lower}" fill="url(#${g})" stroke="url(#${s})" stroke-width="1.1" opacity=".92"/>
        <path d="${veinU}" stroke="#fff" stroke-opacity=".55" stroke-width=".8" fill="none" stroke-linecap="round"/>
        <path d="${veinL}" stroke="#fff" stroke-opacity=".45" stroke-width=".7" fill="none" stroke-linecap="round"/>
        <circle cx="82" cy="20" r="2.2" fill="#fff" opacity=".85"/>
      </g>
    </g>`;
  return `<svg class="bf ${cls}" width="${size}" height="${size * 0.8}" viewBox="0 0 100 80" aria-hidden="true">
    <defs>
      <linearGradient id="${g}" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stop-color="#fff" stop-opacity=".97"/>
        <stop offset=".55" stop-color="#f4f2ff" stop-opacity=".78"/>
        <stop offset="1" stop-color="#e6f0ff" stop-opacity=".55"/>
      </linearGradient>
      <linearGradient id="${s}" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#fff" stop-opacity=".35"/>
      </linearGradient>
    </defs>
    ${wing('l')}${wing('r')}
    <ellipse cx="50" cy="42" rx="2.3" ry="12" fill="#fff"/>
    <path d="M49 31 C46 22 42 18 38 16 M51 31 C54 22 58 18 62 16" stroke="#fff" stroke-width="1.1" fill="none" stroke-linecap="round"/>
    <circle cx="38" cy="16" r="1.4" fill="#fff"/><circle cx="62" cy="16" r="1.4" fill="#fff"/>
  </svg>`;
}

export class Companion {
  constructor() {
    this.el = document.createElement('div');
    this.el.className = 'companion';
    this.el.innerHTML = `<div class="companion-body">${butterflySVG({ size: 46 })}</div>
      <div class="bubble glass" role="status" aria-live="polite"><p></p><button class="bubble-x" aria-label="Dismiss">×</button></div>`;
    document.body.appendChild(this.el);
    this.bubble = this.el.querySelector('.bubble');
    this.bubble.querySelector('.bubble-x').onclick = () => this.hush();
    this.el.querySelector('.companion-body').onclick = () => this.onTap?.();
    this.mode = 'full';
    this.pos = { x: innerWidth - 70, y: 90 };
    this.place(this.pos, false);
    this.anchor = null;
    addEventListener('resize', () => this.anchor && this.perch(this.anchor, false));
    // While scrolling, drift off instead of sticking to the screen edge; come back once the
    // anchor card settles in view again.
    let t;
    addEventListener('scroll', () => {
      if (!this.anchor) return;
      this.away(true);
      clearTimeout(t);
      t = setTimeout(() => { if (this.anchorVisible()) { this.away(false); this.perch(this.anchor, true); } }, 260);
    }, { passive: true, capture: true });
  }

  get calm() { return this.mode === 'still' || matchMedia('(prefers-reduced-motion: reduce)').matches || document.documentElement.dataset.motion === 'reduced'; }

  setMode(mode) {
    this.mode = mode;
    this.el.dataset.mode = mode;
    this.el.classList.toggle('calm', this.calm);
    if (mode === 'still') this.hush();
  }

  anchorVisible() {
    const r = this.anchor?.getBoundingClientRect();
    return r && r.width && r.top > 70 && r.top < innerHeight - 160;
  }

  /** Fly up and out of the way (or settle back). */
  away(on) {
    if (this.el.classList.contains('away') === on) return;
    this.el.classList.toggle('away', on);
    if (on) this.hush();
  }

  hide(h) { this.el.classList.toggle('gone', h); if (h) this.hush(); }

  place({ x, y }, animate = true) {
    const prev = this.pos;
    this.pos = { x, y };
    const to = `translate(${x}px, ${y}px)`;
    if (!animate || this.calm || !this.el.animate) { this.el.style.transform = to; return; }
    // A soft arc rather than a straight line: rise a little, drift, settle.
    const midX = (prev.x + x) / 2, midY = Math.min(prev.y, y) - 40 - Math.abs(prev.x - x) * 0.08;
    const flip = x < prev.x ? -1 : 1;
    this.el.style.setProperty('--tilt', `${flip * 8}deg`);
    this.el.classList.add('flying');
    const a = this.el.animate([
      { transform: `translate(${prev.x}px, ${prev.y}px)` },
      { transform: `translate(${midX}px, ${midY}px)`, offset: 0.5 },
      { transform: to },
    ], { duration: 1500, easing: 'cubic-bezier(.45,.05,.3,1)' });
    a.onfinish = () => this.el.classList.remove('flying');
    this.el.style.transform = to;
  }

  /** Rest on the top edge of an element (like perching on a glass card). */
  perch(target, animate = true, side = 'right') {
    if (!target) return;
    this.anchor = target;
    const r = target.getBoundingClientRect();
    if (!r.width) return;
    const x = side === 'right' ? r.right - 58 : r.left + 6;
    const y = r.top - 30;
    if (!this.anchorVisible()) { this.away(true); return; }
    this.away(false);
    const clampedY = y;
    this.el.classList.toggle('perched', true);
    this.place({ x: Math.max(6, Math.min(innerWidth - 56, x)), y: clampedY }, animate);
  }

  say(text, { ms = 6500, essential = false } = {}) {
    if (this.mode === 'still') return;
    if (this.mode === 'quiet' && !essential) return;
    clearTimeout(this._t);
    this.bubble.querySelector('p').textContent = text;
    // Bubble opens toward the roomier side.
    this.bubble.classList.toggle('left', this.pos.x > innerWidth / 2);
    this.bubble.classList.toggle('below', this.pos.y < 200);
    this.el.classList.add('talking');
    play('dialogue_blip');
    if (ms) this._t = setTimeout(() => this.hush(), ms);
  }

  hush() { clearTimeout(this._t); this.el.classList.remove('talking'); }

  celebrate() {
    if (this.calm) return;
    play('dialogue_expression');
    this.el.classList.remove('happy'); void this.el.offsetWidth; this.el.classList.add('happy');
  }
}
