// Host = the big screen run by the moderator. It is the single source of truth: keeps secrets
// (which statement is the lie) locally and only publishes them at reveal time.
import { $, esc, clean, shuffle, store, coalesce, setHTML, keyed, toast, baseUrl, pick, hue } from './util.js';
import { createHostKeys, loadHostKeys, signState, HostInbox } from './crypto.js';
import { HostLink } from './net.js';
import { AVATARS, REACTIONS, BOT_NAMES, BOT_STATEMENTS, AWARDS, RULES, COMPANY } from './content.js';
import { icon, logo, chip, ava, netNote, scoreRows, podium, pts, people } from './ui.js';
import { qrSvg } from './qr.js';
import { confetti, sfx, floatReaction, toggleMute, isMuted, unlockAudio, enableKeepAwake } from './fx.js';

const KEY = (code) => `gbl:host:${code}`;

function newGame(prev) {
  return {
    v: 2,
    phase: 'lobby',
    set: prev?.set ?? { timer: 60, rounds: 0 },
    players: {},
    kicked: prev?.kicked ?? [],
    rounds: [],
    ri: -1,
    cur: null,
    awards: null,
    seq: prev?.seq ?? 0,
    ep: (prev?.ep ?? 0) + 1,
    created: Date.now(),
  };
}

const freshStats = () => ({ correct: 0, fooled: 0, found: 0, voters: 0 });

export async function createRoom() {
  const keys = await createHostKeys();
  store.set(KEY(keys.code), { keys: keys.jwk, g: newGame(), t: Date.now() });
  const rooms = store.get('gbl:rooms', []).filter((c) => c !== keys.code);
  store.set('gbl:rooms', [keys.code, ...rooms].slice(0, 5));
  location.href = `?host=${keys.code}`;
}

export function recentRooms() {
  return store.get('gbl:rooms', []).filter((c) => store.get(KEY(c))?.g?.v === 2);
}

export async function runHost(app, code) {
  const saved = store.get(KEY(code));
  if (!saved || saved.g?.v !== 2) {
    app.innerHTML = `<div class="center-msg card">
      <h2>Гульня не знойдзена</h2>
      <p class="muted">Гульню можна весці толькі з таго камп’ютара і браўзера, дзе яна была створана.</p>
      <a class="btn primary" href="./">${icon('home')} На галоўную</a></div>`;
    return;
  }
  const keys = await loadHostKeys(saved.keys);
  const H = new Host(app, keys, saved.g);
  H.boot();
  window.__host = H;
}

class Host {
  constructor(app, keys, g) {
    this.app = app;
    this.keys = keys;
    this.code = keys.code;
    this.g = g;
    this.inbox = new HostInbox(keys);
    this.net = 'connecting';
    this.viewKey = '';
    this.lastRx = {};
    this.botTimers = [];
    this.armedEnd = 0;
    this.lastTickSec = -1;
    this.allVotedPlayed = '';
    this.persist = coalesce(() => store.set(KEY(this.code), { keys: this.keys.jwk, g: this.g, t: Date.now() }), 400);
    this.publish = coalesce(async () => {
      const text = await signState(this.keys, JSON.stringify(this.pub()));
      this.link?.publishState(text);
    }, 200);
  }

  get joinUrl() {
    const b = this.link?.idx ? `&b=${this.link.idx}` : '';
    const custom = new URLSearchParams(location.search).get('broker');
    return `${baseUrl()}?j=${this.code}${b}${custom ? `&broker=${encodeURIComponent(custom)}` : ''}`;
  }

  boot() {
    document.body.classList.add('is-host');
    this.app.innerHTML = `
      <div class="host-shell">
        <header class="topbar">
          <a class="brand" href="${COMPANY.url}" target="_blank" rel="noopener">${logo()}</a>
          <span class="badge">2 праўды і 1 хлусня</span>
          <div class="topbar-mid" data-slot="mid"></div>
          <div class="topbar-right">
            <span data-slot="net"></span>
            <button class="icon-btn" data-act="mute" title="Гук уключыць / выключыць">${icon(isMuted() ? 'mute' : 'volume')}</button>
            <button class="icon-btn" data-act="fs" title="На ўвесь экран">${icon('maximize')}</button>
          </div>
        </header>
        <main class="stage" data-slot="stage"></main>
        <footer class="controls" data-slot="controls"></footer>
      </div>`;
    this.$stage = $('[data-slot=stage]', this.app);
    this.app.addEventListener('click', (e) => this.onClick(e));
    document.addEventListener('keydown', (e) => this.onKey(e));
    document.addEventListener('pointerdown', unlockAudio, { once: true });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) this.graceUntil = Date.now() + 4000;
    });
    enableKeepAwake();

    this.link = new HostLink(this.code, {
      onUp: (text) => this.onUp(text),
      onSync: () => this.publish(),
      onStatus: (s) => { this.net = s; setHTML($('[data-slot=net]', this.app), netNote(s)); },
    });
    this.link.start(Number(new URLSearchParams(location.search).get('b')) || 0).then(() => this.render());

    if (this.g.phase === 'vote' && this.round) this.scheduleBots();
    setInterval(() => this.tick(), 200);
    setInterval(() => this.publish(), 4000); // heartbeat: keeps phone timers & late joiners in sync
    this.render();
  }

  // ---------------- state helpers ----------------

  get plist() { return Object.values(this.g.players).sort((a, b) => a.joined - b.joined); }
  get round() { return this.g.rounds[this.g.ri]; }
  get author() { return this.g.players[this.round?.author]; }

  changed() {
    this.persist();
    this.publish();
    this.render();
  }

  pub() {
    const g = this.g;
    const s = {
      v: 2,
      code: this.code,
      kx: this.keys.kxPubB64,
      now: Date.now(),
      seq: ++g.seq,
      ep: g.ep,
      phase: g.phase,
      set: g.set,
      players: this.plist.map((p) => ({
        id: p.id, name: p.name, av: p.av, score: p.score, ready: !!p.sub, d: p.d, bot: !!p.bot,
      })),
      kicked: g.kicked.slice(-100),
      ri: g.ri,
      rn: g.rounds.length,
      round: null,
      awards: g.awards,
    };
    const R = this.round;
    if (R && g.cur && (g.phase === 'vote' || g.phase === 'reveal')) {
      const c = g.cur;
      const r = {
        id: R.sid, author: R.author, st: R.st, dur: c.dur, deadline: c.deadline,
        voted: Object.keys(c.votes),
      };
      if (g.phase === 'reveal') {
        r.lie = R.lie;
        r.votes = Object.fromEntries(Object.entries(c.votes).map(([id, v]) => [id, v.l]));
        r.fooled = c.fooled;
        r.found = c.found;
      }
      s.round = r;
    }
    return s;
  }

  // ---------------- inbound ----------------

  async onUp(text) {
    const res = await this.inbox.open(text);
    if (res) this.handle(res.from, res.msg);
  }

  handle(from, m) {
    const g = this.g;
    if (g.kicked.includes(from)) return;
    const p = g.players[from];
    switch (m.t) {
      case 'hi': {
        const name = clean(m.name, 18) || 'Госць';
        const av = AVATARS.includes(m.av) ? m.av : '🙂';
        if (!p) {
          if (Object.keys(g.players).length >= 200) return;
          g.players[from] = {
            id: from, name, av, score: 0, joined: Date.now(), sub: null, d: 0, bot: false, stats: freshStats(),
          };
          sfx.join();
        } else {
          p.name = name;
          p.av = av;
        }
        this.changed();
        break;
      }
      case 'sub': {
        if (!p || g.phase !== 'lobby' || !Array.isArray(m.st) || m.st.length !== 3) return;
        const st = m.st.map((s) => clean(s, 140));
        if (st.some((s) => s.length < 2)) return;
        if (!p.sub) sfx.ready();
        p.sub = { id: clean(m.id, 24) || Math.random().toString(36).slice(2), st };
        this.changed();
        break;
      }
      case 'vote': {
        const R = this.round;
        const c = g.cur;
        if (!p || g.phase !== 'vote' || !R || !c || m.r !== R.sid || from === R.author) return;
        if (c.deadline && Date.now() > c.deadline + 1500 && !this.asleep()) return;
        if (![0, 1, 2].includes(m.l)) return;
        if (!c.votes[from]) sfx.vote();
        c.votes[from] = { l: m.l, t: Date.now() };
        this.changed();
        break;
      }
      case 'rx': {
        if (!p) return;
        const now = Date.now();
        if (now - (this.lastRx[from] || 0) < 450) return;
        this.lastRx[from] = now;
        const e = REACTIONS[m.e | 0];
        if (e) floatReaction(e, p.name);
        break;
      }
      default:
        break;
    }
  }

  voters() { return this.plist.filter((p) => p.id !== this.round?.author); }

  // ---------------- game flow ----------------

  start() {
    const g = this.g;
    const authors = this.plist.filter((p) => p.sub);
    if (authors.length < 2) { toast('Каб пачаць, патрэбна хаця б 2 удзельнікі з фактамі', 'warn'); return; }
    let list = shuffle(authors);
    if (g.set.rounds) list = list.slice(0, g.set.rounds);
    g.rounds = list.map((p) => {
      const order = shuffle([0, 1, 2]);
      return { sid: p.sub.id, author: p.id, st: order.map((i) => p.sub.st[i]), lie: order.indexOf(2) };
    });
    for (const p of this.plist) { p.score = 0; p.d = 0; p.stats = freshStats(); }
    g.awards = null;
    sfx.start();
    this.startRound(0);
  }

  startRound(i) {
    const g = this.g;
    g.ri = i;
    const now = Date.now();
    const dur = g.set.timer * 1000;
    g.cur = { start: now, dur, deadline: dur ? now + dur : 0, votes: {}, fooled: 0, found: 0 };
    g.phase = 'vote';
    this.lastTickSec = -1;
    this.changed();
    this.scheduleBots();
  }

  addTime(sec) {
    const c = this.g.cur;
    if (this.g.phase !== 'vote' || !c?.deadline) return;
    c.deadline += sec * 1000;
    c.dur += sec * 1000;
    this.changed();
  }

  reveal() {
    const g = this.g;
    const R = this.round;
    const c = g.cur;
    if (g.phase !== 'vote' || !R) return;
    this.botTimers.forEach(clearTimeout);
    for (const p of this.plist) p.d = 0;
    let fooled = 0;
    let found = 0;
    for (const [pid, v] of Object.entries(c.votes)) {
      const p = g.players[pid];
      if (!p || pid === R.author) continue;
      if (v.l === R.lie) {
        found++;
        p.score += RULES.guess;
        p.d += RULES.guess;
        p.stats.correct++;
      } else {
        fooled++;
      }
    }
    c.fooled = fooled;
    c.found = found;
    const author = g.players[R.author];
    if (author) {
      author.score += fooled * RULES.fooled;
      author.d += fooled * RULES.fooled;
      author.stats.fooled += fooled;
      author.stats.found += found;
      author.stats.voters += fooled + found;
    }
    g.phase = 'reveal';
    sfx.reveal();
    this.changed();
  }

  finish() {
    const g = this.g;
    const ps = this.plist;
    const best = (score) => {
      let top = null;
      for (const p of ps) {
        const v = score(p);
        if (v > 0 && (!top || v > top.v)) top = { id: p.id, v };
      }
      return top;
    };
    const aw = [];
    const add = (k, fn) => { const b = best(fn); if (b) aw.push({ k, id: b.id }); };
    add('liar', (p) => p.stats.fooled);
    add('detector', (p) => p.stats.correct);
    // share of voters who found the lie; more voters wins a tie
    add('honest', (p) => (p.stats.voters >= 2 ? p.stats.found / p.stats.voters + p.stats.voters / 1e4 : 0));
    g.awards = aw;
    g.phase = 'final';
    this.botTimers.forEach(clearTimeout);
    sfx.win();
    this.changed();
    setTimeout(() => confetti(6500), 500);
  }

  next() {
    const g = this.g;
    if (g.phase === 'lobby') this.start();
    else if (g.phase === 'vote') this.reveal();
    else if (g.phase === 'reveal') {
      if (g.ri + 1 < g.rounds.length) this.startRound(g.ri + 1);
      else this.finish();
    }
  }

  newGame() {
    const old = this.g;
    const g = newGame(old);
    for (const p of Object.values(old.players)) {
      if (p.bot) continue;
      g.players[p.id] = { ...p, score: 0, sub: null, d: 0, stats: freshStats() };
    }
    this.g = g;
    this.changed();
  }

  kick(id) {
    const g = this.g;
    const p = g.players[id];
    if (g.phase !== 'lobby' || !p) return;
    delete g.players[id];
    if (!p.bot) g.kicked.push(id);
    toast(`${p.name}: выдалены з гульні`, 'info');
    this.changed();
  }

  // ---------------- demo players (for rehearsal) ----------------

  addBots(n = 3) {
    const g = this.g;
    if (g.phase !== 'lobby') return;
    const used = new Set(this.plist.map((p) => p.name));
    for (let k = 0; k < n; k++) {
      const free = BOT_NAMES.filter((x) => !used.has(x));
      const name = free.length ? pick(free) : `Тэст ${Math.random().toString(36).slice(2, 5)}`;
      used.add(name);
      const id = `bot${Math.random().toString(36).slice(2, 10)}`;
      g.players[id] = {
        id, name, av: pick(AVATARS), score: 0, joined: Date.now() + k, d: 0, bot: true,
        stats: freshStats(), sub: { id: `s${id}`, st: [...pick(BOT_STATEMENTS)] },
      };
    }
    sfx.join();
    this.changed();
  }

  scheduleBots() {
    this.botTimers.forEach(clearTimeout);
    this.botTimers = [];
    const g = this.g;
    const R = this.round;
    const span = g.cur.dur || 20000;
    for (const p of this.plist) {
      if (!p.bot || p.id === R.author || g.cur.votes[p.id]) continue;
      this.botTimers.push(setTimeout(() => {
        if (g.phase !== 'vote') return;
        this.handle(p.id, { t: 'vote', r: R.sid, l: Math.random() < 0.45 ? R.lie : (Math.random() * 3) | 0 });
        if (Math.random() < 0.3) floatReaction(pick(REACTIONS), p.name);
      }, 2000 + Math.random() * span * 0.6));
    }
  }

  // ---------------- input ----------------

  onClick(e) {
    const el = e.target.closest('[data-act]');
    if (!el) return;
    unlockAudio();
    const g = this.g;
    switch (el.dataset.act) {
      case 'next': this.next(); break;
      case 'mute': el.innerHTML = icon(toggleMute() ? 'mute' : 'volume'); break;
      case 'fs':
        if (document.fullscreenElement) document.exitFullscreen?.();
        else document.documentElement.requestFullscreen?.().catch(() => {});
        break;
      case 'set':
        g.set = { ...g.set, [el.dataset.k]: Number(el.dataset.v) };
        this.changed();
        break;
      case 'bots': this.addBots(3); break;
      case 'kick': this.kick(el.dataset.id); break;
      case 'time': this.addTime(30); break;
      case 'end':
        if (Date.now() - this.armedEnd < 3000) { this.armedEnd = 0; this.finish(); }
        else {
          this.armedEnd = Date.now();
          el.textContent = 'Націсніце яшчэ раз, каб скончыць';
          setTimeout(() => { const c = $('[data-slot=controls]', this.app); if (c) c._html = null; this.render(); }, 3000);
        }
        break;
      case 'new': this.newGame(); break;
      case 'share':
        if (navigator.share) {
          navigator.share({ title: '2 праўды і 1 хлусня', text: `Далучайся да гульні! Код: ${this.code}`, url: this.joinUrl }).catch(() => {});
          break;
        }
      // falls through: no share sheet (desktop) -> copy the link
      case 'copy':
        navigator.clipboard?.writeText(this.joinUrl).then(() => toast('Спасылка скапіравана', 'ok'), () => toast(this.joinUrl));
        break;
      default: break;
    }
  }

  onKey(e) {
    if (e.target.closest('input,textarea')) return;
    if (e.key === ' ' || e.key === 'Enter' || e.key === 'ArrowRight') {
      const btn = $('[data-act=next]', this.app);
      if (!btn || btn.disabled) return;
      e.preventDefault();
      unlockAudio();
      this.next();
    } else if (e.key === 'f' || e.key === 'F') {
      $('[data-act=fs]', this.app)?.click();
    }
  }

  /**
   * A host on a phone goes to sleep: screen off, a messenger opened to share the link…
   * Timers freeze and the socket may die. Votes cast meanwhile arrive late (buffered or
   * re-sent by the phones), so don't auto-reveal while hidden or just after waking up.
   */
  asleep() {
    return document.hidden || Date.now() < (this.graceUntil || 0);
  }

  tick() {
    const now = Date.now();
    if (now - (this.lastTickAt || now) > 2500) this.graceUntil = now + 4000; // timers were frozen
    this.lastTickAt = now;
    const g = this.g;
    if (g.phase !== 'vote' || !g.cur?.deadline) return;
    const left = g.cur.deadline - now;
    if (left <= 0) {
      if (!this.asleep()) this.reveal();
      return;
    }
    const sec = Math.ceil(left / 1000);
    if (sec <= 5 && sec !== this.lastTickSec) { this.lastTickSec = sec; sfx.tick(); }
    const bar = $('[data-timer-bar]', this.app);
    if (bar) {
      bar.style.transform = `scaleX(${Math.max(0, Math.min(1, left / g.cur.dur))})`;
      bar.parentElement.classList.toggle('urgent', sec <= 10);
    }
    const t = $('[data-timer-text]', this.app);
    if (t) t.textContent = `${sec} с`;
  }

  // ---------------- rendering ----------------

  render() {
    const g = this.g;
    setHTML($('[data-slot=net]', this.app), netNote(this.net));
    const key = `${g.phase}:${g.ri}:${g.ep}`;
    if (key !== this.viewKey) {
      this.viewKey = key;
      this.$stage.innerHTML = this.stageHTML();
      this.$stage.dataset.phase = g.phase;
      window.scrollTo(0, 0); // on a phone the new screen must start from its top
    }
    this.updateStage();
    setHTML($('[data-slot=controls]', this.app), this.controlsHTML());
    setHTML($('[data-slot=mid]', this.app), g.phase === 'vote' || g.phase === 'reveal'
      ? `Раўнд <b>${g.ri + 1}</b> з ${g.rounds.length}` : '');
  }

  controlsHTML() {
    const g = this.g;
    const ready = this.plist.filter((p) => p.sub).length;
    const name = esc(this.author?.name || '');
    const end = `<button class="btn ghost sm" data-act="end" title="Скончыць гульню">${icon('flag')}<span class="lbl">Скончыць гульню</span></button>`;
    const hint = (t) => `<div class="hint">${icon('help')}<span>${t}</span></div>`;
    switch (g.phase) {
      case 'lobby':
        return `${hint(ready < 2
          ? `Чакаем удзельнікаў. Каб пачаць, патрэбна хаця б 2 чалавекі, якія напісалі свае факты${this.plist.length ? ` (гатовыя: <b>${ready}</b> з ${this.plist.length})` : ''}.`
          : `Гатовыя <b>${ready}</b> з ${this.plist.length}. Калі ўсе гатовыя, націсніце «Пачаць гульню».`)}
          <button class="btn primary lg" data-act="next" ${ready < 2 ? 'disabled' : ''}>${icon('play')} Пачаць гульню</button>`;
      case 'vote': {
        const voted = Object.keys(g.cur.votes).length;
        const need = this.voters().length;
        const all = need > 0 && voted >= need;
        return `${end}${hint(all
          ? 'Усе прагаласавалі! Можна паказваць адказ.'
          : `Папрасіце <b>${name}</b> прачытаць свае факты ўслых. Калі ўсе прагаласуюць, націсніце «Паказаць адказ».`)}
          ${g.cur.deadline ? `<button class="btn" data-act="time">${icon('clock')} +30 с</button>` : ''}
          <button class="btn primary lg ${all ? 'pulse' : ''}" data-act="next">${icon('eye')} Паказаць адказ</button>`;
      }
      case 'reveal': {
        const last = g.ri + 1 >= g.rounds.length;
        return `${end}${hint(`Няхай <b>${name}</b> раскажа гісторыю пра свае праўдзівыя факты 🙂`)}
          <button class="btn primary lg" data-act="next">${last ? `${icon('trophy')} Вынікі гульні` : `Наступны раўнд ${icon('arrow')}`}</button>`;
      }
      case 'final':
        return `<a class="btn ghost" href="./" title="На галоўную">${icon('home')}<span class="lbl">На галоўную</span></a>
          <button class="btn primary lg" data-act="new">${icon('restart')} Новая гульня</button>`;
      default:
        return '';
    }
  }

  stageHTML() {
    switch (this.g.phase) {
      case 'lobby': return this.lobbyHTML();
      case 'vote': return this.voteHTML();
      case 'reveal': return this.revealHTML();
      case 'final': return this.finalHTML();
      default: return '';
    }
  }

  updateStage() {
    const g = this.g;
    const s = (name) => $(`[data-slot=${name}]`, this.$stage);
    if (g.phase === 'lobby') {
      const ps = this.plist;
      const ready = ps.filter((p) => p.sub).length;
      setHTML(s('count'), String(ps.length));
      const grid = s('players');
      if (ps.length) {
        if (grid) grid._html = null;
        keyed(grid, ps, (p) => p.id, (p) => `<div class="pchip ${p.sub ? 'ready' : ''}" style="--h:${hue(p.id)}">
            <i>${esc(p.av)}</i>
            <span><b>${esc(p.name)}</b><small>${p.sub ? `${icon('check')} гатова` : 'піша факты…'}</small></span>
            <button class="kick" data-act="kick" data-id="${esc(p.id)}" title="Выдаліць удзельніка">${icon('x')}</button>
          </div>`);
      } else {
        setHTML(grid, `<div class="empty">${icon('phone')}<p>Пакуль нікога няма.<br>Адсканіруйце QR-код, каб далучыцца!</p></div>`);
      }
      setHTML(s('progress'), ps.length
        ? `<div class="bar"><i style="width:${(ready / ps.length) * 100}%"></i></div><span>Гатовы <b>${ready}</b> з ${ps.length}</span>`
        : '');
      setHTML(s('settings'), this.settingsHTML());
      const qr = s('qr');
      if (qr && qr.dataset.url !== this.joinUrl) {
        qr.dataset.url = this.joinUrl;
        qr.innerHTML = qrSvg(this.joinUrl, { dark: '#020617', light: '#ffffff' });
        setHTML(s('url'), esc(baseUrl().replace(/^https?:\/\//, '').replace(/\/$/, '')));
      }
    } else if (g.phase === 'vote') {
      const c = g.cur;
      const voters = this.plist.filter((p) => c.votes[p.id]);
      const need = this.voters().length;
      const all = need > 0 && voters.length >= need;
      setHTML(s('vc'), all ? `${icon('check')} Усе прагаласавалі!` : `Прагаласавалі: <b>${voters.length}</b> з ${need}`);
      s('vc')?.classList.toggle('done', all);
      keyed(s('voters'), voters, (p) => p.id, (p) => ava(p, 'pop'));
      if (all && this.allVotedPlayed !== `${g.ep}:${g.ri}`) { this.allVotedPlayed = `${g.ep}:${g.ri}`; sfx.ready(); }
    }
  }

  settingsHTML() {
    const st = this.g.set;
    const authors = this.plist.filter((p) => p.sub).length;
    const seg = (k, opts) => `<div class="seg-group">${opts.map(([v, label]) =>
      `<button class="seg ${st[k] === v ? 'on' : ''}" data-act="set" data-k="${k}" data-v="${v}">${label}</button>`).join('')}</div>`;
    return `
      <div class="set-row"><span class="set-label">Час на адказ</span>
        ${seg('timer', [[30, '30 с'], [60, '1 хв'], [90, '1,5 хв'], [0, 'Без абмежавання']])}</div>
      <div class="set-row"><span class="set-label">Колькасць раўндаў</span>
        ${seg('rounds', [[0, `Усе${authors ? ` (${authors})` : ''}`], [5, '5'], [10, '10'], [15, '15']])}</div>
      <button class="link-btn" data-act="bots">${icon('plus')} Рэпетыцыя: дадаць 3 тэставыя ўдзельнікі</button>`;
  }

  lobbyHTML() {
    return `<section class="lobby">
      <div class="card join-card">
        <h1>Далучайцеся да гульні!</h1>
        <p class="muted">Навядзіце камеру тэлефона на QR-код</p>
        <div class="qr" data-slot="qr"></div>
        <div class="or-code">
          <span class="muted">або адкрыйце <button class="url" data-act="copy" title="Скапіраваць спасылку" data-slot="url"></button> і ўвядзіце код</span>
          <div class="code">${[...this.code].map((ch) => `<span>${ch}</span>`).join('')}</div>
        </div>
        <button class="btn sm share-btn" data-act="share">${icon('share')} ${navigator.share ? 'Падзяліцца спасылкай' : 'Скапіраваць спасылку'}</button>
      </div>
      <div class="lobby-side">
        <div class="card">
          <div class="card-head">${icon('users')} <h3>Удзельнікі</h3><span class="count" data-slot="count">0</span></div>
          <div class="players-grid" data-slot="players"></div>
          <div class="progress" data-slot="progress"></div>
        </div>
        <div class="lobby-cols">
          <div class="card rules">
            <div class="card-head">${icon('sparkles')} <h3>Правілы</h3></div>
            <ol>
              <li>Кожны піша пра сябе <b class="t">2 праўды</b> і <b class="l">1 хлусню</b>.</li>
              <li>Па чарзе адзін з нас чытае свае тры факты ўслых.</li>
              <li>Усе астатнія на тэлефоне выбіраюць, што з гэтага хлусня.</li>
              <li><b>+1 бал</b> за правільны адказ. Аўтару <b>+1 бал</b> за кожнага, каго ўдалося падмануць.</li>
            </ol>
          </div>
          <div class="card">
            <div class="card-head">${icon('clock')} <h3>Налады</h3></div>
            <div data-slot="settings"></div>
          </div>
        </div>
      </div>
    </section>`;
  }

  roundHead() {
    const g = this.g;
    const a = this.author;
    return `<div class="turn">
      <span class="turn-ava" style="--h:${hue(a?.id || '')}">${esc(a?.av || '🙂')}</span>
      <div>
        <div class="muted">Раўнд ${g.ri + 1} з ${g.rounds.length} · чарга</div>
        <h1>${esc(a?.name || '')}</h1>
      </div>
    </div>`;
  }

  voteHTML() {
    const g = this.g;
    const R = this.round;
    const a = this.author;
    return `<section class="round vote">
      <div class="splash"><div><span class="muted">Раўнд ${g.ri + 1}</span><b>${esc(a?.av || '')} ${esc(a?.name || '')}</b></div></div>
      ${this.roundHead()}
      <p class="ask">${icon('mic')}<span><b>${esc(a?.name || '')}</b> чытае свае факты. Што з гэтага — <span class="l">хлусня</span>?</span></p>
      ${g.cur.deadline ? `<div class="timer"><div class="timer-bar" data-timer-bar></div><span class="timer-text" data-timer-text>${g.set.timer} с</span></div>` : ''}
      <div class="stmts">
        ${R.st.map((t, i) => `<div class="stmt" style="--i:${i}"><span class="num">${i + 1}</span><p>${esc(t)}</p></div>`).join('')}
      </div>
      <div class="voters">
        <span class="vc" data-slot="vc"></span>
        <div class="voter-row" data-slot="voters"></div>
      </div>
    </section>`;
  }

  revealHTML() {
    const g = this.g;
    const R = this.round;
    const c = g.cur;
    const votes = Object.entries(c.votes);
    const total = votes.length || 1;
    return `<section class="round reveal">
      ${this.roundHead()}
      <div class="stmts">
        ${R.st.map((t, i) => {
          const vs = votes.filter(([, v]) => v.l === i);
          const lie = i === R.lie;
          return `<div class="stmt ${lie ? 'is-lie' : 'is-truth'}" style="--i:${i}">
            <span class="num">${i + 1}</span>
            <p>${esc(t)}</p>
            <span class="verdict">${lie ? `${icon('x')} Хлусня` : `${icon('check')} Праўда`}</span>
            <div class="vbar"><i style="--w:${(vs.length / total) * 100}%"></i><span>${vs.length}</span></div>
            <div class="vavas">${vs.map(([id]) => ava(g.players[id])).join('')}</div>
          </div>`;
        }).join('')}
      </div>
      <div class="reveal-foot">
        <div class="card result">
          ${c.fooled > 0
            ? `<div class="big">🎭</div><div><h3>Удалося падмануць ${people(c.fooled)}!</h3><p class="muted">Аўтар атрымлівае <b class="t">+${pts(c.fooled * RULES.fooled)}</b>. Хлусню знайшлі: ${people(c.found)}.</p></div>`
            : `<div class="big">🔍</div><div><h3>${c.found ? 'Хлусню адгадалі ўсе!' : 'Ніхто не прагаласаваў'}</h3><p class="muted">${c.found ? `Кожны, хто адгадаў, атрымлівае +1 бал (${people(c.found)}).` : 'Балы ў гэтым раўндзе не налічваюцца.'}</p></div>`}
        </div>
        <div class="card leaders">
          <div class="card-head">${icon('trophy')} <h3>Лідары</h3></div>
          <ol class="srows mini">${scoreRows(this.plist, { limit: 5 })}</ol>
        </div>
      </div>
    </section>`;
  }

  finalHTML() {
    const g = this.g;
    return `<section class="final">
      <div class="final-head">
        <span class="badge">${COMPANY.name} · ${COMPANY.event}</span>
        <h1>Вынікі гульні</h1>
        <p class="muted">Дзякуй, каманда ${COMPANY.name}! Цяпер мы ведаем адно пра аднаго крыху больш 🎉</p>
      </div>
      ${podium(this.plist)}
      <div class="final-grid">
        <div class="awards">
          ${(g.awards || []).map((aw, i) => {
            const d = AWARDS[aw.k];
            return `<div class="card award" style="--i:${i}">
              <div class="aw-icon">${d.icon}</div>
              <div class="aw-text"><div class="aw-title">${d.title}</div><div class="muted small">${d.desc}</div></div>
              ${chip(g.players[aw.id])}
            </div>`;
          }).join('')}
        </div>
        <div class="card">
          <div class="card-head">${icon('users')} <h3>Табліца балаў</h3></div>
          <ol class="srows">${scoreRows(this.plist, { limit: 8, deltas: false })}</ol>
        </div>
      </div>
    </section>`;
  }
}
