// Small helpers shared by host and player.

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
/** HTML-escape anything that came from a user. Programmers WILL try <img onerror>. */
export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ESC[c]);

/**
 * Normalise user text: strip control/bidi/zero-width chars, tame zalgo,
 * collapse whitespace, clamp length.
 */
export function clean(s, max = 140) {
  return String(s ?? '')
    .normalize('NFC')
    .replace(/[\u0000-\u001F\u007F-\u009F​-‏‪-‮⁠-⁯﻿]/g, ' ')
    .replace(/(\p{M}{2})\p{M}+/gu, '$1')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

export function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = (crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32) * (i + 1) | 0;
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
export const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function randId(n = 8) {
  const b = crypto.getRandomValues(new Uint8Array(n));
  return [...b].map((x) => (x % 36).toString(36)).join('');
}

/** Stable neon-ish color from an id. */
export function hue(id) {
  let h = 0;
  for (const c of String(id)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h % 360;
}

export const store = {
  get(k, d = null) {
    try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; }
  },
  set(k, v) {
    try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* quota / private mode */ }
  },
  del(k) { try { localStorage.removeItem(k); } catch { /* noop */ } },
};

/** Coalesce rapid calls into one call per `ms` (trailing). */
export function coalesce(fn, ms) {
  let t = null, again = false, running = false;
  const run = async () => {
    t = null;
    if (running) { again = true; return; }
    running = true;
    try { await fn(); } finally {
      running = false;
      if (again) { again = false; schedule(); }
    }
  };
  const schedule = () => { if (!t) t = setTimeout(run, ms); };
  schedule.now = () => { clearTimeout(t); run(); };
  return schedule;
}

/** Replace innerHTML only when it actually changed (keeps animations & focus stable). */
export function setHTML(el, html) {
  if (!el) return;
  if (el._html !== html) { el._html = html; el.innerHTML = html; }
}

export function plural(n, one, few, many) {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}

export function toast(msg, kind = 'info', ms = 2600) {
  let wrap = $('#toasts');
  if (!wrap) { wrap = document.createElement('div'); wrap.id = 'toasts'; document.body.append(wrap); }
  const el = document.createElement('div');
  el.className = `toast toast-${kind}`;
  el.textContent = msg;
  wrap.append(el);
  setTimeout(() => el.classList.add('out'), ms);
  setTimeout(() => el.remove(), ms + 400);
}

export const params = () => new URLSearchParams(location.search);

export function baseUrl() {
  return location.origin + location.pathname.replace(/index\.html$/, '');
}

/** Keyed list rendering: only new items get inserted (and animate); changed ones are swapped quietly. */
export function keyed(container, items, keyFn, htmlFn) {
  if (!container) return;
  const existing = new Map();
  for (const el of [...container.children]) {
    if (el.dataset.key) existing.set(el.dataset.key, el);
    else el.remove();
  }
  const make = (k, h) => {
    const t = document.createElement('template');
    t.innerHTML = h.trim();
    const el = t.content.firstElementChild;
    el.dataset.key = k;
    el._h = h;
    return el;
  };
  let prev = null;
  for (const it of items) {
    const k = String(keyFn(it));
    const h = htmlFn(it);
    let el = existing.get(k);
    if (!el) {
      el = make(k, h);
    } else {
      existing.delete(k);
      if (el._h !== h) {
        const n = make(k, h);
        n.style.animation = 'none';
        el.replaceWith(n);
        el = n;
      }
    }
    const want = prev ? prev.nextElementSibling : container.firstElementChild;
    if (want !== el) container.insertBefore(el, want);
    prev = el;
  }
  existing.forEach((el) => el.remove());
}
