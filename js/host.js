// Host = the big screen. It is the single source of truth: keeps secrets (who lied, who wrote what)
// locally and only publishes them at reveal time.
import { $, esc, clean, shuffle, clamp, store, coalesce, setHTML, keyed, toast, baseUrl, plural, pick, hue } from './util.js';
import { createHostKeys, loadHostKeys, signState, HostInbox } from './crypto.js';
import { HostLink } from './net.js';
import { AVATARS, REACTIONS, BOT_NAMES, BOT_STATEMENTS, AWARDS, RULES } from './content.js';
import { termBar, chip, ava, netDot, signed, boardRows, IDX, podium, sortByScore } from './ui.js';
import { qrSvg } from './qr.js';
import { confetti, sfx, floatReaction, toggleMute, isMuted, unlockAudio, enableKeepAwake } from './fx.js';

const KEY = (code) => `gbl:host:${code}`;

function newGame(prev) {
  return {
    phase: 'lobby',
    set: prev?.set ?? { timer: 30, author: true, sudo: true, rounds: 0, auto: true },
    players: {},
    kicked: prev?.kicked ?? [],
    rounds: [],
    ri: -1,
    cur: null,
    done: [],
    awards: null,
    seq: prev?.seq ?? 0,
    ep: (prev?.ep ?? 0) + 1,
    created: Date.now(),
  };
}

const freshStats = () => ({ lie: 0, auth: 0, fooled: 0, sudoLost: 0, speed: 0 });

export async function createRoom() {
  const keys = await createHostKeys();
  store.set(KEY(keys.code), { keys: keys.jwk, g: newGame(), t: Date.now() });
  const rooms = store.get('gbl:rooms', []).filter((c) => c !== keys.code);
  store.set('gbl:rooms', [keys.code, ...rooms].slice(0, 5));
  location.href = `?host=${keys.code}`;
}

export function recentRooms() {
  return store.get('gbl:rooms', []).filter((c) => store.get(KEY(c)));
}

export async function runHost(app, code) {
  const saved = store.get(KEY(code));
  if (!saved) {
    app.innerHTML = `<div class="center-msg term">${termBar('~/error')}
      <div class="pad"><p class="err">fatal: room '${esc(code)}' not found on this device</p>
      <p class="dim">Пакой можна весці толькі з таго прылады, дзе ён створаны.</p>
      <a class="btn primary" href="./">$ cd ~</a></div></div>`;
    return;
  }
  const keys = await loadHostKeys(saved.keys);
  const H = new Host(app, keys, saved.g);
  H.boot();
  window.__host = H; // for the curious ones in DevTools 👋
}

class Host {
  constructor(app, keys, g) {
    this.app = app;
    this.keys = keys;
    this.code = keys.code;
    this.g = g;
    this.inbox = new HostInbox(keys);
    this.net = { status: 'connecting', broker: '' };
    this.view = null;
    this.viewKey = '';
    this.lastRx = {};
    this.botTimers = [];
    this.armedEnd = 0;
    this.lastTickSec = -1;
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
          <div class="brand"><span class="g">$</span> git blame <b>--lies</b></div>
          <div class="topbar-mid" data-slot="mid"></div>
          <div class="topbar-right">
            <span class="pill code-pill">room <b>${this.code}</b></span>
            <span class="net" data-slot="net"></span>
            <button class="icon-btn" data-act="mute" title="Гук (M)">${isMuted() ? '🔇' : '🔊'}</button>
            <button class="icon-btn" data-act="fs" title="На ўвесь экран (F)">⛶</button>
          </div>
        </header>
        <main class="stage" data-slot="stage"></main>
        <footer class="controls" data-slot="controls"></footer>
      </div>`;
    this.$stage = $('[data-slot=stage]', this.app);
    this.app.addEventListener('click', (e) => this.onClick(e));
    document.addEventListener('keydown', (e) => this.onKey(e));
    document.addEventListener('pointerdown', unlockAudio, { once: true });
    enableKeepAwake();

    this.link = new HostLink(this.code, {
      onUp: (text) => this.onUp(text),
      onSync: () => this.publish(),
      onStatus: (s, broker) => { this.net = { status: s, broker }; this.renderChrome(); },
    });
    this.link.start(Number(new URLSearchParams(location.search).get('b')) || 0).then(() => this.render(true));

    if (this.g.phase === 'vote' && this.round) this.scheduleBots();
    setInterval(() => this.tick(), 200);
    setInterval(() => this.publish(), 4000); // heartbeat keeps phone clocks & late joiners in sync
    this.render();
  }

  // ---------------- state helpers ----------------

  get plist() { return Object.values(this.g.players).sort((a, b) => a.joined - b.joined); }
  get round() { return this.g.rounds[this.g.ri]; }

  changed() {
    this.persist();
    this.publish();
    this.render();
  }

  pub() {
    const g = this.g;
    const s = {
      v: 1,
      code: this.code,
      kx: this.keys.kxPubB64,
      now: Date.now(),
      seq: ++g.seq,
      ep: g.ep,
      phase: g.phase,
      set: g.set,
      players: this.plist.map((p) => ({
        id: p.id, name: p.name, av: p.av, score: p.score, ready: !!p.sub,
        su: p.su, d: p.d, rk: p.rk, prk: p.prk, bot: !!p.bot,
      })),
      kicked: g.kicked.slice(-100),
      ri: g.ri,
      rn: g.rounds.length,
      done: g.done,
      round: null,
      awards: g.awards,
    };
    const R = this.round;
    if (R && g.cur && ['vote', 'reveal', 'board'].includes(g.phase)) {
      const c = g.cur;
      const r = {
        id: R.sid, st: R.st, dur: c.dur, deadline: c.deadline, cand: c.cand,
        voted: Object.keys(c.votes).filter((id) => c.votes[id].l != null || c.votes[id].a != null),
      };
      if (!g.set.author || g.phase !== 'vote') r.author = R.author;
      if (g.phase !== 'vote') {
        r.lie = R.lie;
        r.votes = Object.fromEntries(Object.entries(c.votes).map(([id, v]) => [id, [v.l, v.a, v.s ? 1 : 0]]));
        r.pts = c.pts;
        r.fooled = c.fooled;
        r.fp = c.fp;
      }
      s.round = r;
    }
    return s;
  }

  ranks() {
    const out = {};
    sortByScore(this.plist).forEach((p, i) => { out[p.id] = i + 1; });
    return out;
  }

  // ---------------- inbound ----------------

  async onUp(text) {
    const res = await this.inbox.open(text);
    if (!res) return;
    this.handle(res.from, res.msg);
  }

  handle(from, m) {
    const g = this.g;
    if (g.kicked.includes(from)) return;
    const p = g.players[from];
    switch (m.t) {
      case 'hi': {
        const name = clean(m.name, 16) || 'anon';
        const av = AVATARS.includes(m.av) ? m.av : '👾';
        if (!p) {
          if (Object.keys(g.players).length >= 200) return; // someone is scripting identities 🙃
          g.players[from] = {
            id: from, name, av, score: 0, joined: Date.now(), sub: null, su: 0, d: 0, rk: 0, prk: 0,
            bot: false, stats: freshStats(),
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
        const first = !p.sub;
        p.sub = { id: clean(m.id, 24) || Math.random().toString(36).slice(2), st };
        if (first) sfx.vote();
        this.changed();
        break;
      }
      case 'vote': {
        const R = this.round;
        const c = g.cur;
        if (!p || g.phase !== 'vote' || !R || !c || m.r !== R.sid || from === R.author) return;
        if (Date.now() > c.deadline + 1500) return;
        const prev = c.votes[from] || { l: null, a: null, s: false, t: 0 };
        const l = [0, 1, 2].includes(m.l) ? m.l : null;
        const a = g.set.author && c.cand.includes(m.a) && m.a !== from ? m.a : null;
        const s = !!m.s && g.set.sudo && p.su < RULES.sudoMax;
        const isNew = prev.l == null && prev.a == null;
        c.votes[from] = { l, a, s, t: l !== prev.l ? Date.now() : prev.t };
        if (isNew) sfx.vote();
        this.changed();
        this.maybeAutoReveal();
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

  eligible() {
    const R = this.round;
    return this.plist.filter((p) => p.id !== R?.author);
  }

  maybeAutoReveal() {
    const g = this.g;
    if (!g.set.auto || g.phase !== 'vote') return;
    const voted = Object.values(g.cur.votes).filter((v) => v.l != null).length;
    const need = this.eligible().length;
    if (need > 0 && voted >= need) {
      clearTimeout(this.autoT);
      const ri = g.ri;
      this.autoT = setTimeout(() => { if (g.phase === 'vote' && g.ri === ri) this.reveal(); }, 1400);
    }
  }

  // ---------------- game flow ----------------

  start() {
    const g = this.g;
    const authors = this.plist.filter((p) => p.sub);
    if (authors.length < 2) { toast('Трэба мінімум 2 гульцы з фактамі', 'warn'); return; }
    let list = shuffle(authors);
    if (g.set.rounds) list = list.slice(0, g.set.rounds);
    g.rounds = list.map((p) => {
      const order = shuffle([0, 1, 2]);
      return { sid: p.sub.id, author: p.id, st: order.map((i) => p.sub.st[i]), lie: order.indexOf(2) };
    });
    for (const p of this.plist) { p.score = 0; p.su = 0; p.d = 0; p.rk = 0; p.prk = 0; p.stats = freshStats(); }
    g.done = [];
    g.awards = null;
    sfx.start();
    this.startRound(0);
  }

  startRound(i) {
    const g = this.g;
    g.ri = i;
    const now = Date.now();
    const dur = g.set.timer * 1000;
    g.cur = {
      start: now, dur, deadline: now + dur, votes: {}, pts: {}, fooled: 0, fp: 0,
      cand: this.plist.filter((p) => p.sub && !g.done.includes(p.id)).map((p) => p.id),
    };
    g.phase = 'vote';
    this.lastTickSec = -1;
    this.changed();
    this.scheduleBots();
  }

  addTime(sec) {
    const c = this.g.cur;
    if (this.g.phase !== 'vote' || !c) return;
    c.deadline += sec * 1000;
    c.dur += sec * 1000;
    this.changed();
  }

  reveal() {
    const g = this.g;
    const R = this.round;
    const c = g.cur;
    if (g.phase !== 'vote' || !R) return;
    clearTimeout(this.autoT);
    this.botTimers.forEach(clearTimeout);
    const before = this.ranks();
    const author = g.players[R.author];
    let fooled = 0;
    for (const p of this.plist) p.d = 0;
    for (const [pid, v] of Object.entries(c.votes)) {
      const p = g.players[pid];
      if (!p || pid === R.author) continue;
      const sudo = v.s && g.set.sudo && p.su < RULES.sudoMax && v.l != null;
      let lp = 0, ap = 0, sp = 0;
      if (v.l === R.lie) {
        sp = Math.round(RULES.speed * clamp((c.deadline - v.t) / c.dur, 0, 1));
        lp = (RULES.lie + sp) * (sudo ? 2 : 1);
        p.stats.lie++;
        p.stats.speed += sp;
      } else if (v.l != null) {
        fooled++;
        if (sudo) { lp = -RULES.sudoLoss; p.stats.sudoLost += RULES.sudoLoss; }
      }
      if (sudo) p.su++;
      const candForMe = c.cand.filter((x) => x !== pid);
      if (g.set.author && v.a === R.author && candForMe.length > 1) { ap = RULES.author; p.stats.auth++; }
      p.score += lp + ap;
      p.d = lp + ap;
      c.pts[pid] = [lp, ap, sudo ? 1 : 0, sp];
    }
    c.fooled = fooled;
    c.fp = fooled * RULES.fooled;
    if (author) {
      author.score += c.fp;
      author.d = c.fp;
      author.stats.fooled += fooled;
    }
    const after = this.ranks();
    for (const p of this.plist) { p.prk = g.ri === 0 ? 0 : before[p.id]; p.rk = after[p.id]; }
    g.done = [...g.done, R.author];
    g.phase = 'reveal';
    sfx.reveal();
    setTimeout(() => sfx.bug(), 1300);
    this.changed();
  }

  finish() {
    const g = this.g;
    const ps = this.plist;
    const best = (fn) => {
      let top = null;
      for (const p of ps) { const v = fn(p); if (v > 0 && (!top || v > top.v)) top = { id: p.id, v }; }
      return top;
    };
    const aw = [];
    const add = (k, fn) => { const b = best(fn); if (b) aw.push({ k, ...b }); };
    add('liar', (p) => p.stats.fooled);
    add('detector', (p) => p.stats.lie);
    if (g.set.author) add('blame', (p) => p.stats.auth);
    add('speed', (p) => p.stats.speed);
    add('yolo', (p) => p.stats.sudoLost);
    g.awards = aw;
    g.phase = 'final';
    this.botTimers.forEach(clearTimeout);
    sfx.win();
    this.changed();
    setTimeout(() => confetti(6000), 600);
  }

  next() {
    const g = this.g;
    switch (g.phase) {
      case 'lobby': this.start(); break;
      case 'vote': this.reveal(); break;
      case 'reveal': g.phase = 'board'; this.changed(); break;
      case 'board':
        if (g.ri + 1 < g.rounds.length) this.startRound(g.ri + 1);
        else this.finish();
        break;
      default: break;
    }
  }

  newGame() {
    const old = this.g;
    const g = newGame(old);
    for (const p of Object.values(old.players)) {
      if (p.bot) continue;
      g.players[p.id] = { ...p, score: 0, sub: null, su: 0, d: 0, rk: 0, prk: 0, stats: freshStats() };
    }
    this.g = g;
    this.changed();
  }

  kick(id) {
    const g = this.g;
    if (g.phase !== 'lobby' || !g.players[id]) return;
    const p = g.players[id];
    delete g.players[id];
    if (!p.bot) g.kicked.push(id);
    toast(`kill -9 ${p.name}`, 'warn');
    this.changed();
  }

  // ---------------- demo bots ----------------

  addBots(n = 3) {
    const g = this.g;
    if (g.phase !== 'lobby') return;
    const used = new Set(this.plist.map((p) => p.name));
    for (let k = 0; k < n; k++) {
      const names = BOT_NAMES.filter((x) => !used.has(x));
      const name = names.length ? pick(names) : `bot_${Math.random().toString(36).slice(2, 6)}`;
      used.add(name);
      const id = `bot${Math.random().toString(36).slice(2, 10)}`;
      g.players[id] = {
        id, name, av: pick(AVATARS), score: 0, joined: Date.now() + k, su: 0, d: 0, rk: 0, prk: 0, bot: true,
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
    for (const p of this.plist) {
      if (!p.bot || p.id === R.author || g.cur.votes[p.id]) continue;
      const delay = 1500 + Math.random() * g.cur.dur * 0.7;
      this.botTimers.push(setTimeout(() => {
        if (g.phase !== 'vote') return;
        const smart = Math.random() < 0.45;
        const others = g.cur.cand.filter((x) => x !== p.id);
        this.handle(p.id, {
          t: 'vote', r: R.sid,
          l: smart ? R.lie : (Math.random() * 3) | 0,
          a: others.length ? (Math.random() < 0.35 ? R.author : pick(others)) : null,
          s: Math.random() < 0.15,
        });
        if (Math.random() < 0.3) floatReaction(pick(REACTIONS), p.name);
      }, delay));
    }
  }

  // ---------------- input ----------------

  onClick(e) {
    const el = e.target.closest('[data-act]');
    if (!el) return;
    unlockAudio();
    const act = el.dataset.act;
    const g = this.g;
    switch (act) {
      case 'next': this.next(); break;
      case 'mute': el.textContent = toggleMute() ? '🔇' : '🔊'; break;
      case 'fs':
        if (document.fullscreenElement) document.exitFullscreen?.();
        else document.documentElement.requestFullscreen?.().catch(() => {});
        break;
      case 'set': {
        const k = el.dataset.k;
        let v = el.dataset.v;
        if (['timer', 'rounds'].includes(k)) v = Number(v);
        else v = v === 'true';
        g.set = { ...g.set, [k]: v };
        this.changed();
        break;
      }
      case 'bots': this.addBots(3); break;
      case 'kick': this.kick(el.dataset.id); break;
      case 'time': this.addTime(15); break;
      case 'end':
        if (Date.now() - this.armedEnd < 3000) { this.armedEnd = 0; this.finish(); }
        else {
          this.armedEnd = Date.now();
          el.textContent = 'Пэўна? Яшчэ раз';
          setTimeout(() => { const c = $('[data-slot=controls]', this.app); if (c) c._html = null; this.render(); }, 3000);
        }
        break;
      case 'new': this.newGame(); break;
      case 'copy':
        navigator.clipboard?.writeText(this.joinUrl).then(() => toast('Спасылка скапіравана', 'ok'));
        break;
      default: break;
    }
  }

  onKey(e) {
    if (e.target.closest('input,textarea')) return;
    if (e.key === ' ' || e.key === 'Enter' || e.key === 'ArrowRight') {
      e.preventDefault();
      unlockAudio();
      this.next();
    } else if (e.key === 'f' || e.key === 'F') {
      $('[data-act=fs]', this.app)?.click();
    } else if (e.key === 'm' || e.key === 'M') {
      $('[data-act=mute]', this.app)?.click();
    }
  }

  tick() {
    const g = this.g;
    if (g.phase === 'vote' && g.cur) {
      const left = g.cur.deadline - Date.now();
      if (left <= 0) { this.reveal(); return; }
      const sec = Math.ceil(left / 1000);
      if (sec <= 5 && sec !== this.lastTickSec) { this.lastTickSec = sec; sfx.tick(); }
      const bar = $('[data-timer-bar]', this.app);
      if (bar) {
        bar.style.transform = `scaleX(${clamp(left / g.cur.dur, 0, 1)})`;
        bar.parentElement.classList.toggle('urgent', sec <= 5);
      }
      const t = $('[data-timer-text]', this.app);
      if (t) t.textContent = `${sec}s`;
    }
  }

  // ---------------- rendering ----------------

  renderChrome() {
    setHTML($('[data-slot=net]', this.app), netDot(this.net.status, this.net.broker));
  }

  render(force = false) {
    const g = this.g;
    this.renderChrome();
    const key = `${g.phase}:${g.ri}:${g.ep}`;
    if (key !== this.viewKey || force) {
      const fresh = key !== this.viewKey;
      this.viewKey = key;
      if (fresh || !this.$stage.firstElementChild) {
        this.$stage.innerHTML = this.stageHTML();
        this.$stage.dataset.phase = g.phase;
      }
    }
    this.updateStage();
    setHTML($('[data-slot=controls]', this.app), this.controlsHTML());
    setHTML($('[data-slot=mid]', this.app), g.phase === 'lobby' || g.phase === 'final' ? ''
      : `<span class="dim">раўнд</span> <b>${g.ri + 1}</b><span class="dim">/${g.rounds.length}</span>`);
  }

  controlsHTML() {
    const g = this.g;
    const ready = this.plist.filter((p) => p.sub).length;
    const kbd = '<kbd>Space</kbd>';
    const end = '<button class="btn ghost sm" data-act="end">✕ Скончыць</button>';
    switch (g.phase) {
      case 'lobby':
        return `<div class="ctl-hint">${ready < 2 ? '// чакаем мінімум 2 гульцоў з фактамі' : `// ${ready} ${plural(ready, 'набор фактаў', 'наборы фактаў', 'набораў фактаў')} гатова`}</div>
          <button class="btn primary lg" data-act="next" ${ready < 2 ? 'disabled' : ''}>▶ git push --start ${kbd}</button>`;
      case 'vote':
        return `${end}<button class="btn ghost" data-act="time">+15s</button>
          <button class="btn primary lg" data-act="next">⏭ Паказаць адказ ${kbd}</button>`;
      case 'reveal':
        return `${end}<button class="btn primary lg" data-act="next">→ Лідарборд ${kbd}</button>`;
      case 'board':
        return `${end}<button class="btn primary lg" data-act="next">${g.ri + 1 < g.rounds.length ? '→ Наступны раўнд' : '🏁 Фінал'} ${kbd}</button>`;
      case 'final':
        return `<a class="btn ghost" href="./">⌂ На галоўную</a><button class="btn primary lg" data-act="new">↺ Новая гульня</button>`;
      default:
        return '';
    }
  }

  stageHTML() {
    const g = this.g;
    switch (g.phase) {
      case 'lobby': return this.lobbyHTML();
      case 'vote': return this.voteHTML();
      case 'reveal': return this.revealHTML();
      case 'board': return this.boardHTML();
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
            <i>${esc(p.av)}</i><b>${esc(p.name)}</b>
            <span class="st">${p.sub ? '✓ pushed' : '⌨ піша…'}</span>
            <button class="kick" data-act="kick" data-id="${esc(p.id)}" title="Выдаліць">×</button>
          </div>`);
      } else {
        setHTML(grid, '<div class="empty">$ watch -n1 players<br><span class="dim">// пакуль нікога… скануй QR 👉</span></div>');
      }
      setHTML(s('progress'), ps.length
        ? `<div class="bar"><i style="width:${(ready / ps.length) * 100}%"></i></div><span>${ready}/${ps.length} commits pushed</span>`
        : '');
      setHTML(s('settings'), this.settingsHTML());
      const qr = s('qr');
      if (qr && qr.dataset.url !== this.joinUrl) {
        qr.dataset.url = this.joinUrl;
        qr.innerHTML = qrSvg(this.joinUrl);
        setHTML(s('url'), `${esc(this.joinUrl.replace(/^https?:\/\//, '').replace(this.code, ''))}<b>${this.code}</b>`);
      }
    } else if (g.phase === 'vote') {
      const c = g.cur;
      const voters = this.plist.filter((p) => c.votes[p.id] && (c.votes[p.id].l != null || c.votes[p.id].a != null));
      setHTML(s('vc'), `${voters.length}/${this.eligible().length}`);
      keyed(s('voters'), voters, (p) => p.id, (p) => ava(p, 'pop'));
    }
  }

  settingsHTML() {
    const st = this.g.set;
    const seg = (k, opts) => opts.map(([v, label]) =>
      `<button class="seg ${st[k] === v ? 'on' : ''}" data-act="set" data-k="${k}" data-v="${v}">${label}</button>`).join('');
    return `<div class="cfg">
      <div class="cfg-line"><span class="k">"timer"</span>: ${seg('timer', [[20, '20'], [30, '30'], [45, '45'], [60, '60']])}<span class="cm">// сек</span></div>
      <div class="cfg-line"><span class="k">"rounds"</span>: ${seg('rounds', [[0, 'усе'], [5, '5'], [10, '10'], [15, '15'], [20, '20']])}</div>
      <div class="cfg-line"><span class="k">"gitBlame"</span>: ${seg('author', [[true, 'true'], [false, 'false']])}<span class="cm">// угадваць аўтара</span></div>
      <div class="cfg-line"><span class="k">"sudo"</span>: ${seg('sudo', [[true, 'true'], [false, 'false']])}<span class="cm">// ×2 або −${RULES.sudoLoss}</span></div>
      <div class="cfg-line"><span class="k">"autoReveal"</span>: ${seg('auto', [[true, 'true'], [false, 'false']])}<span class="cm">// калі ўсе адказалі</span></div>
      <div class="cfg-line demo"><span class="cm">// адзін? паспрабуй з ботамі →</span> <button class="seg" data-act="bots">+3 🤖</button></div>
    </div>`;
  }

  lobbyHTML() {
    return `<section class="lobby">
      <div class="term join-panel">
        ${termBar('~/join — scan me')}
        <div class="join-body">
          <div class="qr" data-slot="qr"></div>
          <button class="join-url" data-act="copy" title="Скапіраваць" data-slot="url"></button>
          <div class="join-code">${[...this.code].map((ch) => `<span>${ch}</span>`).join('')}</div>
          <p class="hint">Скануй QR або адкрый сайт і ўвядзі код пакоя</p>
        </div>
      </div>
      <div class="lobby-side">
        <div class="term players-panel">
          ${termBar('~/players — <b data-slot="count">0</b> online')}
          <div class="players-grid" data-slot="players"></div>
          <div class="progress" data-slot="progress"></div>
        </div>
        <div class="term">
          ${termBar('~/config.json')}
          <div data-slot="settings"></div>
        </div>
      </div>
    </section>`;
  }

  roundHead(R, c) {
    const g = this.g;
    const author = g.players[R.author];
    const q = g.set.author
      ? '<h2 class="round-q">Дзе хлусня? <span class="dim">І хто аўтар?</span></h2>'
      : `<h2 class="round-q">Факты пра ${chip(author)} <span class="dim">— дзе хлусня?</span></h2>`;
    void c;
    return `<div class="round-head">
      <div class="round-no"><span class="cm">// раўнд</span> <b>${g.ri + 1}</b><span class="dim">/${g.rounds.length}</span></div>
      ${q}
    </div>`;
  }

  voteHTML() {
    const g = this.g;
    const R = this.round;
    const c = g.cur;
    return `<section class="round vote">
      <div class="round-splash"><span>ROUND ${g.ri + 1}</span></div>
      ${this.roundHead(R, c)}
      <div class="timer"><div class="timer-bar" data-timer-bar></div><span class="timer-text" data-timer-text>${g.set.timer}s</span></div>
      <div class="stmts">
        ${R.st.map((t, i) => `<div class="stmt" style="--i:${i}"><span class="idx">${IDX[i]}</span><p>${esc(t)}</p></div>`).join('')}
      </div>
      <div class="voters">
        <span class="dim">галасы: <b data-slot="vc">0</b></span>
        <div class="voter-row" data-slot="voters"></div>
      </div>
    </section>`;
  }

  revealHTML() {
    const g = this.g;
    const R = this.round;
    const c = g.cur;
    const author = g.players[R.author];
    const votes = Object.entries(c.votes).filter(([, v]) => v.l != null);
    const total = votes.length || 1;
    const authorGuessed = Object.values(c.votes).filter((v) => v.a === R.author).length;
    const gains = this.plist.filter((p) => p.d > 0 && p.id !== R.author).sort((a, b) => b.d - a.d).slice(0, 6);
    return `<section class="round reveal">
      ${this.roundHead(R, c)}
      <div class="stmts">
        ${R.st.map((t, i) => {
          const vs = votes.filter(([, v]) => v.l === i);
          const lie = i === R.lie;
          return `<div class="stmt ${lie ? 'is-lie' : 'is-truth'}" style="--i:${i}">
            <span class="idx">${IDX[i]}</span>
            <p>${esc(t)}</p>
            <span class="verdict">${lie ? '<b>false</b> // 🐛 ХЛУСНЯ' : '<b>true</b>'}</span>
            <div class="vbar"><i style="--w:${(vs.length / total) * 100}%"></i><span>${vs.length}</span></div>
            <div class="vavas">${vs.map(([id]) => ava(g.players[id])).join('')}</div>
            ${lie ? '<div class="stack">Uncaught LieError: statement is false<br>&nbsp;&nbsp;at brain.trust (colleague.js:1337)</div>' : ''}
          </div>`;
        }).join('')}
      </div>
      <div class="reveal-foot">
        <div class="blame term">
          ${termBar('$ git blame')}
          <div class="pad">
            <div class="blame-who">${chip(author, 'xl')}</div>
            <div class="blame-stats">
              ${g.set.author ? `<span>🕵️ аўтара ўгадалі: <b>${authorGuessed}</b></span>` : ''}
              <span>🎭 падманута: <b>${c.fooled}</b> → <b class="g">${signed(c.fp)}</b></span>
            </div>
          </div>
        </div>
        <div class="gains term">
          ${termBar('$ git log --oneline')}
          <ul class="pad">${gains.length ? gains.map((p) => `<li>${ava(p)} <span class="gname">${esc(p.name)}</span> <b class="g">${signed(p.d)}</b>${c.pts[p.id]?.[2] ? ' <em class="sudo">sudo</em>' : ''}</li>`).join('') : '<li class="dim">// ніхто не знайшоў хлусню 😈</li>'}</ul>
        </div>
      </div>
    </section>`;
  }

  boardHTML() {
    return `<section class="board">
      <h2 class="title"><span class="cm">$</span> sort -k score -r leaderboard.csv</h2>
      <ol class="brows">${boardRows(this.plist, { limit: 10 })}</ol>
    </section>`;
  }

  finalHTML() {
    const g = this.g;
    return `<section class="final">
      <h2 class="title"><span class="g">✓</span> Merged to <b>main</b></h2>
      ${podium(this.plist)}
      <div class="awards">
        ${(g.awards || []).map((a, i) => {
          const d = AWARDS[a.k];
          const p = g.players[a.id];
          return `<div class="award term" style="--i:${i}">
            <div class="aw-icon">${d.icon}</div>
            <div class="aw-title">${d.title}</div>
            <div class="aw-desc">${d.desc}</div>
            ${chip(p)} <span class="aw-v">${a.v}</span>
          </div>`;
        }).join('')}
      </div>
    </section>`;
  }
}
