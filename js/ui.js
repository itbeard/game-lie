// Shared render helpers (return HTML strings; all user content goes through esc()).
import { esc, hue } from './util.js';

export const termBar = (title) =>
  `<div class="term-bar"><i></i><i></i><i></i><span>${title}</span></div>`;

export const chip = (p, extra = '') => p
  ? `<span class="chip ${extra}" style="--h:${hue(p.id)}"><i>${esc(p.av)}</i><b>${esc(p.name)}</b></span>`
  : '<span class="chip ghost"><i>?</i><b>???</b></span>';

export const ava = (p, extra = '') => p
  ? `<span class="ava ${extra}" style="--h:${hue(p.id)}" title="${esc(p.name)}">${esc(p.av)}</span>`
  : '';

export const netDot = (status, broker) => {
  const label = {
    online: 'online', connecting: 'connecting…', searching: 'шукаем пакой…',
    offline: 'offline', notfound: 'пакой не знойдзены',
  }[status] || status;
  return `<span class="net-dot net-${esc(status)}"></span><span class="net-label">${esc(label)}${broker ? ` <em>@${esc(broker)}</em>` : ''}</span>`;
};

export const signed = (n) => (n > 0 ? `+${n}` : n < 0 ? `−${Math.abs(n)}` : '±0');

export function rankMove(p) {
  if (!p.prk || !p.rk || p.prk === p.rk) return '<span class="mv same">•</span>';
  return p.prk > p.rk
    ? `<span class="mv up">▲${p.prk - p.rk}</span>`
    : `<span class="mv down">▼${p.rk - p.prk}</span>`;
}

export function sortByScore(players) {
  return [...players].sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
}

export function boardRows(players, { limit = 10, meId = null } = {}) {
  const sorted = sortByScore(players);
  let rows = sorted.slice(0, limit);
  const mine = sorted.find((p) => p.id === meId);
  if (mine && !rows.includes(mine)) rows = [...rows, mine];
  return rows.map((p, i) => {
    const rank = sorted.indexOf(p) + 1;
    return `<li class="brow ${p.id === meId ? 'me' : ''}" style="--i:${i}">
      <span class="brank">${rank}</span>
      ${ava(p)}
      <span class="bname">${esc(p.name)}</span>
      ${rankMove(p)}
      <span class="bdelta ${p.d > 0 ? 'pos' : p.d < 0 ? 'neg' : ''}">${p.d ? signed(p.d) : ''}</span>
      <span class="bscore">${p.score}</span>
    </li>`;
  }).join('');
}

export const IDX = ['[0]', '[1]', '[2]'];

export function podium(players) {
  const top = sortByScore(players).slice(0, 3);
  const order = [1, 0, 2].filter((i) => top[i]);
  return `<div class="podium">${order.map((i) => {
    const p = top[i];
    return `<div class="pod pod-${i + 1}" style="--h:${hue(p.id)}">
      <div class="pod-ava">${esc(p.av)}</div>
      <div class="pod-name">${esc(p.name)}</div>
      <div class="pod-score">${p.score}</div>
      <div class="pod-col"><span>${['🥇', '🥈', '🥉'][i]}</span><b>#${i + 1}</b></div>
    </div>`;
  }).join('')}</div>`;
}
