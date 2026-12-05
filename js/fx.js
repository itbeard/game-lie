// Visual + audio + device sugar: confetti of code glyphs, chiptune beeps, floating reactions, wake lock.
import { store } from './util.js';

// ---------- confetti made of code ----------
const GLYPHS = ['{', '}', ';', '0', '1', '</>', '=>', '&&', '!', '[]', '()', '#', '✓', '$'];
const COLORS = ['#3dff9a', '#4fd6ff', '#ffc04d', '#ff7ad9', '#b48cff', '#ff4f6d'];

export function confetti(ms = 4500) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const cv = document.createElement('canvas');
  cv.className = 'confetti';
  document.body.append(cv);
  const ctx = cv.getContext('2d');
  const dpr = Math.min(2, devicePixelRatio || 1);
  const resize = () => { cv.width = innerWidth * dpr; cv.height = innerHeight * dpr; };
  resize();
  const n = Math.min(220, Math.round(innerWidth / 6));
  const parts = Array.from({ length: n }, () => ({
    x: Math.random() * cv.width,
    y: -Math.random() * cv.height * 0.6,
    vx: (Math.random() - 0.5) * 2 * dpr,
    vy: (2 + Math.random() * 4) * dpr,
    r: Math.random() * Math.PI,
    vr: (Math.random() - 0.5) * 0.2,
    s: (12 + Math.random() * 18) * dpr,
    g: GLYPHS[(Math.random() * GLYPHS.length) | 0],
    c: COLORS[(Math.random() * COLORS.length) | 0],
  }));
  const t0 = performance.now();
  const frame = (t) => {
    const age = t - t0;
    ctx.clearRect(0, 0, cv.width, cv.height);
    ctx.globalAlpha = age > ms - 800 ? Math.max(0, (ms - age) / 800) : 1;
    for (const p of parts) {
      p.x += p.vx; p.y += p.vy; p.r += p.vr; p.vy += 0.03 * dpr;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.r);
      ctx.fillStyle = p.c;
      ctx.font = `700 ${p.s}px "JetBrains Mono", monospace`;
      ctx.fillText(p.g, 0, 0);
      ctx.restore();
    }
    if (age < ms) requestAnimationFrame(frame); else cv.remove();
  };
  requestAnimationFrame(frame);
}

// ---------- chiptune ----------
let ac = null;
let unlocked = false;
let muted = store.get('gbl:muted', false);
export const isMuted = () => muted;
export function toggleMute() { muted = !muted; store.set('gbl:muted', muted); return muted; }

function audio() {
  if (!unlocked) return null;
  if (!ac) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    ac = new AC();
  }
  if (ac.state === 'suspended') ac.resume();
  return ac;
}
export const unlockAudio = () => { unlocked = true; if (!muted) audio(); };

function beep(freq, dur = 0.08, when = 0, type = 'square', vol = 0.045) {
  if (muted) return;
  const a = audio();
  if (!a) return;
  const t = a.currentTime + when;
  const o = a.createOscillator();
  const g = a.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  g.gain.setValueAtTime(vol, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(a.destination);
  o.start(t);
  o.stop(t + dur + 0.02);
}

export const sfx = {
  join() { beep(660, 0.06); beep(990, 0.09, 0.06); },
  vote() { beep(1200, 0.03, 0, 'triangle', 0.03); },
  tick() { beep(880, 0.04, 0, 'square', 0.03); },
  start() { [523, 659, 784, 1047].forEach((f, i) => beep(f, 0.1, i * 0.08)); },
  reveal() { [196, 0, 196, 392].forEach((f, i) => f && beep(f, 0.14, i * 0.12, 'sawtooth', 0.05)); },
  bug() { beep(150, 0.35, 0, 'sawtooth', 0.06); beep(110, 0.4, 0.12, 'square', 0.05); },
  win() { [523, 659, 784, 659, 784, 1047].forEach((f, i) => beep(f, 0.14, i * 0.11, 'square', 0.05)); },
};

// ---------- floating reactions (host screen) ----------
export function floatReaction(emoji, label = '') {
  let layer = document.getElementById('rx-layer');
  if (!layer) {
    layer = document.createElement('div');
    layer.id = 'rx-layer';
    document.body.append(layer);
  }
  if (layer.childElementCount > 40) return;
  const el = document.createElement('div');
  el.className = 'rx';
  el.style.left = `${4 + Math.random() * 88}%`;
  el.style.setProperty('--drift', `${(Math.random() - 0.5) * 120}px`);
  el.style.setProperty('--dur', `${2.6 + Math.random() * 1.4}s`);
  const e = document.createElement('span');
  e.textContent = emoji;
  el.append(e);
  if (label) {
    const l = document.createElement('small');
    l.textContent = label;
    el.append(l);
  }
  layer.append(el);
  el.addEventListener('animationend', () => el.remove());
}

// ---------- device ----------
let lock = null;
export async function keepAwake() {
  try {
    if ('wakeLock' in navigator && document.visibilityState === 'visible' && !lock) {
      lock = await navigator.wakeLock.request('screen');
      lock.addEventListener('release', () => { lock = null; });
    }
  } catch { /* not allowed / unsupported */ }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && keepAwakeOn) keepAwake(); });
let keepAwakeOn = false;
export function enableKeepAwake() { keepAwakeOn = true; keepAwake(); }

export const buzz = (p) => { try { navigator.vibrate?.(p); } catch { /* noop */ } };
