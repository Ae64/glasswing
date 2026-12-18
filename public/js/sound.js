// Interface sounds. Web Audio buffers for instant, overlap-free playback.
// Off/volume live in this device's prefs. Nothing plays until the first tap (browsers require it).
//
// What each sound is for:
//   clicked_in      tab, chip, day or option picked          clicked_out   un-ticking something
//   button_pressed  ordinary buttons, the + button           confirm       ticking a to-do or routine off
//   success         everything due today is done             currency      a heart comes back
//   failure         a heart was lost (played softly)         warning       something went wrong / was refused
//   cancel          "Not now", Skip, dismissing a sheet      menu_open     a sheet/drawer slides up
//   menu_close      a sheet closes                           dialogue_blip butterfly speaks
//   dialogue_expression  butterfly celebrates                highlight     next question / intro step
//   lock            tapping something set by Absar; locking  unlock        signing in; unlocking
//   pause / unpause pausing / resuming a routine             purchase      adding a new to-do or routine
//   sell            removing something

const NAMES = ['button_pressed', 'cancel', 'clicked_in', 'clicked_out', 'confirm', 'currency', 'dialogue_blip', 'dialogue_expression',
  'failure', 'highlight', 'lock', 'menu_close', 'menu_open', 'pause', 'purchase', 'sell', 'success', 'unlock', 'unpause', 'warning'];

// Per-sound loudness, so long or harsh ones sit back in the mix.
const GAIN = { failure: 0.35, warning: 0.5, success: 0.6, clicked_in: 0.7, clicked_out: 0.7, dialogue_blip: 0.6, menu_open: 0.6, menu_close: 0.6 };

let ctx = null, master = null;
const buffers = {};
const lastPlayed = {};
const prefs = () => ({ sound: true, volume: 0.6, ...JSON.parse(localStorage.getItem('gw-prefs') || '{}') });

function ensure() {
  if (ctx) return ctx;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  ctx = new AC();
  master = ctx.createGain();
  master.connect(ctx.destination);
  for (const n of NAMES) {
    fetch(`sounds/${n}.mp3`).then(r => r.arrayBuffer()).then(b => ctx.decodeAudioData(b)).then(buf => { buffers[n] = buf; }).catch(() => {});
  }
  return ctx;
}

// Unlock audio on the first interaction (required on iOS).
const unlock = () => { const c = ensure(); c?.state === 'suspended' && c.resume(); };
addEventListener('pointerdown', unlock, { capture: true, passive: true });
addEventListener('keydown', unlock, { capture: true });

// Default click sounds wait one tick; if the click causes a specific sound (a sheet opening,
// a tick, a delete…), that one plays instead of the generic click.
let pending = null;
export function playDefault(name) {
  clearTimeout(pending);
  pending = setTimeout(() => { pending = null; play(name); }, 0);
}

export function play(name) {
  if (pending) { clearTimeout(pending); pending = null; }
  const p = prefs();
  if (!p.sound || !NAMES.includes(name)) return;
  const c = ensure();
  if (!c || !buffers[name]) return;
  const now = performance.now();
  if (now - (lastPlayed[name] || 0) < 70) return; // no machine-gun repeats
  lastPlayed[name] = now;
  if (c.state === 'suspended') c.resume();
  master.gain.value = Math.max(0, Math.min(1, p.volume));
  const src = c.createBufferSource();
  const g = c.createGain();
  g.gain.value = GAIN[name] ?? 0.8;
  src.buffer = buffers[name];
  src.connect(g).connect(master);
  src.start();
}

export const SOUNDS = NAMES;
