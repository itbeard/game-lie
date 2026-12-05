// Player = a phone. Renders whatever the (signed) host state says, sends encrypted actions back,
// and keeps re-sending until the host state confirms them (flaky mobile networks).
import { $, esc, clean, store, setHTML, toast, randId, params, hue } from './util.js';
import { PlayerCrypto, openState } from './crypto.js';
import { PlayerLink } from './net.js';
import { AVATARS, REACTIONS, IDEAS, AWARDS, RULES, COMPANY } from './content.js';
import { icon, logo, chip, ava, netNote, scoreRows, podium, pts, people, rankOf } from './ui.js';
import { buzz, enableKeepAwake, confetti } from './fx.js';

export async function runPlayer(app, code) {
  const P = new Player(app, code);
  await P.boot();
  window.__player = P;
}

class Player {
  constructor(app, code) {
    this.app = app;
    this.code = code;
    this.key = `gbl:p2:${code}`;
    this.me = store.get(this.key, {});
    this.S = null;
    this.offset = null;
    this.net = 'connecting';
    this.sel = null; // { r, l, dirty }
    this.editing = false;
    this.throttle = {};
    this.viewKey = '';
    this.lastSec = -1;
    this.celebrated = '';
  }

  save() { store.set(this.key, this.me); }

  async boot() {
    document.body.classList.add('is-player');
    this.pc = await PlayerCrypto.load(this.me.jwk);
    this.me.jwk = this.pc.jwk;
    if (!this.me.name) {
      const prof = store.get('gbl:me', {});
      this.me.draftName = this.me.draftName || prof.name || '';
      this.me.av = this.me.av || prof.av || AVATARS[crypto.getRandomValues(new Uint32Array(1))[0] % AVATARS.length];
    }
    this.save();

    this.app.innerHTML = `
      <div class="player-shell">
        <header class="ptop">
          ${logo('sm')}
          <span class="me" data-slot="me"></span>
          <span data-slot="net"></span>
        </header>
        <main class="pmain" data-slot="main"></main>
        <footer class="rxbar" data-slot="rx"></footer>
      </div>`;
    this.$main = $('[data-slot=main]', this.app);
    this.app.addEventListener('click', (e) => this.onClick(e));
    this.app.addEventListener('submit', (e) => this.onSubmit(e));
    this.app.addEventListener('input', (e) => this.onInput(e));

    this.link = new PlayerLink(this.code, {
      onState: (text) => this.onState(text),
      onStatus: (s) => {
        this.net = s;
        setHTML($('[data-slot=net]', this.app), netNote(s));
        if (!this.S) this.render();
        if (s === 'online') this.reconcile(true);
      },
    });
    if (this.me.name) enableKeepAwake();
    this.link.start(Number(params().get('b')) || 0);
    setInterval(() => this.tick(), 200);
    setInterval(() => this.reconcile(), 1500);
    this.render();
  }

  // ---------------- state ----------------

  async onState(text) {
    const st = await openState(this.code, text);
    if (!st || st.v !== 2) return false;
    if (this.S && st.ep === this.S.ep && st.seq <= this.S.seq) return true;
    const off = st.now - Date.now();
    this.offset = this.offset == null ? off : Math.max(this.offset, off);
    if (this.S && this.S.ep !== st.ep) this.editing = false;
    this.S = st;
    this.render();
    this.reconcile();
    return true;
  }

  get myP() { return this.S?.players.find((p) => p.id === this.pc.id) || null; }
  get kicked() { return !!this.S?.kicked?.includes(this.pc.id); }
  get isAuthor() { return !!this.S?.round && this.S.round.author === this.pc.id; }
  author() { return this.S?.players.find((p) => p.id === this.S.round?.author) || null; }
  hostNow() { return Date.now() + (this.offset || 0); }

  async send(obj) {
    if (!this.S) return false;
    try {
      return this.link.send(await this.pc.seal(this.code, this.S.kx, obj));
    } catch {
      return false;
    }
  }

  every(name, ms) {
    const now = Date.now();
    if (now - (this.throttle[name] || 0) < ms) return false;
    this.throttle[name] = now;
    return true;
  }

  /** Make the host's view of me match my local intent. */
  reconcile(force = false) {
    const S = this.S;
    if (!S || !this.me.name || this.kicked) return;
    const me = this.myP;
    const gap = force ? 0 : 2500;
    if ((!me || me.name !== this.me.name || me.av !== this.me.av) && this.every('hi', gap)) {
      this.send({ t: 'hi', name: this.me.name, av: this.me.av });
    }
    if (S.phase === 'lobby' && me && !me.ready && this.me.sub?.ep === S.ep && !this.editing && this.every('sub', gap)) {
      this.send({ t: 'sub', id: this.me.sub.id, st: this.me.sub.st });
    }
    if (S.phase === 'vote' && this.sel?.r === S.round?.id && this.sel.l != null) {
      const confirmed = S.round.voted.includes(this.pc.id);
      if ((this.sel.dirty || !confirmed) && this.every('vote', force ? 0 : 1800)) this.pushVote();
    }
  }

  async pushVote() {
    const s = this.sel;
    if (await this.send({ t: 'vote', r: s.r, l: s.l })) s.dirty = false;
  }

  // ---------------- input ----------------

  onInput(e) {
    const t = e.target;
    if (t.name?.startsWith('st')) {
      this.me.draft = [0, 1, 2].map((i) => $(`[name=st${i}]`, this.app)?.value || '');
      this.save();
      const n = $(`[data-count=${t.name}]`, this.app);
      if (n) n.textContent = `${t.value.length}/140`;
    } else if (t.name === 'name') {
      this.me.draftName = t.value;
      this.save();
    }
  }

  onSubmit(e) {
    e.preventDefault();
    const f = e.target;
    if (f.dataset.form === 'join') {
      const name = clean(f.elements.namedItem('name').value, 18);
      if (!name) { toast('Напішыце, калі ласка, сваё імя', 'warn'); return; }
      this.me.name = name;
      store.set('gbl:me', { name, av: this.me.av });
      this.save();
      enableKeepAwake();
      this.reconcile(true);
      this.render();
    } else if (f.dataset.form === 'sub') {
      const st = [0, 1, 2].map((i) => clean(f.elements.namedItem(`st${i}`).value, 140));
      if (st.some((s) => s.length < 2)) { toast('Запоўніце ўсе тры палі', 'warn'); return; }
      this.me.sub = { id: randId(12), st, ep: this.S?.ep };
      this.editing = false;
      this.save();
      this.throttle.sub = 0;
      this.send({ t: 'sub', id: this.me.sub.id, st });
      buzz(30);
      this.render();
    }
  }

  onClick(e) {
    const el = e.target.closest('[data-act]');
    if (!el) return;
    const S = this.S;
    switch (el.dataset.act) {
      case 'av':
        this.me.av = el.dataset.v;
        this.save();
        this.$main.querySelectorAll('.av-opt').forEach((b) => b.classList.toggle('on', b === el));
        break;
      case 'rename':
        this.me.draftName = this.me.name;
        this.me.name = '';
        this.save();
        this.render();
        break;
      case 'idea': {
        const i = (Number(el.dataset.i) + 1) % IDEAS.length;
        el.dataset.i = i;
        $('[data-slot=idea]', this.app).textContent = IDEAS[i];
        break;
      }
      case 'edit':
        this.editing = true;
        this.render();
        break;
      case 'lie': {
        if (!S || S.phase !== 'vote' || this.isAuthor) return;
        this.sel = { r: S.round.id, l: Number(el.dataset.i), dirty: true };
        buzz(12);
        this.pushVote();
        this.render();
        break;
      }
      case 'rx': {
        if (!this.every('rx', 500)) return;
        this.send({ t: 'rx', e: Number(el.dataset.i) });
        el.classList.remove('boom');
        void el.offsetWidth;
        el.classList.add('boom');
        buzz(8);
        break;
      }
      default: break;
    }
  }

  tick() {
    const S = this.S;
    if (!S || S.phase !== 'vote' || !S.round?.deadline) return;
    const left = S.round.deadline - this.hostNow();
    const sec = Math.max(0, Math.ceil(left / 1000));
    const bar = $('[data-timer-bar]', this.app);
    if (bar) {
      bar.style.transform = `scaleX(${Math.max(0, Math.min(1, left / S.round.dur))})`;
      bar.parentElement.classList.toggle('urgent', sec <= 10);
    }
    const t = $('[data-timer-text]', this.app);
    if (t) t.textContent = `${sec} с`;
    const undecided = !this.isAuthor && !(this.sel?.r === S.round.id && this.sel.l != null);
    if (undecided && sec <= 3 && sec > 0 && sec !== this.lastSec) { this.lastSec = sec; buzz(15); }
  }

  // ---------------- rendering ----------------

  viewName() {
    const S = this.S;
    if (!S) return 'wait';
    if (this.kicked) return 'kicked';
    if (!this.me.name) return 'join';
    // Lobby works optimistically: if the host's phone is asleep, people can still write their
    // facts; reconcile() delivers name + facts as soon as the host is back.
    if (S.phase === 'lobby') return (this.me.sub?.ep === S.ep && !this.editing) ? 'lobby-done' : 'lobby-form';
    if (!this.myP) return 'wait-join';
    if (S.phase === 'vote') return this.isAuthor ? 'author' : 'vote';
    return S.phase;
  }

  render() {
    const S = this.S;
    const v = this.viewName();
    const key = `${v}:${S?.ep ?? ''}:${S?.ri ?? ''}`;
    if (key !== this.viewKey) {
      this.viewKey = key;
      this.$main.innerHTML = this.viewHTML(v);
      this.$main.dataset.view = v;
      window.scrollTo({ top: 0 });
      this.onEnter(v);
    }
    this.update(v);
    const me = this.myP;
    setHTML($('[data-slot=me]', this.app), me
      ? `${ava(me)}<b>${esc(me.name)}</b>${S.phase !== 'lobby' ? `<span class="score">${pts(me.score)}</span>` : ''}`
      : '');
    const showRx = me && S.phase !== 'lobby';
    setHTML($('[data-slot=rx]', this.app), showRx
      ? REACTIONS.map((e, i) => `<button class="rx-btn" data-act="rx" data-i="${i}" aria-label="Рэакцыя ${e}">${e}</button>`).join('')
      : '');
    document.body.classList.toggle('has-rx', !!showRx);
  }

  onEnter(v) {
    const S = this.S;
    if (v === 'reveal') {
      const r = S.round;
      const good = r.author === this.pc.id ? r.fooled > 0 : r.votes?.[this.pc.id] === r.lie;
      buzz(good ? [40, 60, 40] : 160);
    }
    if (v === 'final' && this.celebrated !== `${S.ep}`) {
      this.celebrated = `${S.ep}`;
      const rank = rankOf(S.players, this.pc.id);
      if (rank && rank <= 3) confetti(5000);
    }
  }

  viewHTML(v) {
    switch (v) {
      case 'wait': return this.waitHTML();
      case 'wait-join': return '<div class="card center pcard"><div class="spinner"></div><p>Далучаемся да гульні…</p></div>';
      case 'kicked': return `<div class="card center pcard"><div class="big-emoji">👋</div><h2>Вас выдалілі з гульні</h2><p class="muted">Калі гэта памылка, звярніцеся да вядучай.</p><a class="btn" href="./">${icon('home')} На галоўную</a></div>`;
      case 'join': return this.joinHTML();
      case 'lobby-form': return this.formHTML();
      case 'lobby-done': return this.doneHTML();
      case 'vote': return this.voteHTML();
      case 'author': return this.authorHTML();
      case 'reveal': return this.revealHTML();
      case 'final': return this.finalHTML();
      default: return '';
    }
  }

  update(v) {
    const S = this.S;
    const s = (n) => $(`[data-slot=${n}]`, this.$main);
    if (v === 'wait') {
      setHTML(s('status'), this.net === 'notfound'
        ? `Гульня з кодам <b>${esc(this.code)}</b> пакуль не знойдзена. Праверце код або крыху пачакайце: мы шукаем далей.`
        : `Падключаемся да гульні <b>${esc(this.code)}</b>…`);
    }
    if (v === 'lobby-form' || v === 'lobby-done') {
      const total = S.players.length;
      const ready = S.players.filter((p) => p.ready).length;
      setHTML(s('room'), v === 'lobby-done' && !this.myP?.ready
        ? `${icon('clock')} Перадаём факты вядучай…`
        : `${icon('users')} Ужо ў гульні: <b>${total}</b> · гатовыя: <b>${ready}</b>`);
    }
    if (v === 'vote') {
      const r = S.round;
      const sel = this.sel?.r === r.id ? this.sel : {};
      setHTML(s('stmts'), r.st.map((t, i) => `<button class="stmt tap ${sel.l === i ? 'sel' : ''}" data-act="lie" data-i="${i}">
        <span class="num">${i + 1}</span><p>${esc(t)}</p>${sel.l === i ? `<span class="mark">${icon('x')} Мой адказ: хлусня</span>` : ''}</button>`).join(''));
      const confirmed = r.voted.includes(this.pc.id);
      setHTML(s('status'), sel.l == null
        ? '<span class="muted">Націсніце на факт, які лічыце хлуснёй</span>'
        : confirmed && !sel.dirty
          ? `<span class="t">${icon('check')} Адказ прыняты</span><span class="muted">Можна змяніць, пакуль ідзе час</span>`
          : '<span class="muted">Адпраўляем…</span>');
    }
    if (v === 'author') {
      setHTML(s('votes'), `${S.round.voted.length} з ${Math.max(0, S.players.length - 1)}`);
    }
  }

  waitHTML() {
    return `<div class="card center pcard">
      <div class="spinner"></div>
      <p data-slot="status"></p>
      <p class="muted small">Калі гэта доўжыцца больш за хвіліну, праверце, ці адкрыты экран гульні ў вядучай.</p>
    </div>`;
  }

  joinHTML() {
    return `<form class="card pcard" data-form="join">
      <span class="badge">${COMPANY.name} · ${COMPANY.event}</span>
      <h2>2 праўды і 1 хлусня</h2>
      <p class="muted">Вітаем у гульні! Як вас завуць?</p>
      <label class="lbl" for="name">Імя</label>
      <input class="inp" id="name" name="name" maxlength="18" autocomplete="given-name" placeholder="Ваша імя" value="${esc(this.me.draftName || '')}" required>
      <label class="lbl">Выберыце аватар</label>
      <div class="av-grid">${AVATARS.map((a) => `<button type="button" class="av-opt ${a === this.me.av ? 'on' : ''}" data-act="av" data-v="${a}">${a}</button>`).join('')}</div>
      <button class="btn primary lg block" type="submit">Далучыцца ${icon('arrow')}</button>
    </form>`;
  }

  formHTML() {
    const d = this.editing && this.me.sub ? this.me.sub.st : (this.me.draft || ['', '', '']);
    const field = (i, cls, label, ph) => `
      <div class="fld ${cls}">
        <label for="st${i}"><span>${label}</span><em data-count="st${i}">${(d[i] || '').length}/140</em></label>
        <textarea id="st${i}" name="st${i}" maxlength="140" rows="2" placeholder="${ph}">${esc(d[i] || '')}</textarea>
      </div>`;
    const ideaI = (Math.random() * IDEAS.length) | 0;
    return `<form class="card pcard" data-form="sub">
      <h2>Напішыце 3 факты пра сябе</h2>
      <p class="muted">Два з іх — праўда, адзін — хлусня. Калегі будуць адгадваць, дзе хлусня, таму зрабіце яе праўдападобнай 😉</p>
      ${field(0, 'truth', `${icon('check')} Праўда`, 'Нешта сапраўднае, але нечаканае')}
      ${field(1, 'truth', `${icon('check')} Яшчэ адна праўда`, 'Яшчэ адзін факт пра вас')}
      ${field(2, 'lie', `${icon('x')} Хлусня`, 'Пераканаўчая выдумка')}
      <button type="button" class="idea" data-act="idea" data-i="${ideaI}">${icon('bulb')}<span><small>Ідэя (націсніце, каб змяніць)</small><span data-slot="idea">${IDEAS[ideaI]}</span></span></button>
      <button class="btn primary lg block" type="submit">${icon('check')} Гатова</button>
      <p class="room-info" data-slot="room"></p>
    </form>`;
  }

  doneHTML() {
    const st = this.me.sub?.st || [];
    return `<div class="card pcard">
      <div class="big-emoji">🙌</div>
      <h2>Дзякуй, факты захаваныя!</h2>
      <p class="muted">Чакаем, пакуль вядучая пачне гульню. Да гэтага моманту факты можна змяніць.</p>
      ${this.mineList(st, 2)}
      <div class="row2">
        <button class="btn" data-act="edit">${icon('pencil')} Змяніць факты</button>
        <button class="btn ghost" data-act="rename">${esc(this.me.av)} Змяніць імя</button>
      </div>
      <p class="room-info" data-slot="room"></p>
    </div>
    <div class="card pcard rules-mini">
      <h3>Як гуляем</h3>
      <ol>
        <li>Па чарзе на экране з’яўляюцца факты аднаго з удзельнікаў, і ён чытае іх услых.</li>
        <li>Вы на тэлефоне выбіраеце, што з гэтага хлусня.</li>
        <li><b>+1 бал</b> за правільны адказ. Калі чарга ваша — <b>+1 бал</b> за кожнага, каго ўдалося падмануць.</li>
      </ol>
    </div>`;
  }

  mineList(st, lieIdx, picked = null) {
    return `<ul class="mine">${st.map((t, i) => `<li class="${i === lieIdx ? 'lie' : 'truth'} ${picked === i ? 'picked' : ''}">
      <span class="tag">${i === lieIdx ? `${icon('x')} Хлусня` : `${icon('check')} Праўда`}</span><span>${esc(t)}</span></li>`).join('')}</ul>`;
  }

  roundHead() {
    const S = this.S;
    const a = this.author();
    return `<div class="pv-head">
      <span class="muted">Раўнд ${S.ri + 1} з ${S.rn}</span>
      ${S.round.deadline ? '<span class="timer-text" data-timer-text></span>' : ''}
    </div>
    ${S.round.deadline ? '<div class="timer slim"><div class="timer-bar" data-timer-bar></div></div>' : ''}
    ${a ? `<div class="turn sm"><span class="turn-ava" style="--h:${hue(a.id)}">${esc(a.av)}</span><div><div class="muted small">Чарга</div><b>${esc(a.name)}</b></div></div>` : ''}`;
  }

  voteHTML() {
    return `<div class="pv">
      ${this.roundHead()}
      <h2 class="q">Што з гэтага — <span class="l">хлусня</span>?</h2>
      <div class="stmts" data-slot="stmts"></div>
      <div class="vote-status" data-slot="status"></div>
    </div>`;
  }

  authorHTML() {
    const st = this.me.sub?.st;
    return `<div class="pv">
      ${this.roundHead()}
      <div class="card center pcard">
        <div class="big-emoji">🎤</div>
        <h2>Ваша чарга!</h2>
        <p>Прачытайце свае факты ўслых і не выдавайце сябе 😉</p>
        <p class="muted">Прагаласавалі: <b data-slot="votes">0</b></p>
        ${st ? this.mineList(st, 2) : ''}
      </div>
    </div>`;
  }

  revealHTML() {
    const S = this.S;
    const r = S.round;
    const me = this.myP;
    const a = this.author();
    const v = r.votes?.[this.pc.id];
    const rank = rankOf(S.players, this.pc.id);
    let hero;
    if (r.author === this.pc.id) {
      hero = r.fooled > 0
        ? `<div class="hero ok"><div class="big-emoji">🎭</div><h2>Удалося падмануць ${people(r.fooled)}!</h2><div class="pts">+${pts(r.fooled * RULES.fooled)}</div></div>`
        : '<div class="hero bad"><div class="big-emoji">🔍</div><h2>Вашу хлусню адгадалі ўсе!</h2><div class="pts">0 балаў</div></div>';
    } else if (v == null) {
      hero = '<div class="hero meh"><div class="big-emoji">⏰</div><h2>Вы не паспелі прагаласаваць</h2><div class="pts">0 балаў</div></div>';
    } else if (v === r.lie) {
      hero = `<div class="hero ok"><div class="big-emoji">🎉</div><h2>Правільна, гэта хлусня!</h2><div class="pts">+${pts(RULES.guess)}</div></div>`;
    } else {
      hero = '<div class="hero bad"><div class="big-emoji">🙈</div><h2>Не, гэта была праўда</h2><div class="pts">0 балаў</div></div>';
    }
    return `<div class="pv">
      ${hero}
      <div class="card pcard">
        <div class="who">${chip(a)}</div>
        ${this.mineList(r.st, r.lie, v)}
      </div>
      <div class="mystat"><span>Вашы балы <b>${me?.score ?? 0}</b></span><span>Месца <b>${rank || '—'}</b></span></div>
      <p class="muted small center">Глядзіце на вялікі экран 👀</p>
    </div>`;
  }

  finalHTML() {
    const S = this.S;
    const me = this.myP;
    const rank = rankOf(S.players, this.pc.id);
    const mine = (S.awards || []).filter((a) => a.id === this.pc.id);
    return `<div class="pv">
      <div class="hero rank"><div class="muted">Ваша месца</div><div class="big">${rank || '—'}</div><div class="muted">${pts(me?.score ?? 0)}</div></div>
      ${mine.map((a) => `<div class="award-mini"><span>${AWARDS[a.k].icon}</span><div><b>${AWARDS[a.k].title}</b><div class="muted small">${AWARDS[a.k].desc}</div></div></div>`).join('')}
      ${podium(S.players)}
      <div class="card pcard">
        <h3>Табліца балаў</h3>
        <ol class="srows mini">${scoreRows(S.players, { limit: 10, meId: this.pc.id, deltas: false })}</ol>
      </div>
      <p class="muted small center">Дзякуй за гульню, каманда ${COMPANY.name}! 💙</p>
    </div>`;
  }
}
