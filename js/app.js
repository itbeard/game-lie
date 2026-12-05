// Router: ?host=CODE -> big screen, ?j=CODE -> phone, otherwise the start page.
import { $, esc, params, toast } from './util.js';
import { CODE_ALPHABET, CODE_LEN } from './crypto.js';
import { COMPANY } from './content.js';
import { icon, logo } from './ui.js';

const app = $('#app');

if (!window.crypto?.subtle) {
  app.innerHTML = `<div class="center-msg card"><h2>Браўзер не падтрымліваецца</h2>
    <p class="muted">Адкрыйце гульню ў сучасным браўзеры (Chrome, Safari, Edge, Firefox).</p></div>`;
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
  <header class="land-top">
    <a href="${COMPANY.url}" target="_blank" rel="noopener">${logo()}</a>
  </header>
  <main class="landing">
    <section class="intro">
      <span class="badge">${COMPANY.event}</span>
      <h1>2 праўды і 1 хлусня</h1>
      <p class="lead">Кожны расказвае пра сябе тры факты, а астатнія адгадваюць, што з гэтага — хлусня. Гуляем усе разам: са сваіх тэлефонаў, вынікі — на вялікім экране.</p>
    </section>

    <section class="choices">
      <form class="card choice" data-form="join">
        <div class="choice-icon">${icon('phone')}</div>
        <h2>Я ўдзельнік</h2>
        <p class="muted">Увядзіце код з вялікага экрана (або проста адсканіруйце QR-код).</p>
        <div class="join-row">
          <input id="code" class="inp code-inp" name="code" maxlength="${CODE_LEN}" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="КОД" aria-label="Код гульні" value="${esc(joinCode || '')}">
          <button class="btn primary" type="submit">Увайсці ${icon('arrow')}</button>
        </div>
      </form>

      <div class="card choice">
        <div class="choice-icon">${icon('monitor')}</div>
        <h2>Я вядучая / вядучы</h2>
        <p class="muted">Адкрыйце на ноўтбуку, падлучаным да праектара або тэлевізара. Удзельнікі далучацца праз QR-код.</p>
        <button class="btn block" data-act="host">${icon('play')} Стварыць новую гульню</button>
        ${recent.length ? `<div class="recent"><span class="muted small">Працягнуць гульню:</span> ${recent.map((c) => `<a class="pill" href="?host=${c}">${c}</a>`).join(' ')}</div>` : ''}
      </div>
    </section>

    <section class="card how">
      <h3>${icon('sparkles')} Як гуляць</h3>
      <ol class="steps">
        <li><b>1</b><span>Вядучая стварае гульню, і на экране з’яўляецца QR-код.</span></li>
        <li><b>2</b><span>Кожны сканіруе код і піша пра сябе <em class="t">дзве праўды</em> і <em class="l">адну хлусню</em>.</span></li>
        <li><b>3</b><span>Па чарзе адзін з удзельнікаў чытае свае факты ўслых, а ўсе астатнія галасуюць.</span></li>
        <li><b>4</b><span><strong>+1 бал</strong> за правільны адказ і <strong>+1 бал</strong> аўтару за кожнага, каго ўдалося падмануць.</span></li>
      </ol>
    </section>
  </main>
  <footer class="foot">
    <span>${COMPANY.name} © ${new Date().getFullYear()}</span>
    <a href="${COMPANY.url}" target="_blank" rel="noopener">neogeneric.com</a>
  </footer>`;

  const input = $('#code');
  input.addEventListener('input', () => {
    const pos = input.selectionStart;
    input.value = normCode(input.value);
    input.setSelectionRange(pos, pos);
  });

  app.addEventListener('submit', (e) => {
    e.preventDefault();
    const code = normCode(input.value);
    if (code.length !== CODE_LEN) { toast(`Код складаецца з ${CODE_LEN} сімвалаў`, 'warn'); input.focus(); return; }
    location.href = `?j=${code}`;
  });

  app.addEventListener('click', async (e) => {
    const el = e.target.closest('[data-act=host]');
    if (!el) return;
    el.disabled = true;
    el.innerHTML = 'Ствараем гульню…';
    try { await createRoom(); } catch (err) {
      el.disabled = false;
      el.innerHTML = `${icon('play')} Стварыць новую гульню`;
      toast(`Не ўдалося стварыць гульню: ${err.message}`, 'err');
    }
  });
}
