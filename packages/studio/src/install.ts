/**
 * Página de revisión de instalación de Habbui Studio (ventana de la extensión).
 *
 * Es la única puerta por la que un módulo de terceros se registra: muestra el código COMPLETO, el origen, el tamaño,
 * el aviso y la casilla de consentimiento, y solo el clic de aquí hace que el service worker registre algo. Lo que se
 * muestra lo guardó el service worker al recibir la petición: esta página no vuelve a mandarle código.
 */
import { scanInvisibles, userScriptsLabel } from 'habbui/modules/peek';
import type { ReviewItem } from './lib/policy';

declare const chrome: any;

interface Pending { items: ReviewItem[]; batch: boolean }

const app = document.getElementById('app')!;
const token = location.hash.slice(1);

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, any> = {}, ...kids: Array<Node | string | null>): HTMLElementTagNameMap[K] => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') n.className = v; else if (k.startsWith('on')) (n as any)[k] = v; else if (v != null && v !== false) n.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of kids) if (c != null) n.append(c);
  return n;
};

const send = <T>(type: string, extra: Record<string, unknown> = {}): Promise<T> =>
  chrome.runtime.sendMessage({ type, token, ...extra }).then((res: any) => {
    if (!res?.ok) throw new Error(res?.error ?? 'sin respuesta');
    return res.result as T;
  });

// Esta página está solo en español (la ventana de revisión se abre desde el menú de Studio, que también lo está).
const friendly = (msg: string) => msg === 'userscripts-off'
  ? `Falta activar «${userScriptsLabel(chrome.i18n?.getUILanguage?.() ?? navigator.language)}» en los detalles de la extensión (chrome://extensions). La guía de Studio te lleva paso a paso.`
  : msg === 'quota' ? 'No hay espacio para guardar el módulo: desinstala alguno que no uses e inténtalo de nuevo.'
    : msg === 'rate-limited' ? 'Demasiado seguido: espera unos segundos e inténtalo de nuevo.'
      : msg;

const MARK_L = '\u27E6', MARK_R = '\u27E7';

/** El código completo con los invisibles y las marcas de dirección a la vista (nunca se interpretan como HTML). */
function codeBlock(source: string): { pre: HTMLElement; invisibles: number } {
  const scan = scanInvisibles(source);
  const pre = el('pre', {});
  for (const p of scan.parts) pre.append(typeof p === 'string' ? p : el('span', { class: 'inv', title: p.label }, `${MARK_L}${p.label}${MARK_R}`));
  return { pre, invisibles: scan.count };
}

const fmtDate = (iso: string) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('es'); };

/** Bloque de «conexiones a otras webs» de un módulo: lo que declara en `network`, ya validado por el service worker. */
function networkBlock(it: ReviewItem): HTMLElement | null {
  if (!it.network.length && !it.networkRemoved.length) return null;
  const added = new Set(it.networkAdded);
  const lines: Array<Node | string> = [];
  if (it.network.length) {
    lines.push(el('b', {}, 'Este módulo podrá conectarse a otras webs'));
    lines.push(el('ul', { class: 'hosts' }, ...it.network.map((h) => el('li', {}, `https://${h}`, it.updating && added.has(h) ? el('span', { class: 'tag' }, 'nueva') : null))));
    lines.push(el('span', {}, 'Studio hará por el módulo las peticiones a estas direcciones, y solo a estas. No se envían tus cookies ni tu sesión de Habbo, pero el módulo puede mandarles lo que ve en el juego (tu nombre, tu sala, lo que se dice) y lo que tú le des, como un token. Acepta solo si confías en esas webs.'));
  }
  if (it.updating && it.networkRemoved.length) lines.push(el('span', {}, `Ya no se conectará a: ${it.networkRemoved.map((h) => `https://${h}`).join(', ')}`));
  return el('div', { class: it.needsNetConsent ? 'warn' : 'note', role: 'note' }, ...lines);
}

function itemCard(it: ReviewItem, open: boolean): HTMLElement {
  const ver = it.updating && it.prevVersion && it.version && it.prevVersion !== it.version ? `v${it.prevVersion} → v${it.version}` : it.version ? `v${it.version}` : '';
  // `origin` lo fija el service worker (URL descargada, «Código pegado», «Archivo «x.js»»…): nunca texto de la página.
  const origin = it.url ?? it.origin;
  const kb = (n: number) => `${(n / 1024).toFixed(1)} KB`;
  const size = it.updating && it.prevSize != null && it.prevSize !== it.size ? `${kb(it.size)} (antes ${kb(it.prevSize)})` : kb(it.size);
  const { pre, invisibles } = codeBlock(it.source);
  const hash = it.prevSha256 && it.prevSha256 !== it.sha256 ? `${it.prevSha256} → ${it.sha256}` : it.sha256;
  return el('section', { class: 'item' },
    el('div', { class: 'head' },
      el('span', { class: 'name' }, it.name),
      ver ? el('span', { class: 'tag' }, ver) : null,
      it.signed ? el('span', { class: 'tag ok' }, `Firmado por el Market (clave ${it.signed.keyId})`) : null,
      it.updating ? el('span', { class: 'tag' }, 'ya instalado') : null,
      it.replacesOrigin ? el('span', { class: 'tag' }, 'sustituye a otro') : null),
    el('div', { class: 'meta' }, `id: ${it.id} · Origen: ${origin} · ${size} · ${it.lines} líneas`),
    el('div', { class: 'meta hash' }, `SHA-256: ${hash}`),
    invisibles > 0
      ? el('div', { class: 'warn', role: 'alert' }, el('span', {}, `Atención: el código contiene ${invisibles} caracteres invisibles o de control de dirección (marcados como ${MARK_L}U+\u2026${MARK_R}). Pueden hacer que el código parezca distinto de lo que hace en realidad.`))
      : null,
    networkBlock(it),
    el('details', { open }, el('summary', {}, 'Código completo'), pre));
}

function render(p: Pending) {
  const n = p.items.length;
  const needsConsent = p.items.some((i) => i.needsConsent);
  const signed = p.items.some((i) => i.signed);
  const staleSince = p.items.find((i) => i.revocationsStale)?.revocationsStale;
  const replacing = !p.batch && !!p.items[0].replacesOrigin;
  const updating = !p.batch && p.items[0].updating && !replacing;
  const needsNet = p.items.some((i) => i.needsNetConsent);
  const status = el('span', { id: 'status', role: 'status' });
  const agreeNet = needsNet ? el('input', { type: 'checkbox', id: 'agree-net' }) : null;
  const netHosts = [...new Set(p.items.filter((i) => i.needsNetConsent).flatMap((i) => i.network))].map((h) => `https://${h}`).join(', ');
  const agree = needsConsent ? el('input', { type: 'checkbox', id: 'agree' }) : null;
  const goText = p.batch ? `Migrar ${n === 1 ? 'el módulo' : `los ${n} módulos`}` : replacing ? 'Sustituir módulo' : updating ? 'Actualizar' : needsConsent ? 'Instalar y ejecutar' : 'Instalar';
  const go = el('button', { type: 'button', class: needsConsent ? 'danger' : '', disabled: true }, goText);
  const cancel = el('button', { type: 'button', class: 'ghost' }, 'Cancelar');
  // Anti clic instantáneo: el botón de instalar espera ~600 ms tras ver la ventana con el foco, y se reinicia al volver a enfocarla.
  let armed = false, armTimer: number | undefined;
  const refresh = () => { go.disabled = !armed || (needsConsent && !agree?.checked) || (needsNet && !agreeNet?.checked); };
  const disarm = () => {
    armed = false; clearTimeout(armTimer); refresh();
    if (document.visibilityState === 'visible' && document.hasFocus()) armTimer = window.setTimeout(() => { armed = true; refresh(); }, 600);
  };
  if (agree) agree.addEventListener('change', refresh);
  if (agreeNet) agreeNet.addEventListener('change', refresh);
  window.addEventListener('focus', disarm);
  document.addEventListener('visibilitychange', disarm);
  disarm();

  go.addEventListener('click', async () => {
    go.disabled = cancel.disabled = true;
    status.className = ''; status.textContent = 'Instalando…';
    try {
      const res = await send<{ warnings?: string[] }>('habbui:install:confirm', { consent: !!agree?.checked, netConsent: !!agreeNet?.checked });
      if (res?.warnings?.length) {
        // Se instaló, pero el código falló al ejecutarse: se queda abierta para que se lea el error.
        status.className = 'err';
        status.textContent = `Instalado, pero el código tiene un error: ${res.warnings.join(' · ')}. Puedes desinstalarlo desde el menú de Studio.`;
        cancel.textContent = 'Cerrar'; cancel.disabled = false;
        cancel.onclick = () => window.close();
        return;
      }
      status.textContent = p.batch ? 'Módulos migrados. Ya puedes cerrar esta ventana.' : 'Instalado. Ya puedes cerrar esta ventana.';
      setTimeout(() => window.close(), 900);
    } catch (e) {
      status.className = 'err';
      status.textContent = `No se pudo instalar: ${friendly(e instanceof Error ? e.message : String(e))}`;
      refresh(); cancel.disabled = false;
    }
  });
  cancel.addEventListener('click', async () => {
    cancel.disabled = go.disabled = true;
    try { await send('habbui:install:cancel'); } catch { /* ya no estaba */ }
    window.close();
  });

  app.replaceChildren(
    el('h1', {}, p.batch ? `La página del juego dice que tenías ${n} ${n === 1 ? 'módulo' : 'módulos'} de la versión anterior` : replacing ? 'Sustituir módulo' : updating ? 'Actualizar módulo' : 'Instalar módulo'),
    el('p', { class: 'sub' }, p.batch
      ? 'Esa lista la da la página, no Studio: revisa el código de cada uno. Al migrarlos pasan a Studio y se ejecutan dentro del juego.'
      : 'Revisa el código antes de instalar. Nada se ejecuta hasta que lo aceptes aquí.'),
    ...(replacing ? [el('div', { class: 'warn', role: 'alert' }, el('b', {}, 'Esto no es una actualización: cambia el módulo por código de otra fuente.'),
      el('span', {}, `Instalado desde ${p.items[0].replacesOrigin} → nuevo: ${p.items[0].url ?? p.items[0].origin}. Se borrará la sesión guardada con las webs concedidas al módulo anterior.`))] : []),
    ...p.items.map((it) => itemCard(it, !p.batch || n <= 3)),
    ...(staleSince ? [el('div', { class: 'warn', role: 'note' }, el('span', {}, `Studio no ha podido actualizar la lista de módulos retirados del Market desde el ${fmtDate(staleSince)}.`))] : []),
    signed
      ? el('div', { class: 'note' }, 'Revisado y firmado por el Market de Habbui. Aun así, se ejecuta dentro del juego con tu sesión: revisa el código si tienes dudas.')
      : needsConsent
      ? el('div', { class: 'warn', role: 'note' },
        el('b', {}, 'Cuidado: el código de un módulo es peligroso si no sabes de dónde viene.'),
        el('span', {}, 'Se ejecuta dentro del juego con tu sesión abierta: puede leer tus mensajes privados, hablar, comerciar o gastar créditos en tu nombre y mandar tus datos a otra web. Nadie revisa estos módulos. Si alguien te pide que pegues código aquí, no lo hagas.'))
      : el('div', { class: 'note' }, 'Es la misma URL que la versión instalada. Aun así, el módulo se ejecuta dentro del juego con tu sesión.'),
    ...(agree ? [el('label', { class: 'agree', for: 'agree' }, agree, 'He leído el código o confío en quien lo hizo, y entiendo que puede usar mi cuenta.')] : []),
    ...(agreeNet ? [el('label', { class: 'agree', for: 'agree-net' }, agreeNet, p.batch && n > 1 ? 'Acepto que estos módulos se conecten a las webs indicadas.' : `Acepto que este módulo se conecte a ${netHosts}.`)] : []),
    el('div', { class: 'bar' }, el('div', {}, go, cancel, status)),
  );
}

(async () => {
  if (!token) { app.replaceChildren(el('p', { class: 'sub' }, 'Esta página se abre desde el menú de Habbui Studio en el juego.')); return; }
  try {
    render(await send<Pending>('habbui:install:get'));
  } catch (e) {
    app.replaceChildren(el('p', { class: 'sub', role: 'alert' }, `${e instanceof Error ? e.message : e} Vuelve a pedir la instalación desde el juego.`));
  }
})();
