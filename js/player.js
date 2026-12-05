// Player = a phone. Renders whatever the (signed) host state says, sends encrypted actions back,
// and keeps re-sending until the host state confirms them (QoS 0 + flaky mobile networks).
import { $, esc, clean, store, setHTML, toast, randId, plural, clamp, params } from './util.js';
import { PlayerCrypto, openState } from './crypto.js';
import { PlayerLink } from './net.js';
import { AVATARS, REACTIONS, IDEAS, AWARDS, RULES } from './content.js';
import { termBar, chip, ava, netDot, signed, boardRows, IDX, podium, sortByScore } from './ui.js';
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
    this.key = `gbl:p:${code}`;
    this.me = store.get(this.key, {});
    this.S = null;
    this.offset = null;
    this.net = { status: 'connecting', broker: '' };
    this.sel = null; // { r, l, a, s, dirty }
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
      this.me.draftName = prof.name || '';
      this.me.av = this.me.av || prof.av || AVATARS[(Math.random() * AVATARS.length) | 0];
    }
    this.save();

    this.app.innerHTML = `
      <div class="player-shell">
        <header class="ptop">
          <a class="brand-mini" href="./"><span class="g">$</span> gbl</a>
          <span class="pill">#${esc(this.code)}</span>
          <span class="me" data-slot="me"></span>
          <span class="net" data-slot="net"></span>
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
      onStatus: (s, broker) => {
        this.net = { status: s, broker };
        setHTML($('[data-slot=net]', this.app), netDot(s, ''));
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
    if (!st) return false;
    if (this.S && st.ep === this.S.ep && st.seq <= this.S.seq) return true;
    const off = st.now - Date.now();
    this.offset = this.offset == null ? off : Math.max(this.offset, off);
    const prev = this.S;
    this.S = st;
    if (prev && prev.ep !== st.ep) { this.editing = false; }
    this.render();
    this.reconcile();
    return true;
  }

  get myP() { return this.S?.players.find((p) => p.id === this.pc.id) || null; }
  get kicked() { return !!this.S?.kicked?.includes(this.pc.id); }
  get isAuthor() {
    const r = this.S?.round;
    return !!(r && this.me.sub && r.id === this.me.sub.id);
  }
  hostNow() { return Date.now() + (this.offset || 0); }

  async send(obj) {
    if (!this.S) return false;
    try {
      const text = await this.pc.seal(this.code, this.S.kx, obj);
      return this.link.send(text);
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
    if (S.phase === 'vote' && this.sel && this.sel.r === S.round?.id) {
      const confirmed = S.round.voted.includes(this.pc.id);
      if ((this.sel.dirty || !confirmed) && (this.sel.l != null || this.sel.a != null) && this.every('vote', force ? 0 : 1800)) {
        this.pushVote();
      }
    }
  }

  async pushVote() {
    const s = this.sel;
    const ok = await this.send({ t: 'vote', r: s.r, l: s.l, a: s.a, s: s.s });
    if (ok) s.dirty = false;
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
      const name = clean(f.elements.namedItem('name').value, 16);
      if (!name) { toast('Увядзі імя 🙂', 'warn'); return; }
      this.me.name = name;
      store.set('gbl:me', { name, av: this.me.av });
      this.save();
      enableKeepAwake();
      this.reconcile(true);
      this.render();
    } else if (f.dataset.form === 'sub') {
      const st = [0, 1, 2].map((i) => clean(f.elements[`st${i}`].value, 140));
      if (st.some((s) => s.length < 2)) { toast('Запоўні ўсе тры радкі', 'warn'); return; }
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
    const act = el.dataset.act;
    const S = this.S;
    switch (act) {
      case 'av':
        this.me.av = el.dataset.v;
        this.save();
        this.$main.querySelectorAll('.av-opt').forEach((b) => b.classList.toggle('on', b === el));
        if (this.me.name) this.reconcile(true);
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
      case 'lie':
      case 'author':
      case 'sudo': {
        if (!S || S.phase !== 'vote' || this.isAuthor) return;
        const r = S.round.id;
        if (!this.sel || this.sel.r !== r) this.sel = { r, l: null, a: null, s: false, dirty: false };
        if (act === 'lie') this.sel.l = Number(el.dataset.i);
        if (act === 'author') this.sel.a = this.sel.a === el.dataset.id ? null : el.dataset.id;
        if (act === 'sudo') this.sel.s = !this.sel.s;
        this.sel.dirty = true;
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
    if (!S || S.phase !== 'vote' || !S.round) return;
    const left = S.round.deadline - this.hostNow();
    const sec = Math.max(0, Math.ceil(left / 1000));
    const bar = $('[data-timer-bar]', this.app);
    if (bar) {
      bar.style.transform = `scaleX(${clamp(left / S.round.dur, 0, 1)})`;
      bar.parentElement.classList.toggle('urgent', sec <= 5);
    }
    const t = $('[data-timer-text]', this.app);
    if (t) t.textContent = `${sec}s`;
    const undecided = !this.isAuthor && !(this.sel?.r === S.round.id && this.sel.l != null);
    if (undecided && sec <= 3 && sec > 0 && sec !== this.lastSec) { this.lastSec = sec; buzz(15); }
  }

  // ---------------- rendering ----------------

  viewName() {
    const S = this.S;
    if (!S) return 'wait';
    if (this.kicked) return 'kicked';
    if (!this.me.name) return 'join';
    if (!this.myP) return 'wait-join';
    if (S.phase === 'lobby') return (this.myP.ready && !this.editing) ? 'lobby-done' : 'lobby-form';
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
      ? `${ava(me)}<b>${esc(me.name)}</b>${S.phase !== 'lobby' ? `<span class="score">${me.score}</span>` : ''}`
      : '');
    const showRx = me && S.phase !== 'lobby';
    setHTML($('[data-slot=rx]', this.app), showRx
      ? REACTIONS.map((e, i) => `<button class="rx-btn" data-act="rx" data-i="${i}">${e}</button>`).join('')
      : '');
    document.body.classList.toggle('has-rx', !!showRx);
  }

  onEnter(v) {
    const S = this.S;
    if (v === 'reveal') {
      const pts = S.round.pts?.[this.pc.id];
      const mine = S.round.author === this.pc.id;
      if (mine ? S.round.fooled > 0 : pts && pts[0] > 0) buzz([40, 60, 40]);
      else buzz(200);
    }
    if (v === 'final' && this.celebrated !== `${S.ep}`) {
      this.celebrated = `${S.ep}`;
      const rank = sortByScore(S.players).findIndex((p) => p.id === this.pc.id) + 1;
      if (rank && rank <= 3) confetti(5000);
    }
    if (v === 'lobby-form') {
      const first = $('textarea', this.$main);
      if (first && !first.value) first.focus({ preventScroll: true });
    }
  }

  viewHTML(v) {
    switch (v) {
      case 'wait': return this.waitHTML();
      case 'wait-join': return `<div class="pcard center">${termBar('~/handshake')}<div class="pad"><div class="spinner"></div><p>Далучаемся да пакоя…</p></div></div>`;
      case 'kicked': return `<div class="pcard center">${termBar('SIGKILL')}<div class="pad"><p class="err">Process terminated by host 💀</p><p class="dim">Вядучы выдаліў цябе з пакоя.</p><a class="btn" href="./">$ cd ~</a></div></div>`;
      case 'join': return this.joinHTML();
      case 'lobby-form': return this.formHTML();
      case 'lobby-done': return this.doneHTML();
      case 'vote': return this.voteHTML();
      case 'author': return this.authorHTML();
      case 'reveal': return this.revealHTML();
      case 'board': return this.boardHTML();
      case 'final': return this.finalHTML();
      default: return '';
    }
  }

  update(v) {
    const S = this.S;
    const s = (n) => $(`[data-slot=${n}]`, this.$main);
    if (v === 'wait') {
      setHTML(s('status'), this.net.status === 'notfound'
        ? `Пакой <b>${esc(this.code)}</b> пакуль не знойдзены. Правер код ці пачакай — шукаем далей…`
        : `Шукаем пакой <b>${esc(this.code)}</b>… <span class="dim">${esc(this.net.broker)}</span>`);
    }
    if (v === 'lobby-form' || v === 'lobby-done') {
      const total = S.players.length;
      const ready = S.players.filter((p) => p.ready).length;
      setHTML(s('room'), `<span>у пакоі: <b>${total}</b></span><span>гатовы: <b>${ready}</b></span>`);
    }
    if (v === 'vote') {
      const r = S.round;
      const sel = this.sel?.r === r.id ? this.sel : {};
      setHTML(s('stmts'), r.st.map((t, i) => `<button class="stmt tap ${sel.l === i ? 'sel' : ''}" data-act="lie" data-i="${i}">
        <span class="idx">${IDX[i]}</span><p>${esc(t)}</p>${sel.l === i ? '<span class="mark">🐛 хлусня</span>' : ''}</button>`).join(''));
      if (S.set.author) {
        const cand = r.cand.filter((id) => id !== this.pc.id);
        setHTML(s('author'), cand.length <= 1
          ? '<p class="dim small">// аўтар тут відавочны — бонусу няма 😏</p>'
          : `<h3><span class="cm">$</span> git blame <span class="dim">— хто аўтар?</span></h3>
            <div class="cand">${cand.map((id) => {
              const p = S.players.find((x) => x.id === id);
              return p ? `<button class="cand-btn ${sel.a === id ? 'sel' : ''}" data-act="author" data-id="${esc(id)}">${chip(p)}</button>` : '';
            }).join('')}</div>`);
      }
      if (S.set.sudo) {
        const left = RULES.sudoMax - (this.myP?.su || 0);
        setHTML(s('sudo'), left > 0
          ? `<button class="sudo-btn ${sel.s ? 'on' : ''}" data-act="sudo">
              <span class="sw"><i></i></span><span><b>sudo</b> ×2 за правільную хлусню, −${RULES.sudoLoss} за памылку</span><em>${left}/${RULES.sudoMax}</em></button>`
          : '<p class="dim small">// sudo скончыўся: permission denied</p>');
      }
      const confirmed = r.voted.includes(this.pc.id);
      setHTML(s('status'), sel.l == null && sel.a == null
        ? '<span class="dim">// выбяры радок з хлуснёй</span>'
        : confirmed && !sel.dirty
          ? '<span class="g">✓ адказ захаваны</span> <span class="dim">· можна змяніць да канца таймера</span>'
          : '<span class="amber">⟳ адпраўка…</span>');
    }
    if (v === 'author') {
      const r = S.round;
      setHTML(s('votes'), `${r.voted.length}/${Math.max(0, S.players.length - 1)}`);
    }
  }

  waitHTML() {
    return `<div class="pcard center">
      ${termBar('~/connect')}
      <div class="pad">
        <div class="spinner"></div>
        <p data-slot="status"></p>
        <p class="dim small">Калі доўга — праверце, ці адкрыты экран вядучага, і што код правільны.</p>
      </div>
    </div>`;
  }

  joinHTML() {
    return `<form class="pcard" data-form="join">
      ${termBar('~/ssh-keygen')}
      <div class="pad">
        <h2><span class="g">$</span> whoami</h2>
        <label class="lbl">імя ці нік</label>
        <input class="inp" name="name" maxlength="16" autocomplete="nickname" placeholder="напр. Аляксей / root" value="${esc(this.me.draftName || '')}" required>
        <label class="lbl">аватар</label>
        <div class="av-grid">${AVATARS.map((a) => `<button type="button" class="av-opt ${a === this.me.av ? 'on' : ''}" data-act="av" data-v="${a}">${a}</button>`).join('')}</div>
        <button class="btn primary lg block" type="submit">$ ssh join ${esc(this.code)}</button>
        <p class="dim small center">🔒 твае адказы шыфруюцца (ECDH + AES-GCM) — праз DevTools не падгледзіш</p>
      </div>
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
    return `<form class="pcard" data-form="sub">
      ${termBar('~/commit-msg')}
      <div class="pad">
        <h2><span class="g">$</span> git commit <span class="dim">-m "пра сябе"</span></h2>
        <p class="dim small">Напішы дзве праўды і адну хлусню. Калегі будуць шукаць хлусню — зрабі яе праўдападобнай 😈</p>
        ${field(0, 'truth', '✓ праўда #1', 'Нешта сапраўднае, але неверагоднае')}
        ${field(1, 'truth', '✓ праўда #2', 'Яшчэ адзін факт пра цябе')}
        ${field(2, 'lie', '✗ хлусня', 'А тут — пераканаўчая выдумка')}
        <button type="button" class="idea" data-act="idea" data-i="${ideaI}">💡 <span data-slot="idea">${IDEAS[ideaI]}</span></button>
        <button class="btn primary lg block" type="submit">$ git push</button>
        <div class="room-info" data-slot="room"></div>
      </div>
    </form>`;
  }

  doneHTML() {
    const st = this.me.sub?.st || [];
    return `<div class="pcard">
      ${termBar('~/pushed')}
      <div class="pad">
        <h2><span class="g">✓</span> Запушана!</h2>
        <p class="dim small">Чакаем, пакуль вядучы запусціць гульню. Пакуль можна рэдагаваць.</p>
        <ul class="mine">
          ${st.map((t, i) => `<li class="${i === 2 ? 'lie' : 'truth'}"><span>${i === 2 ? 'false' : 'true'}</span>${esc(t)}</li>`).join('')}
        </ul>
        <div class="row2">
          <button class="btn" data-act="edit">✎ Рэдагаваць</button>
          <button class="btn ghost" data-act="rename">👤 ${esc(this.me.av)} ${esc(this.me.name)}</button>
        </div>
        <div class="room-info" data-slot="room"></div>
        <div class="how-mini">
          <div><b>+${RULES.lie}</b> знайшоў хлусню <span class="dim">(+да ${RULES.speed} за хуткасць)</span></div>
          ${this.S.set.author ? `<div><b>+${RULES.author}</b> угадаў аўтара</div>` : ''}
          <div><b>+${RULES.fooled}</b> за кожнага, каго ты падмануў</div>
          ${this.S.set.sudo ? `<div><b>sudo</b> ×2 або −${RULES.sudoLoss}, ${RULES.sudoMax} разы за гульню</div>` : ''}
        </div>
      </div>
    </div>`;
  }

  roundHead() {
    const S = this.S;
    return `<div class="pv-head">
      <span><span class="cm">// раўнд</span> <b>${S.ri + 1}</b>/${S.rn}</span>
      <span class="timer-text" data-timer-text></span>
    </div>
    <div class="timer slim"><div class="timer-bar" data-timer-bar></div></div>`;
  }

  voteHTML() {
    const S = this.S;
    const author = S.round.author ? S.players.find((p) => p.id === S.round.author) : null;
    return `<div class="pv">
      ${this.roundHead()}
      <h2 class="q">${author ? `Факты пра ${chip(author)}<br>` : ''}🐛 Дзе хлусня?</h2>
      <div class="stmts" data-slot="stmts"></div>
      ${S.set.author && !author ? '<div class="author-pick" data-slot="author"></div>' : ''}
      ${S.set.sudo ? '<div data-slot="sudo"></div>' : ''}
      <div class="vote-status" data-slot="status"></div>
    </div>`;
  }

  authorHTML() {
    const st = this.me.sub.st;
    return `<div class="pv">
      ${this.roundHead()}
      <div class="pcard center author-card">
        <div class="pad">
          <div class="big-emoji">🤐</div>
          <h2>Гэта твае факты!</h2>
          <p>Трымай покер-фэйс. Не падказвай!</p>
          <p class="dim">галасоў: <b data-slot="votes">0</b></p>
          <ul class="mine">${st.map((t, i) => `<li class="${i === 2 ? 'lie' : 'truth'}"><span>${i === 2 ? 'false' : 'true'}</span>${esc(t)}</li>`).join('')}</ul>
        </div>
      </div>
    </div>`;
  }

  revealHTML() {
    const S = this.S;
    const r = S.round;
    const me = this.myP;
    const author = S.players.find((p) => p.id === r.author);
    const v = r.votes?.[this.pc.id];
    const pts = r.pts?.[this.pc.id];
    const rank = sortByScore(S.players).findIndex((p) => p.id === this.pc.id) + 1;
    let hero;
    if (r.author === this.pc.id) {
      hero = r.fooled > 0
        ? `<div class="hero ok"><div class="big-emoji">🎭</div><h2>Падманута калег: ${r.fooled}</h2><div class="pts">${signed(r.fp)}</div></div>`
        : '<div class="hero bad"><div class="big-emoji">🔍</div><h2>Цябе раскусілі ўсе!</h2><div class="pts">±0</div></div>';
    } else if (!v || v[0] == null) {
      hero = '<div class="hero meh"><div class="big-emoji">😴</div><h2>Timeout: адказу не было</h2><div class="pts">±0</div></div>';
    } else {
      const okLie = v[0] === r.lie;
      const okA = pts && pts[1] > 0;
      hero = `<div class="hero ${okLie ? 'ok' : 'bad'}">
        <div class="big-emoji">${okLie ? '✅' : '❌'}</div>
        <h2>${okLie ? 'Хлусня знойдзена!' : 'Не, гэта была праўда'}</h2>
        <div class="pts">${signed(pts ? pts[0] + pts[1] : 0)}</div>
        <div class="breakdown">
          ${okLie ? `<span>хлусня +${RULES.lie}</span>${pts?.[3] ? `<span>хуткасць +${pts[3]}</span>` : ''}` : ''}
          ${pts?.[2] ? `<span class="sudo">sudo ${okLie ? '×2' : `−${RULES.sudoLoss}`}</span>` : ''}
          ${S.set.author && v[1] ? `<span class="${okA ? '' : 'bad'}">аўтар ${okA ? `+${RULES.author}` : '✗'}</span>` : ''}
        </div>
      </div>`;
    }
    return `<div class="pv">
      ${hero}
      <div class="pcard">
        ${termBar('$ git blame')}
        <div class="pad">
          <div class="blame-who">${chip(author)}</div>
          <ul class="mine">${r.st.map((t, i) => `<li class="${i === r.lie ? 'lie' : 'truth'} ${v && v[0] === i ? 'picked' : ''}"><span>${i === r.lie ? 'false' : 'true'}</span>${esc(t)}</li>`).join('')}</ul>
        </div>
      </div>
      <div class="mystat"><span>рахунак <b>${me?.score ?? 0}</b></span><span>месца <b>#${rank || '—'}</b></span></div>
    </div>`;
  }

  boardHTML() {
    const S = this.S;
    const me = this.myP;
    const rank = sortByScore(S.players).findIndex((p) => p.id === this.pc.id) + 1;
    return `<div class="pv">
      <div class="hero rank"><div class="lbl">тваё месца</div><div class="big">#${rank}</div>
        <div class="dim">${me?.score ?? 0} ${plural(me?.score ?? 0, 'ачко', 'ачкі', 'ачкоў')} ${me?.d ? `· <span class="${me.d > 0 ? 'g' : 'r'}">${signed(me.d)}</span>` : ''}</div></div>
      <ol class="brows compact">${boardRows(S.players, { limit: 5, meId: this.pc.id })}</ol>
      <p class="dim small center">// глядзі на вялікі экран 👀</p>
    </div>`;
  }

  finalHTML() {
    const S = this.S;
    const me = this.myP;
    const rank = sortByScore(S.players).findIndex((p) => p.id === this.pc.id) + 1;
    const mine = (S.awards || []).filter((a) => a.id === this.pc.id);
    return `<div class="pv">
      <div class="hero rank"><div class="lbl">фінальнае месца</div><div class="big">#${rank}</div><div class="dim">${me?.score ?? 0} ачк.</div></div>
      ${mine.length ? `<div class="my-awards">${mine.map((a) => `<div class="award-mini">${AWARDS[a.k].icon} <b>${AWARDS[a.k].title}</b><span class="dim">${AWARDS[a.k].desc}</span></div>`).join('')}</div>` : ''}
      ${podium(S.players)}
      <div class="awards-list">${(S.awards || []).map((a) => {
        const p = S.players.find((x) => x.id === a.id);
        return `<div class="aw-row">${AWARDS[a.k].icon} <span>${AWARDS[a.k].title}</span> ${chip(p)}</div>`;
      }).join('')}</div>
      <p class="dim small center">Дзякуй за гульню! <span class="g">exit 0</span></p>
    </div>`;
  }
}
