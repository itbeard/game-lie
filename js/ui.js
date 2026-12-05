// Shared render helpers (return HTML strings; all user content goes through esc()).
import { esc, hue, plural } from './util.js';
import { COMPANY } from './content.js';

// Line icons in the spirit of lucide (stroke = currentColor)
const ICONS = {
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  clock: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
  check: '<polyline points="20 6 9 17 4 12"/>',
  x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  mic: '<path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" x2="12" y1="19" y2="22"/>',
  trophy: '<path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6"/><path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18"/><path d="M4 22h16"/><path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22"/><path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22"/><path d="M18 2H6v7a6 6 0 0 0 12 0V2Z"/>',
  play: '<polygon points="6 3 20 12 6 21 6 3"/>',
  arrow: '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
  maximize: '<path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M21 8V5a2 2 0 0 0-2-2h-3"/><path d="M3 16v3a2 2 0 0 0 2 2h3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/>',
  volume: '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/>',
  mute: '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="22" x2="16" y1="9" y2="15"/><line x1="16" x2="22" y1="9" y2="15"/>',
  eye: '<path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>',
  phone: '<rect width="14" height="20" x="5" y="2" rx="2" ry="2"/><path d="M12 18h.01"/>',
  monitor: '<rect width="20" height="14" x="2" y="3" rx="2"/><line x1="8" x2="16" y1="21" y2="21"/><line x1="12" x2="12" y1="17" y2="21"/>',
  pencil: '<path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/>',
  bulb: '<path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5"/><path d="M9 18h6"/><path d="M10 22h4"/>',
  home: '<path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/>',
  restart: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/>',
  flag: '<path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" x2="4" y1="22" y2="15"/>',
  plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
  help: '<circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/>',
  share: '<path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/><polyline points="16 6 12 2 8 6"/><line x1="12" x2="12" y1="2" y2="15"/>',
  copy: '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
  user: '<path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
  sparkles: '<path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3Z"/>',
};

export const icon = (name, cls = '') =>
  `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ''}</svg>`;

export const logo = (cls = '') =>
  `<img class="logo ${cls}" src="${COMPANY.logo}" alt="${COMPANY.name}" width="164" height="25">`;

export const chip = (p, extra = '') => p
  ? `<span class="chip ${extra}" style="--h:${hue(p.id)}"><i>${esc(p.av)}</i><b>${esc(p.name)}</b></span>`
  : '';

export const ava = (p, extra = '') => p
  ? `<span class="ava ${extra}" style="--h:${hue(p.id)}" title="${esc(p.name)}">${esc(p.av)}</span>`
  : '';

export const pts = (n) => `${n} ${plural(Math.abs(n), 'бал', 'балы', 'балаў')}`;
export const people = (n) => `${n} ${plural(n, 'чалавек', 'чалавекі', 'чалавек')}`;
export const plus = (n) => (n > 0 ? `+${n}` : `${n}`);

/** Sort by score; equal scores share a place (1, 1, 3…). */
export function ranked(players) {
  const sorted = [...players].sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  return sorted.map((p) => ({ p, rank: 1 + sorted.filter((x) => x.score > p.score).length }));
}

export const rankOf = (players, id) => ranked(players).find((r) => r.p.id === id)?.rank ?? 0;

export function scoreRows(players, { limit = 10, meId = null, deltas = true } = {}) {
  const all = ranked(players);
  let rows = all.slice(0, limit);
  const mine = all.find((r) => r.p.id === meId);
  if (mine && !rows.includes(mine)) rows = [...rows, mine];
  return rows.map(({ p, rank }, i) => `
    <li class="srow ${p.id === meId ? 'me' : ''} ${rank <= 3 ? `top top-${rank}` : ''}" style="--i:${i}">
      <span class="srank">${rank}</span>
      ${ava(p)}
      <span class="sname">${esc(p.name)}</span>
      ${deltas ? `<span class="sdelta">${p.d > 0 ? `+${p.d}` : ''}</span>` : ''}
      <span class="sscore">${p.score}</span>
    </li>`).join('');
}

const MEDALS = ['🥇', '🥈', '🥉'];

export function podium(players) {
  const top = ranked(players).slice(0, 3);
  const order = [1, 0, 2].filter((i) => top[i]);
  return `<div class="podium">${order.map((i) => {
    const { p, rank } = top[i];
    return `<div class="pod pod-${i + 1}" style="--h:${hue(p.id)}">
      <div class="pod-ava">${esc(p.av)}</div>
      <div class="pod-name">${esc(p.name)}</div>
      <div class="pod-score">${pts(p.score)}</div>
      <div class="pod-col"><span>${MEDALS[rank - 1] || ''}</span><b>${rank}</b></div>
    </div>`;
  }).join('')}</div>`;
}

export function netNote(status) {
  if (status === 'online') return `<span class="net ok" title="Падключана"><i></i></span>`;
  const label = status === 'notfound' ? 'Шукаем гульню…' : status === 'offline' ? 'Няма сувязі, падключаемся…' : 'Падключэнне…';
  return `<span class="net wait"><i></i>${label}</span>`;
}
