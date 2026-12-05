// Visual + audio + device sugar: confetti of code glyphs, chiptune beeps, floating reactions, wake lock.
import { store } from './util.js';

// ---------- confetti ----------
const COLORS = ['#ffffff', '#60a5fa', '#34d399', '#fbbf24', '#f472b6', '#a78bfa', '#cbd5e1'];

export function confetti(ms = 4500) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const cv = document.createElement('canvas');
  cv.className = 'confetti';
  document.body.append(cv);
  const ctx = cv.getContext('2d');
  const dpr = Math.min(2, devicePixelRatio || 1);
  cv.width = innerWidth * dpr;
  cv.height = innerHeight * dpr;
  const n = Math.min(260, Math.round(innerWidth / 5));
  const parts = Array.from({ length: n }, () => ({
    x: Math.random() * cv.width,
    y: -Math.random() * cv.height * 0.7,
    vx: (Math.random() - 0.5) * 1.6 * dpr,
    vy: (1.6 + Math.random() * 3.2) * dpr,
    r: Math.random() * Math.PI,
    vr: (Math.random() - 0.5) * 0.18,
    w: (6 + Math.random() * 8) * dpr,
    h: (3 + Math.random() * 5) * dpr,
    round: Math.random() < 0.3,
    sway: Math.random() * Math.PI * 2,
    c: COLORS[(Math.random() * COLORS.length) | 0],
  }));
  const t0 = performance.now();
  const frame = (t) => {
    const age = t - t0;
    ctx.clearRect(0, 0, cv.width, cv.height);
    ctx.globalAlpha = age > ms - 900 ? Math.max(0, (ms - age) / 900) : 1;
    for (const p of parts) {
      p.sway += 0.05;
      p.x += p.vx + Math.sin(p.sway) * 0.6 * dpr;
      p.y += p.vy;
      p.r += p.vr;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.r);
      ctx.fillStyle = p.c;
      if (p.round) { ctx.beginPath(); ctx.arc(0, 0, p.h, 0, Math.PI * 2); ctx.fill(); }
      else ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h * Math.abs(Math.cos(p.sway)) + 1);
      ctx.restore();
    }
    if (age < ms) requestAnimationFrame(frame); else cv.remove();
  };
  requestAnimationFrame(frame);
}

// ---------- sounds ----------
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
  join() { beep(660, 0.12, 0, 'sine', 0.06); beep(990, 0.16, 0.08, 'sine', 0.05); },
  ready() { beep(784, 0.12, 0, 'triangle', 0.05); beep(1175, 0.2, 0.1, 'triangle', 0.045); },
  vote() { beep(1046, 0.06, 0, 'sine', 0.035); },
  tick() { beep(880, 0.05, 0, 'triangle', 0.04); },
  start() { [523, 659, 784, 1047].forEach((f, i) => beep(f, 0.18, i * 0.1, 'triangle', 0.05)); },
  reveal() { [392, 523, 659].forEach((f, i) => beep(f, 0.22, i * 0.12, 'triangle', 0.05)); },
  win() { [523, 659, 784, 1047, 784, 1047].forEach((f, i) => beep(f, 0.2, i * 0.12, 'triangle', 0.055)); },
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
