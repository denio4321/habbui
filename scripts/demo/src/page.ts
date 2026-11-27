// demo/index.html: the room (demo.js's mountRoom) with the page around it: texts in es/en/pt, the
// Room inspector and Packet logger switches, and "Use your avatar".
import { mountRoom } from './mount';
import { pickLang, t, onLang, setLang, type Key, type Lang } from './i18n';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const applyPage = () => {
  const lang = pickCurrent;
  document.documentElement.lang = lang === 'pt' ? 'pt-BR' : lang;
  document.title = t('meta.title');
  for (const el of document.querySelectorAll<HTMLElement>('[data-i18n]')) el.textContent = t(el.dataset.i18n as Key);
  for (const el of document.querySelectorAll<HTMLInputElement>('[data-i18n-placeholder]')) el.placeholder = t(el.dataset.i18nPlaceholder as Key);
  for (const b of document.querySelectorAll<HTMLElement>('[data-lang]')) b.setAttribute('aria-pressed', String(b.dataset.lang === lang));
};
let pickCurrent: Lang = pickLang();
onLang(applyPage);

const inspector = $<HTMLInputElement>('sw-inspector');
const logger = $<HTMLInputElement>('sw-logger');
const room = mountRoom($('room'), {
  overlays: inspector.checked,
  logger: logger.checked,
  loggerDock: $('dock'),
  interactive: true,
  lazy: false,
  lang: pickCurrent,
});
applyPage();
inspector.addEventListener('change', () => room.setOverlays(inspector.checked));
logger.addEventListener('change', () => room.setLogger(logger.checked));
for (const b of document.querySelectorAll<HTMLButtonElement>('[data-lang]')) {
  b.addEventListener('click', () => {
    pickCurrent = b.dataset.lang as Lang;
    try { localStorage.setItem('habbui:lang', pickCurrent); } catch { /* sin almacenamiento */ }
    setLang(pickCurrent);
    room.setLang(pickCurrent);
  });
}

// Use your avatar: Habbo's public API answers other websites, and the clothes come from images.habbo.com
const form = $<HTMLFormElement>('me-form');
const status = $<HTMLDivElement>('me-status');
const reset = $<HTMLButtonElement>('me-reset');
const go = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
const say = (text: string, err = false) => { status.textContent = text; status.classList.toggle('err', err); };
form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = $<HTMLInputElement>('me-name').value.trim();
  const hotel = $<HTMLSelectElement>('me-hotel').value;
  if (!name) return;
  go.disabled = true;
  say(t('me.loading', { name, hotel }));
  try {
    const user = await room.useAvatar(hotel, name);
    reset.hidden = false;
    say(t('me.done', { name: user.name }));
  } catch (err) {
    const m = err instanceof Error ? err.message : String(err);
    if (m === 'notfound') say(t('me.notfound', { name, hotel }), true);
    else if (m === 'private') say(t('me.private', { name }), true);
    else say(t('me.error', { hotel, e: m }), true);
  } finally {
    go.disabled = false;
  }
});
reset.addEventListener('click', () => {
  room.resetAvatar();
  reset.hidden = true;
  say('');
});
