// Router: ?host=CODE -> big screen, ?j=CODE -> phone, otherwise landing.
import { $, esc, params, toast } from './util.js';
import { CODE_ALPHABET, CODE_LEN } from './crypto.js';
import { termBar } from './ui.js';

const app = $('#app');

if (!window.crypto?.subtle) {
  app.innerHTML = `<div class="center-msg term">${termBar('~/error')}<div class="pad">
    <p class="err">WebCrypto недаступны.</p><p class="dim">Адкрыйце сайт праз https:// (GitHub Pages) у сучасным браўзеры.</p></div></div>`;
  throw new Error('no webcrypto');
}

const normCode = (s) => String(s || '').toUpperCase()
  .split('').filter((c) => CODE_ALPHABET.includes(c)).join('').slice(0, CODE_LEN);

const p = params();
const hostCode = p.get('host');
const joinCode = p.get('j');

if (hostCode) {
  import('./host.js').then((m) => m.runHost(app, normCode(hostCode)));
} else if (joinCode && normCode(joinCode).length === CODE_LEN) {
  import('./player.js').then((m) => m.runPlayer(app, normCode(joinCode)));
} else {
  landing();
}

async function landing() {
  document.body.classList.add('is-landing');
  const { recentRooms, createRoom } = await import('./host.js');
  const recent = recentRooms();
  app.innerHTML = `
  <div class="landing">
    <section class="term intro">
      ${termBar('~/corp-party — zsh')}
      <div class="pad">
        <div class="prompt"><span class="g">➜</span> <span class="c">~</span> <span class="typed">git blame --lies</span><span class="caret"></span></div>
        <h1>2 праўды <span class="amp">&amp;&amp;</span><br>1 хлусня</h1>
        <p class="sub">Карпаратыўная гульня ў рэальным часе: усе гуляюць адначасова са сваіх тэлефонаў, а вынікі ідуць на вялікі экран.</p>
        <form class="join-form" data-form="join">
          <label class="lbl" for="code">код пакоя</label>
          <div class="join-row">
            <input id="code" class="inp code-inp" name="code" maxlength="${CODE_LEN}" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="ABCDE" inputmode="text" value="${esc(joinCode || '')}">
            <button class="btn primary" type="submit">$ join</button>
          </div>
        </form>
        <div class="or"><span>// або, калі ты вядучы</span></div>
        <button class="btn block" data-act="host">$ sudo host --new-room <span class="dim">🖥</span></button>
        ${recent.length ? `<div class="recent"><span class="dim">// працягнуць:</span> ${recent.map((c) => `<a class="pill" href="?host=${c}">${c}</a>`).join(' ')}</div>` : ''}
      </div>
    </section>

    <section class="term how">
      ${termBar('~/README.md')}
      <pre class="code"><code><span class="cm">// як гуляць</span>
<span class="kw">const</span> <span class="fn">game</span> = {
  <span class="num">1</span>: <span class="str">"Вядучы адкрывае пакой на вялікім экране"</span>,
  <span class="num">2</span>: <span class="str">"Усе скануюць QR і пішуць 2 праўды + 1 хлусню"</span>,
  <span class="num">3</span>: <span class="str">"Кожны раўнд — факты аднаго калегі, ананімна"</span>,
  <span class="num">4</span>: <span class="str">"Шукай хлусню 🐛 і рабі git blame: хто аўтар?"</span>,
  <span class="num">5</span>: <span class="str">"Пасля раскрыцця — лідарборд, у фінале — узнагароды"</span>,
};

<span class="kw">const</span> <span class="fn">score</span> = {
  <span class="prop">lie</span>:    <span class="num">100</span> + <span class="fn">speedBonus</span>(<span class="num">0</span>..<span class="num">50</span>),
  <span class="prop">author</span>: <span class="num">100</span>,            <span class="cm">// угадаў, хто напісаў</span>
  <span class="prop">fooled</span>: <span class="num">50</span> * <span class="fn">victims</span>,    <span class="cm">// аўтару за кожнага падманутага</span>
  <span class="prop">sudo</span>:   <span class="str">"×2 або −100"</span>,    <span class="cm">// 2 разы за гульню</span>
};</code></pre>
      <div class="sec-note">🔒 ECDH P-256 + AES-GCM для адказаў · ECDSA-подпіс стану · код пакоя = fingerprint ключа вядучага · zero backend</div>
    </section>
  </div>
  <footer class="foot">made for humans who think in <span class="g">true</span>/<span class="r">false</span> · <a href="https://github.com/itbeard/game-lie" target="_blank" rel="noopener">source</a></footer>`;

  const input = $('#code');
  input.addEventListener('input', () => {
    const pos = input.selectionStart;
    input.value = normCode(input.value);
    input.setSelectionRange(pos, pos);
  });

  app.addEventListener('submit', (e) => {
    e.preventDefault();
    const code = normCode(input.value);
    if (code.length !== CODE_LEN) { toast(`Код — гэта ${CODE_LEN} сімвалаў`, 'warn'); input.focus(); return; }
    location.href = `?j=${code}`;
  });

  app.addEventListener('click', async (e) => {
    const el = e.target.closest('[data-act=host]');
    if (!el) return;
    el.disabled = true;
    el.innerHTML = '<span class="dim">generating keys…</span>';
    try { await createRoom(); } catch (err) {
      el.disabled = false;
      el.textContent = '$ sudo host --new-room';
      toast(`Памылка: ${err.message}`, 'err');
    }
  });
}
