/**
 * Página de bienvenida de Habbui Studio (se abre sola al instalar y desde «¿No lo encuentras?» en el juego).
 * Guía de 3 pasos para activar el interruptor «Allow User Scripts» de Chrome, con el estado en vivo arriba.
 * Los textos salen de `_locales` (en, es, pt_BR). Las herramientas integradas no necesitan el interruptor.
 */
import { createToggleWatcher, userScriptsLabel } from 'habbui/modules/peek';
import { welcomeStatus, type WelcomeStatus } from './lib/welcome';

declare const chrome: any;

const t = (key: string, ...subs: string[]) => chrome.i18n.getMessage(key, subs) as string;
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const lang = chrome.i18n.getUILanguage?.() ?? navigator.language;
document.documentElement.lang = String(lang).split('-')[0];
// El nombre exacto que muestra Chrome en el idioma de la extensión; si falta el mensaje, el de la tabla del SDK.
const label = t('userScriptsLabel') || userScriptsLabel(lang);
document.title = t('appName');

$('title').textContent = t('welcomeTitle');
$('builtin').textContent = t('welcomeBuiltin');
$('s1-title').textContent = t('step1Title');
$('s1-text').textContent = t('step1Text');
$('open').textContent = t('step1Btn');
$('s2-title').textContent = t('step2Title', label);
$('s2-text').textContent = t('step2Text');
$('mock-label').textContent = label;
$('mock-desc').textContent = t('userScriptsDesc');
$('s3-title').textContent = t('step3Title');
$('s3-text').textContent = t('step3Text');
$('reload-help').textContent = t('reloadHelp');
$('reload-btn').textContent = t('reloadBtn');

// Ilustración: apagado y, una vez, el interruptor pasa a encendido. Se repite solo al pasar el ratón o enfocar el paso.
// Con «reducir movimiento» no hay animación: el CSS enseña los dos estados uno al lado del otro.
{
  const mock = $('mock'), step = $('step2');
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let timer: number | undefined;
  const play = () => {
    if (still) return;
    clearTimeout(timer);
    mock.classList.remove('on');
    timer = window.setTimeout(() => mock.classList.add('on'), 700);
  };
  play();
  step.addEventListener('mouseenter', play);
  step.addEventListener('focusin', play);
}

$('open').addEventListener('click', () => chrome.tabs.create({ url: `chrome://extensions/?id=${chrome.runtime.id}` }));
// Tras recargar Studio, las pestañas de Habbo se quedan con el puente viejo: el service worker reabre esta guía
// (por `reopenWelcome`) para decir que hay que recargar el juego.
$('reload-btn').addEventListener('click', async () => {
  try { await chrome.storage.local.set({ reopenWelcome: true }); } catch { /* se recarga igualmente */ }
  chrome.runtime.reload();
});

// Variantes con aviso arriba: `#reloaded` (tras «Recargar Studio») y `#moved` (actualización desde la 0.1).
{
  const key = location.hash === '#reloaded' ? 'noticeReloaded' : location.hash === '#moved' ? 'noticeMoved' : '';
  if (key) { const n = $('notice'); n.textContent = t(key); n.hidden = false; }
}

function paint(s: WelcomeStatus) {
  $('status').dataset.s = s === 'on' ? 'on' : 'waiting';
  $('status-text').textContent = s === 'on' ? t('statusOn') : s === 'reload' ? t('statusReload') : t('statusWaiting');
  $('reload').classList.toggle('show', s === 'reload');
}

let returnedAt: number | undefined;
let pageOn = false;
let swOn = false;

/** ¿Funciona `chrome.userScripts` en esta página? (con el interruptor apagado no existe o lanza). */
async function probePage(): Promise<boolean> {
  try { if (!chrome.userScripts) return false; await chrome.userScripts.getScripts(); return true; } catch { return false; }
}
async function askWorker(): Promise<boolean> {
  try { return !!(await chrome.runtime.sendMessage({ type: 'habbui:welcome:status' }))?.result?.userScripts; } catch { return false; }
}

const watcher = createToggleWatcher({
  check: async () => { [swOn, pageOn] = await Promise.all([askWorker(), probePage()]); return swOn; },
  onTick: () => { if (swOn) { returnedAt = undefined; wasHidden = false; } paint(welcomeStatus({ swOn, pageOn, returnedAt, now: Date.now() })); },
  onChange: () => paint(welcomeStatus({ swOn, pageOn, returnedAt, now: Date.now() })),
  visible: () => document.visibilityState === 'visible',
  intervalMs: 1500,
});

// «Volvió» = estuvo oculta (el usuario fue a los ajustes) y vuelve a verse; abrir la página no cuenta.
let wasHidden = false;
const back = () => {
  if (document.visibilityState === 'hidden') { wasHidden = true; return; }
  // Cada vuelta empieza la cuenta de nuevo: la espera de 6 s se mide desde la última vez que volvió.
  if (wasHidden) { returnedAt = Date.now(); wasHidden = false; }
  watcher.poke();
};
document.addEventListener('visibilitychange', back);
window.addEventListener('focus', back);

paint('waiting');
watcher.start();
