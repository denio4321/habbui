// Genera site/privacidad, site/privacy y site/privacidade (política de privacidad de Habbui Studio).
// Uso: node scripts/privacy.mjs. El texto vive solo en la tabla P de abajo: sale en el HTML (idioma de cada página) y en la tabla T del script (selector ES/EN/PT).
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
const ROOT = new URL('../', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const src = readFileSync(ROOT + 'site/modulos/index.html', 'utf8').split('\n');
// lines 1..161: head, tokens, base, header and footer CSS (inside the open <style>)
let head = src.slice(0, 161).join('\n');
head = head
  .replace(/<meta name="description"[^>]*>/, '<meta name="description" content="Política de privacidad de Habbui Studio, la extensión de Chrome para el cliente HTML5 de Habbo.">')
  .replace(/<meta property="og:title"[^>]*>/, '<meta property="og:title" content="Habbui Studio · Privacidad">')
  .replace(/<meta property="og:description"[^>]*>/, '<meta property="og:description" content="Habbui Studio no recoge, vende ni comparte datos personales.">')
  .replace(/<meta property="og:url"[^>]*>/, '<meta property="og:url" content="https://habbui.deniolabs.dev/privacidad/">');

const css = `
    nav a[aria-current="page"] { color: var(--ink); font-weight: 600; }
    footer .wrap { max-width: 1200px; }
    .doc { max-width: 720px; margin: 0 auto; padding: 56px 24px 96px; }
    .doc h1 { margin: 0 0 8px; font-family: var(--display); font-weight: 700; font-size: clamp(32px, 4vw, 42px); line-height: 1.1; letter-spacing: -.02em; color: var(--ink); text-wrap: balance; }
    .doc .date { margin: 0 0 32px; font-size: 14px; color: var(--muted); }
    .doc h2 { margin: 44px 0 10px; font-family: var(--display); font-weight: 650; font-size: 22px; line-height: 1.25; letter-spacing: -.01em; color: var(--ink); text-wrap: balance; }
    .doc p, .doc li { max-width: 68ch; text-wrap: pretty; }
    .doc p { margin: 0 0 14px; }
    .doc ul { margin: 0 0 14px; padding-left: 22px; }
    .doc li { margin-bottom: 8px; }
    .doc li::marker { color: var(--muted); }
    .doc strong { color: var(--ink); font-weight: 600; }
    .doc code { font: 400 .9em var(--mono); color: var(--ink); background: var(--surface); border: 1px solid var(--line); border-radius: 5px; padding: 1px 5px; overflow-wrap: anywhere; }
    .doc a { text-decoration: underline; text-underline-offset: 3px; overflow-wrap: anywhere; }
    @media (max-width: 640px) { nav { gap: 12px; } nav a.opt { display: none; } header .wrap { gap: 12px; } .doc { padding-top: 40px; } }
    @media (prefers-reduced-motion: reduce) { html { scroll-behavior: auto; } .lang button, .theme-btn { transition: none; } }
    @media (max-width: 640px) { .lang button { min-width: 40px; min-height: 40px; } .theme-btn { width: 40px; height: 40px; } }
  </style>
</head>
<body>`;

const header = src.slice(src.indexOf('  <header>'), src.indexOf('  </header>') + 1).join('\n')
  .replace(' aria-current="page"', '')
  .replace('href="./"', 'href="../modulos/"');

const P = {
es: {
 'meta.title': 'Privacidad · Habbui Studio', 'nav.modules': 'Módulos', 'nav.docs': 'Docs', 'nav.demo': 'Demo', 'nav.theme': 'Tema oscuro',
 'guideHref': 'https://github.com/denio4321/habbui/blob/main/docs/extensions.es.md',
 'footer.by': 'Hecho por', 'footer.disclaimer': 'Proyecto independiente, sin relación con Sulake ni con Habbo. Los términos de uso de Habbo no permiten herramientas que modifiquen el cliente: úsalo bajo tu responsabilidad.',
 'title': 'Política de privacidad de Habbui Studio', 'date': 'Última actualización: 2 de diciembre de 2026',
 'body': `
<h2>1. Quién es el responsable</h2>
<p>Habbui Studio es la extensión de Chrome del proyecto Habbui (<a href="https://habbui.deniolabs.dev">habbui.deniolabs.dev</a>), publicada por <strong>deniolabs</strong>. Para cualquier duda sobre esta política, escribe a <a href="mailto:contact@deniolabs.dev">contact@deniolabs.dev</a>.</p>
<h2>2. Resumen</h2>
<p>Habbui Studio <strong>no recoge, vende ni comparte datos personales</strong>. No incluye analítica, publicidad ni seguimiento de ningún tipo.</p>
<h2>3. Qué se guarda en tu navegador</h2>
<p>Studio guarda en tu navegador, en el almacenamiento de la propia extensión (<code>chrome.storage</code>):</p>
<ul>
<li>tus ajustes;</li>
<li>los módulos que has instalado y su código;</li>
<li>si cada módulo está activado o desactivado;</li>
<li>una caché con los nombres de los paquetes del cliente;</li>
<li>las sesiones que inicies en webs para un módulo (un token de acceso por web): se guardan solo en la extensión, nunca se dan a la página ni al módulo, solo se envían a esa web y se borran al cerrar la sesión desde el módulo, al desinstalarlo o si el Market lo retira.</li>
</ul>
<p>Nada de esto sale de tu dispositivo, salvo lo que se indica en el apartado siguiente y los tokens de sesión, que solo se envían a la web que los emitió.</p>
<h2>4. Conexiones de red y qué lleva cada una</h2>
<ul>
<li><strong><code>api.sulek.dev</code></strong>: Studio descarga de aquí la tabla pública de nombres de paquetes de la versión del cliente que estás usando. Este servicio recibe la versión del cliente.</li>
<li><strong><code>habbui.deniolabs.dev</code></strong>: de aquí salen el catálogo de módulos, el registro firmado y la lista de revocaciones. Ahora mismo el sitio se sirve con GitHub Pages detrás de Cloudflare, que procesan direcciones IP según sus propias políticas.</li>
<li><strong>Las webs que declara cada módulo y que aceptas al instalarlo</strong>: Studio hace esas peticiones por el módulo, sin tus cookies ni tu sesión. Esas webs reciben tu dirección IP y lo que el módulo les envíe (por ejemplo, datos del juego o un token que tú le hayas dado). Studio no guarda ni lee esas respuestas: se las entrega al módulo.</li>
<li><strong>Las direcciones de los módulos que decidas instalar</strong>: Studio hace la petición a los servidores de esas direcciones.</li>
</ul>
<p><strong>Datos que Studio maneja</strong> (declarados en Chrome Web Store): información de autenticación (esos tokens) y contenido de sitios web (lo que un módulo envía desde la página del juego a las webs que aceptaste). Studio no los recoge para sí ni los envía al desarrollador.</p>
<h2>5. Módulos de terceros</h2>
<p>Los módulos de terceros son código independiente que eliges tú. Se ejecutan dentro de la página del juego, con tu sesión, y pueden manejar datos del juego. Studio te muestra su código y te pide consentimiento antes de instalarlos. Un módulo solo puede conectarse a otras webs si las declara; Studio te las enseña antes de instalarlo o actualizarlo. Habbui no se hace responsable de los módulos de terceros.</p>
<h2>6. Uso limitado de los datos (Limited Use)</h2>
<p>El uso de la información recibida de las API de Chrome se ajusta a la Política de datos de usuario de Chrome Web Store, incluidos los requisitos de Uso limitado.</p>
<p lang="en">The use of information received from Chrome APIs adheres to the Chrome Web Store User Data Policy, including the Limited Use requirements.</p>
<h2>7. Sin relación con Sulake</h2>
<p>Habbui es un proyecto independiente. No tiene relación con Sulake Oy, ni está patrocinado ni aprobado por ella. Habbo es una marca de Sulake Oy.</p>
<h2>8. Cambios y cómo borrar tus datos</h2>
<p>Si esta política cambia, se publicará aquí con la fecha de la última actualización.</p>
<p>Para borrar tus datos, desinstala los módulos que ya no quieras o elimina la extensión: Chrome borra entonces lo que Studio guardó. Studio no conserva nada en nuestros servidores.</p>` },
en: {
 'meta.title': 'Privacy · Habbui Studio', 'nav.modules': 'Modules', 'nav.docs': 'Docs', 'nav.demo': 'Demo', 'nav.theme': 'Dark theme',
 'guideHref': 'https://github.com/denio4321/habbui/blob/main/docs/extensions.md',
 'footer.by': 'Made by', 'footer.disclaimer': "Independent project, not affiliated with Sulake or Habbo. Habbo's terms of use do not allow tools that modify the client: use it at your own risk.",
 'title': 'Habbui Studio privacy policy', 'date': 'Last updated: 2 December 2026',
 'body': `
<h2>1. Who is responsible</h2>
<p>Habbui Studio is the Chrome extension of the Habbui project (<a href="https://habbui.deniolabs.dev">habbui.deniolabs.dev</a>), published by <strong>deniolabs</strong>. For any question about this policy, write to <a href="mailto:contact@deniolabs.dev">contact@deniolabs.dev</a>.</p>
<h2>2. Summary</h2>
<p>Habbui Studio <strong>does not collect, sell or share personal data</strong>. It has no analytics, no ads and no tracking of any kind.</p>
<h2>3. What is stored in your browser</h2>
<p>Studio stores the following in your browser, in the extension's own storage (<code>chrome.storage</code>):</p>
<ul>
<li>your settings;</li>
<li>the modules you installed and their code;</li>
<li>whether each module is on or off;</li>
<li>a cache of the client's packet names;</li>
<li>sign-in sessions you start on websites for a module (one access token per website): kept only in the extension, never given to the web page or the module, sent only to that website, and deleted when you sign out from the module, uninstall it or the Market withdraws it.</li>
</ul>
<p>None of this leaves your device, except as listed in the next section and the session tokens, which are sent only to the website that issued them.</p>
<h2>4. Network requests and what each one carries</h2>
<ul>
<li><strong><code>api.sulek.dev</code></strong>: Studio downloads the public table of packet names for the client version you are using. This service receives the client version.</li>
<li><strong><code>habbui.deniolabs.dev</code></strong>: the module catalogue, the signed registry and the revocation list come from here. The site is currently served through GitHub Pages behind Cloudflare, which process IP addresses under their own policies.</li>
<li><strong>The websites each module declares and you accept when installing it</strong>: Studio makes those requests on behalf of the module, without your cookies or session. Those websites receive your IP address and whatever the module sends them (for example, game data or a token you gave it). Studio does not store or read those responses: it hands them to the module.</li>
<li><strong>The URLs of modules you choose to install</strong>: Studio sends the request to the servers behind those URLs.</li>
</ul>
<p><strong>Data Studio handles</strong> (declared in the Chrome Web Store): authentication information (those tokens) and website content (what a module sends from the game page to the websites you accepted). Studio does not collect it for itself and does not send it to the developer.</p>
<h2>5. Third-party modules</h2>
<p>Third-party modules are independent code that you choose. They run inside the game page with your session and may handle game data. Studio shows you their code and asks for your consent before installing them. A module can only connect to other websites if it declares them; Studio shows you them before installing or updating it. Habbui is not responsible for third-party modules.</p>
<h2>6. Limited Use</h2>
<p>The use of information received from Chrome APIs adheres to the Chrome Web Store User Data Policy, including the Limited Use requirements.</p>
<h2>7. Not affiliated with Sulake</h2>
<p>Habbui is an independent project. It is not affiliated with, sponsored or approved by Sulake Oy. Habbo is a trademark of Sulake Oy.</p>
<h2>8. Changes and how to delete your data</h2>
<p>If this policy changes, the new version will be published here with the date of the last update.</p>
<p>To delete your data, uninstall the modules you no longer want or remove the extension: Chrome then deletes what Studio stored. Studio keeps nothing on our servers.</p>` },
pt: {
 'meta.title': 'Privacidade · Habbui Studio', 'nav.modules': 'Módulos', 'nav.docs': 'Docs', 'nav.demo': 'Demo', 'nav.theme': 'Tema escuro',
 'guideHref': 'https://github.com/denio4321/habbui/blob/main/docs/extensions.es.md',
 'footer.by': 'Feito por', 'footer.disclaimer': 'Projeto independente, sem relação com a Sulake ou o Habbo. Os termos de uso do Habbo não permitem ferramentas que modificam o cliente: use por sua conta e risco.',
 'title': 'Política de privacidade do Habbui Studio', 'date': 'Última atualização: 2 de dezembro de 2026',
 'body': `
<h2>1. Quem é o responsável</h2>
<p>O Habbui Studio é a extensão do Chrome do projeto Habbui (<a href="https://habbui.deniolabs.dev">habbui.deniolabs.dev</a>), publicada pela <strong>deniolabs</strong>. Para qualquer dúvida sobre esta política, escreva para <a href="mailto:contact@deniolabs.dev">contact@deniolabs.dev</a>.</p>
<h2>2. Resumo</h2>
<p>O Habbui Studio <strong>não coleta, vende nem compartilha dados pessoais</strong>. Não tem análise de uso, anúncios nem rastreamento de nenhum tipo.</p>
<h2>3. O que fica guardado no seu navegador</h2>
<p>O Studio guarda no seu navegador, no armazenamento da própria extensão (<code>chrome.storage</code>):</p>
<ul>
<li>suas configurações;</li>
<li>os módulos que você instalou e o código deles;</li>
<li>se cada módulo está ligado ou desligado;</li>
<li>um cache com os nomes dos pacotes do cliente;</li>
<li>as sessões que você inicia em sites para um módulo (um token de acesso por site): ficam só na extensão, nunca são dadas à página nem ao módulo, são enviadas apenas a esse site e são apagadas ao sair da sessão pelo módulo, ao desinstalá-lo ou se o Market o retirar.</li>
</ul>
<p>Nada disso sai do seu dispositivo, exceto o que consta na seção seguinte e os tokens de sessão, que são enviados apenas ao site que os emitiu.</p>
<h2>4. Conexões de rede e o que cada uma leva</h2>
<ul>
<li><strong><code>api.sulek.dev</code></strong>: o Studio baixa daqui a tabela pública de nomes de pacotes da versão do cliente que você está usando. Este serviço recebe a versão do cliente.</li>
<li><strong><code>habbui.deniolabs.dev</code></strong>: daqui vêm o catálogo de módulos, o registro assinado e a lista de revogações. No momento o site é servido pelo GitHub Pages por trás da Cloudflare, que processam endereços IP conforme as próprias políticas.</li>
<li><strong>As webs que cada módulo declara e que você aceita ao instalá-lo</strong>: o Studio faz essas requisições pelo módulo, sem seus cookies nem sua sessão. Essas webs recebem seu endereço IP e o que o módulo enviar a elas (por exemplo, dados do jogo ou um token que você deu a ele). O Studio não guarda nem lê essas respostas: entrega-as ao módulo.</li>
<li><strong>Os endereços dos módulos que você decidir instalar</strong>: o Studio faz a requisição aos servidores desses endereços.</li>
</ul>
<p><strong>Dados que o Studio manipula</strong> (declarados na Chrome Web Store): informações de autenticação (esses tokens) e conteúdo de sites (o que um módulo envia da página do jogo às webs que você aceitou). O Studio não os coleta para si nem os envia ao desenvolvedor.</p>
<h2>5. Módulos de terceiros</h2>
<p>Módulos de terceiros são código independente que você escolhe. Eles rodam dentro da página do jogo, com a sua sessão, e podem lidar com dados do jogo. O Studio mostra o código deles e pede seu consentimento antes de instalar. Um módulo só pode se conectar a outras webs se as declarar; o Studio mostra essas webs antes de instalar ou atualizar o módulo. O Habbui não se responsabiliza por módulos de terceiros.</p>
<h2>6. Uso limitado (Limited Use)</h2>
<p>O uso das informações recebidas das APIs do Chrome segue a Política de Dados do Usuário da Chrome Web Store, incluindo os requisitos de Uso Limitado.</p>
<p lang="en">The use of information received from Chrome APIs adheres to the Chrome Web Store User Data Policy, including the Limited Use requirements.</p>
<h2>7. Sem relação com a Sulake</h2>
<p>O Habbui é um projeto independente. Não tem relação com a Sulake Oy, nem é patrocinado ou aprovado por ela. Habbo é uma marca da Sulake Oy.</p>
<h2>8. Mudanças e como apagar seus dados</h2>
<p>Se esta política mudar, a nova versão será publicada aqui com a data da última atualização.</p>
<p>Para apagar seus dados, desinstale os módulos que não quer mais ou remova a extensão: o Chrome então apaga o que o Studio guardou. O Studio não guarda nada nos nossos servidores.</p>` },
};

const script = (pathLang) => { const L = P[pathLang]; return `
  <main class="doc">
    <h1 id="t">${L.title}</h1>
    <p class="date" id="d">${L.date}</p>
    <div id="b">${L.body}
    </div>
  </main>

  <footer>
    <div class="wrap">
      <div><span data-i18n="footer.by"></span> <a href="https://github.com/denio4321">denio4321</a> · <a href="https://deniolabs.dev">deniolabs</a> · MIT</div>
      <div data-i18n="footer.disclaimer"></div>
    </div>
  </footer>

  <script>
    // Texto de la política en es/en/pt. La ruta (/privacidad/, /privacy/, /privacidade/) fija el idioma de entrada; ?lang= y los botones lo cambian.
    const T = ${JSON.stringify(P).replace(/<\//g, '<\\/')};
    const PATH_LANG = '${pathLang}';
    const q = new URLSearchParams(location.search).get('lang');
    let current = q && T[q] ? q : PATH_LANG;
    const apply = () => {
      const t = T[current];
      document.documentElement.lang = current === 'pt' ? 'pt-BR' : current;
      document.title = t['meta.title'];
      document.getElementById('t').textContent = t.title;
      document.getElementById('d').textContent = t.date;
      // Solo texto nuestro (la tabla T de arriba)
      document.getElementById('b').innerHTML = t.body;
      for (const el of document.querySelectorAll('[data-i18n]')) el.textContent = t[el.dataset.i18n] ?? el.textContent;
      for (const el of document.querySelectorAll('[data-i18n-aria]')) el.setAttribute('aria-label', t[el.dataset.i18nAria] ?? el.getAttribute('aria-label'));
      document.getElementById('docs').href = t.guideHref;
      for (const b of document.querySelectorAll('[data-lang]')) b.setAttribute('aria-pressed', String(b.dataset.lang === current));
    };
    for (const b of document.querySelectorAll('[data-lang]')) {
      b.addEventListener('click', () => {
        current = b.dataset.lang;
        try { localStorage.setItem('habbui:lang', current); } catch { /* sin almacenamiento */ }
        history.replaceState(null, '', location.pathname + '?lang=' + current + location.hash);
        apply();
      });
    }
    {
      const btn = document.getElementById('theme'), th = window.__theme;
      const paint = () => { th.sync(); btn.setAttribute('aria-pressed', String(th.eff() === 'dark')); };
      paint();
      matchMedia('(prefers-color-scheme: dark)').addEventListener('change', paint);
      btn.addEventListener('click', () => {
        const next = th.eff() === 'dark' ? 'light' : 'dark';
        document.documentElement.dataset.theme = next;
        try { localStorage.setItem('habbui:theme', next); } catch { /* sin almacenamiento */ }
        paint();
      });
    }
    apply();
  </script>
</body>
</html>
`; };
const pages = { privacidad: ['es', 'Privacidad · Habbui Studio'], privacy: ['en', 'Privacy · Habbui Studio'], privacidade: ['pt', 'Privacidade · Habbui Studio'] };
for (const [dir, [lang, title]] of Object.entries(pages)) {
  const h = head.replace(/<title>.*<\/title>/, `<title>${title}</title>`).replace('<html lang="es">', `<html lang="${lang === 'pt' ? 'pt-BR' : lang}">`);
  const alts = ['privacidad', 'privacy', 'privacidade'].map((p, i) => `  <link rel="alternate" hreflang="${['es', 'en', 'pt-BR'][i]}" href="https://habbui.deniolabs.dev/${p}/">`).join('\n');
  // the canonical/alternate links must sit in <head>, before the open <style>
  const h2 = h.replace('  <style>', `  <link rel="canonical" href="https://habbui.deniolabs.dev/${dir}/">\n${alts}\n  <style>`);
  mkdirSync(`${ROOT}site/${dir}`, { recursive: true });
  writeFileSync(`${ROOT}site/${dir}/index.html`, h2.replace('<!doctype html>', '<!doctype html>\n<!-- Generada por scripts/privacy.mjs: no se edita a mano. -->') + css + '\n' + header + '\n' + script(lang));
}
