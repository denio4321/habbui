/**
 * Service worker de Habbui Studio: gestor de módulos de terceros.
 *
 * - Guarda en `chrome.storage.local` los registros (`records`) y el código de cada módulo (`src:<id>`).
 * - Los registra con `chrome.userScripts` (mundo MAIN, solo páginas de Habbo): el navegador ejecuta el código como
 *   user script; nada de esto se evalúa como texto. Requiere «Allow User Scripts» (el interruptor de Chrome) en los detalles de la
 *   extensión: si está apagado `chrome.userScripts` puede ser `undefined` y aquí nunca se rompe nada.
 * - Frontera de confianza: una instalación O ACTUALIZACIÓN pedida desde la página NUNCA registra directamente. Abre
 *   `install.html` (ventana de la extensión) con el código completo; solo se registra tras el clic del usuario allí.
 *   El código lo baja este worker (o lo trae la página y entonces pide consentimiento y no deja URL de actualización).
 * - Storage: `unlimitedStorage` (manifest) existe solo para que los módulos guardados (hasta 2 MB cada uno, 6 MB por
 *   migración en lote) y los ajustes por módulo (hasta 1 MB cada uno, solo en local) no choquen con la cuota de 10 MB de
 *   `storage.local`. Justificación para la ficha de la tienda: «guarda localmente el código de los módulos que el
 *   usuario instala y sus ajustes». No se usa para nada más.
 * - `ctx.storage` de los módulos: canal directo `externally_connectable` (punto a punto, no `window.postMessage`), con una
 *   capacidad (`cap:<id>`) que solo lleva el user script de ese módulo. Los datos van en `data:<id>`.
 * - Además descarga la tabla de nombres de paquetes de Sulek (`habbui:fetch`), restringida a `/releases/`.
 * - Market de Habbui (`lib/registry.ts`): lo que se descarga de `/registry/` se instala solo si su firma Ed25519 es
 *   válida con una clave FIJADA en el build, y `revocations.json` (firmado) desactiva los módulos retirados.
 *
 * Contrato de errores hacia la página (mensajes exactos): `rate-limited`, `quota`, `userscripts-off`, `needs-review`
 * (la operación abrió install.html y no se aplica sola). El resto son textos en español para mostrar tal cual.
 */
import { peekModule } from 'habbui/modules/peek';
import { wrap } from './lib/wrap';
import {
  REGISTRY, registryTarget, verifyModuleDownload, verifyRevocations,
  type RevocationState, type SignedModule,
} from './lib/registry';
import {
  HABBO_MATCHES, MAX_SOURCE, NET_CONCURRENCY, NET_CONCURRENCY_MODULE, NET_MAX, NET_MAX_RESPONSE, NET_WINDOW, STORE_LOAD_MAX, STORE_LOAD_WINDOW, STORE_WRITE_MAX, STORE_WRITE_WINDOW, applyStoreWrite,
  AUTH_STATE_TTL, authError, sanitizeChromeMessage, buildAuthUrl, parseAuthResult, buildReviewItem, capEquals, isAllowedFetchUrl, isExposedResponseHeader, isHabboPageSender, isHabboSender, isInstallPageSender, isRpcOp,
  mergeLegacy, normalizeUrl, parseInstallRequest, parseNetMessage, parseStoreMessage, versionLt,
  type ExternalSenderLike, type ParsedItem, type ReviewItem, type RpcOp, type SenderLike,
} from './lib/policy';

declare const chrome: any;

interface Rec {
  id: string; name: string; version?: string; origin: string;
  kind: 'url' | 'file' | 'paste' | 'catalog'; url?: string; hash: string; size?: number; enabled: boolean; installedAt: number;
  /** Hosts a los que el usuario dejó conectarse al módulo (los de la revisión aceptada). Ausente = ninguno. */
  network?: string[];
  /** Firmado por el Market al instalarlo (verificado entonces). */
  signed?: { origin: string; keyId: string; version: string };
  /** El Market retiró esta versión: Studio la desactivó. Solo se limpia instalando otra versión. */
  revoked?: { at: number; version: string; revokedAt: string };
}
interface Pending {
  items: ReviewItem[]; batch: boolean; tabId?: number; frameId?: number; documentId?: string; windowId?: number; createdAt: number;
}

const RECORDS = 'records';
const SCRIPT = (id: string) => `m:${id}`;
const PENDING = (token: string) => `pending:${token}`;
const INSTALL_URL = () => chrome.runtime.getURL('install.html');
const WELCOME_URL = () => chrome.runtime.getURL('welcome.html');
const PENDING_TTL = 15 * 60 * 1000;
const TOMBS = 'pendingUnregister';
const REOPEN_WELCOME = 'reopenWelcome';
const UPDATES_CACHE = 'updatesCache';
const UPDATES_EVERY = 10 * 60 * 1000;
const RATE_MS = 4000;
const DOWNLOAD_TIMEOUT = 20_000;
const MAX_FETCH = 8 * 1024 * 1024;
const REVOCATIONS = 'revocations';
const REVOCATIONS_CHECKED = 'revocationsCheckedAt';
const REVOCATIONS_EVERY = 10 * 60 * 1000;
const REVOCATIONS_WAIT = 3000;
const REVOCATIONS_MAX = 1024 * 1024;
const STALE_GRACE = 3_600_000;
const CAP = (id: string) => `cap:${id}`;
const DATA = (id: string) => `data:${id}`;
const VAULT = (id: string) => `vault:${id}`;
const WRAP_VERSION = 3;
const WRAP_VERSION_KEY = 'wrapVersion';

// ---------- utilidades ----------

/** Todas las escrituras en storage pasan por aquí, de una en una. */
let chain: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.catch(() => {});
  return run;
}

/** Igual, pero para abrir revisiones: dos peticiones a la vez no pueden abrir dos ventanas. */
let reviewChain: Promise<unknown> = Promise.resolve();
function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const run = reviewChain.then(fn, fn);
  reviewChain = run.catch(() => {});
  return run;
}

const errText = (e: unknown) => {
  const msg = e instanceof Error ? e.message : String(e);
  // Cuota de storage: un código estable que la página traduce a su texto.
  return /QUOTA_BYTES|quota/i.test(msg) ? 'quota' : msg;
};

/** Límite por pestaña y operación: la página no puede abrir ventanas o pestañas en bucle. */
const lastOp = new Map<string, number>();
function rateLimit(op: string, sender: SenderLike) {
  const key = `${op}:${sender.tab?.id ?? '-'}`, t = Date.now(), last = lastOp.get(key);
  if (last != null && t - last < RATE_MS) throw new Error('rate-limited');
  if (lastOp.size > 200) lastOp.clear();
  lastOp.set(key, t);
}

/** Límite de almacenamiento por pestaña, módulo y operación (ventana fija). */
const storeRate = new Map<string, { start: number; n: number }>();
function storeRateLimit(key: string, windowMs: number, max: number) {
  const t = Date.now(), e = storeRate.get(key);
  if (!e || t - e.start >= windowMs) {
    if (storeRate.size > 500) storeRate.clear();
    storeRate.set(key, { start: t, n: 1 });
    return;
  }
  if (++e.n > max) throw new Error('rate-limited');
}

/** Capacidad de almacenamiento de un módulo: la crea si falta (módulos anteriores a 0.3.0) o la renueva con `rotate`. */
async function ensureCap(id: string, opts: { rotate?: boolean } = {}): Promise<string> {
  const key = CAP(id);
  if (!opts.rotate) {
    const have = (await chrome.storage.local.get(key))[key];
    if (typeof have === 'string' && have) return have;
  }
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const cap = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  await chrome.storage.local.set({ [key]: cap });
  return cap;
}

async function sha256(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function getRecords(): Promise<Record<string, Rec>> {
  return (await chrome.storage.local.get(RECORDS))[RECORDS] ?? {};
}
async function getSource(id: string): Promise<string | undefined> {
  const key = `src:${id}`;
  return (await chrome.storage.local.get(key))[key];
}
async function getTombs(): Promise<string[]> {
  return (await chrome.storage.local.get(TOMBS))[TOMBS] ?? [];
}
async function setTombs(list: string[]) {
  if (list.length) await chrome.storage.local.set({ [TOMBS]: list }); else await chrome.storage.local.remove(TOMBS);
}

/** ¿Está activado «Allow User Scripts»? Con el interruptor apagado `chrome.userScripts` falla o no existe. */
async function userScriptsOn(): Promise<boolean> {
  try {
    if (!chrome.userScripts) return false;
    await chrome.userScripts.getScripts();
    return true;
  } catch { return false; }
}

/** Lee el cuerpo con tope: content-length no basta, así que también se corta al pasarse mientras se lee. */
async function readBytesCapped(r: Response, max: number, tooBig: string): Promise<Uint8Array> {
  const len = Number(r.headers?.get?.('content-length'));
  if (len > max) throw new Error(tooBig);
  if (!r.body?.getReader) {
    // Sin cuerpo en streaming (respuestas simuladas): se lee entero y se mira el tamaño después.
    const b = typeof r.arrayBuffer === 'function' ? new Uint8Array(await r.arrayBuffer()) : new TextEncoder().encode(await r.text());
    if (b.byteLength > max) throw new Error(tooBig);
    return b;
  }
  const reader = r.body.getReader();
  const chunks: Uint8Array[] = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    got += value.byteLength;
    if (got > max) { reader.cancel().catch(() => {}); throw new Error(tooBig); }
    chunks.push(value);
  }
  const out = new Uint8Array(got);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.byteLength; }
  return out;
}
async function readCapped(r: Response, max: number, tooBig: string): Promise<string> {
  return new TextDecoder().decode(await readBytesCapped(r, max, tooBig));
}

/** Descarga los bytes de un módulo (sin interpretarlos) con cabeceras y URL final, para poder verificar la firma. */
async function downloadBytes(url: string): Promise<{ bytes: Uint8Array; headers: Headers; finalUrl: string }> {
  const n = normalizeUrl(url);
  if (!n) throw new Error('la URL tiene que empezar por https://');
  let r: Response;
  try { r = await fetch(n, { cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT) }); }
  catch (e) { throw new Error((e as Error)?.name === 'TimeoutError' ? 'la descarga tardó demasiado (más de 20 s)' : errText(e)); }
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  // Tras las redirecciones: sigue siendo https.
  if (r.url && !normalizeUrl(r.url)) throw new Error('la descarga acabó en una dirección no segura');
  const bytes = await readBytesCapped(r, MAX_SOURCE, 'el módulo es demasiado grande (máximo 2 MB)');
  return { bytes, headers: r.headers, finalUrl: r.url || n };
}

interface Fetched { source: string; sha256: string; signed?: SignedModule }

/**
 * Descarga un módulo por URL. Si es del Market (origin y `/registry/` de una clave fijada), solo se acepta con firma
 * válida y la huella es la de los bytes firmados. Cualquier otra URL se trata como siempre.
 */
async function fetchModule(url: string): Promise<Fetched> {
  const n = normalizeUrl(url);
  if (!n) throw new Error('la URL tiene que empezar por https://');
  const target = registryTarget(n);
  const d = await downloadBytes(n);
  if (!target) {
    const source = new TextDecoder().decode(d.bytes);
    return { source, sha256: await sha256(source) };
  }
  const signed = await verifyModuleDownload(target, d.bytes, d.headers, d.finalUrl);
  // Los bytes firmados y el texto que se revisa y se guarda tienen que ser lo mismo.
  if ((await sha256(signed.source)) !== signed.sha256) throw new Error('La huella SHA-256 del código no coincide con la firmada: no se instala.');
  return { source: signed.source, sha256: signed.sha256, signed };
}

// ---------- retiradas del Market (revocations.json) ----------

async function getRevocations(): Promise<Record<string, RevocationState>> {
  const all = (await chrome.storage.local.get(REVOCATIONS))[REVOCATIONS] ?? {};
  // Solo cuentan los registros que esta build conoce: un estado de otra build no retira nada aquí.
  return Object.fromEntries(Object.entries<RevocationState>(all).filter(([origin]) => REGISTRY.some((c) => c.origin === origin)));
}
const revokedBy = (states: Record<string, RevocationState>) => new Map(Object.values(states).flatMap((s) => s.revoked.map((r) => [r.sha256, r] as const)));
/** `generatedAt` de la lista más antigua que ya caducó hace más de una hora (la actualización falla desde entonces), si la hay. */
function staleSince(states: Record<string, RevocationState>): string | undefined {
  const old = Object.values(states).filter((s) => s.expiresAt && Date.now() > Date.parse(s.expiresAt) + STALE_GRACE);
  return old.length ? old.map((s) => s.generatedAt).sort()[0] : undefined;
}

/** Instalar una versión retirada o bajar de versión un módulo firmado no se puede, venga como venga el código. */
function checkAllowed(item: { id: string; version?: string; sha256: string; signed?: { version: string } }, existing: Rec | undefined, revoked: Map<string, unknown>) {
  if (revoked.has(item.sha256)) throw new Error(`Esta versión de «${item.id}» (v${item.version ?? '?'}) está retirada por el Market: no se puede instalar.`);
  if (item.signed && existing?.signed && versionLt(item.signed.version, existing.signed.version)) {
    throw new Error(`La versión del Market (v${item.signed.version}) es anterior a la instalada (v${existing.signed.version}): no se instala.`);
  }
}

let revocationsInFlight: Promise<void> | undefined;
/** Descarga y verifica `revocations.json` de cada Market. Cualquier fallo se ignora: se conserva el último estado bueno. */
function refreshRevocations(force = false): Promise<void> {
  if (!REGISTRY.length) return Promise.resolve();
  revocationsInFlight ??= (async () => {
    if (!force) {
      const at = (await chrome.storage.session.get(REVOCATIONS_CHECKED))[REVOCATIONS_CHECKED];
      if (typeof at === 'number' && Date.now() - at < REVOCATIONS_EVERY) { await applyRevocations(); return; } // sin red: solo se aplica lo ya guardado
    }
    await chrome.storage.session.set({ [REVOCATIONS_CHECKED]: Date.now() }).catch(() => {});
    for (const cfg of REGISTRY) {
      try {
        const r = await fetch(`${cfg.origin}/registry/revocations.json`, { cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT) });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        if (r.url && new URL(r.url).origin !== cfg.origin) throw new Error('la lista acabó en otra dirección');
        const bytes = await readBytesCapped(r, REVOCATIONS_MAX, 'la lista de retirados es demasiado grande');
        await serial(async () => {
          const all = (await chrome.storage.local.get(REVOCATIONS))[REVOCATIONS] ?? {};
          const { state, stale } = await verifyRevocations(cfg.origin, bytes, r.headers, all[cfg.origin], Date.now());
          if (stale) console.warn('[habbui sw] la lista de retirados del Market está caducada desde', state.expiresAt);
          await chrome.storage.local.set({ [REVOCATIONS]: { ...all, [cfg.origin]: state } });
        });
      } catch (e) { console.warn('[habbui sw] revocaciones', e); }
    }
    await applyRevocations();
  })().catch((e) => console.warn('[habbui sw] revocaciones', e)).finally(() => { revocationsInFlight = undefined; });
  return revocationsInFlight;
}

/** Espera a la lista de retiradas como mucho unos segundos: instalar no se queda colgado si el Market no contesta. */
async function waitRevocations(): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { await Promise.race([refreshRevocations(), new Promise<void>((res) => { timer = setTimeout(res, REVOCATIONS_WAIT); })]); }
  finally { clearTimeout(timer); }
}

/** Desactiva los módulos instalados cuya huella está en alguna lista de retirados. */
function applyRevocations(): Promise<void> {
  return serial(async () => {
    const revoked = revokedBy(await getRevocations());
    if (!revoked.size) return;
    const recs = await getRecords();
    let changed = false;
    for (const rec of Object.values(recs)) {
      const hit = revoked.get(rec.hash);
      if (!hit || rec.revoked) continue;
      rec.enabled = false;
      rec.revoked = { at: Date.now(), version: rec.version ?? hit.version, revokedAt: hit.revokedAt };
      await dropScript(rec.id);
      await chrome.storage.local.remove(VAULT(rec.id)); // una versión retirada se trata como comprometida
      changed = true;
    }
    if (!changed) return;
    await chrome.storage.local.set({ [RECORDS]: recs });
    await chrome.storage.session.remove(UPDATES_CACHE).catch(() => {});
    void notifyAll();
  });
}

// ---------- user scripts ----------

async function upsertScript(id: string, source: string) {
  const cap = await ensureCap(id);
  const script = { id: SCRIPT(id), matches: HABBO_MATCHES, allFrames: true, runAt: 'document_idle', world: 'MAIN', js: [{ code: wrap(id, source, { cap, extId: chrome.runtime.id }) }] };
  const existing = await chrome.userScripts.getScripts({ ids: [script.id] });
  if (existing.length) await chrome.userScripts.update([script]);
  else await chrome.userScripts.register([script]);
}

async function dropScript(id: string) {
  try {
    if (!(await userScriptsOn())) return;
    await chrome.userScripts.unregister({ ids: [SCRIPT(id)] });
  } catch { /* no estaba registrado */ }
}

/**
 * Deja los user scripts del navegador igual que los registros: aplica las bajas pendientes (desinstalaciones hechas
 * con el interruptor apagado), repone los que faltan y quita los huérfanos.
 */
function syncRegistrations(): Promise<void> {
  return serial(async () => {
    if (!(await userScriptsOn())) return;
    const tombs = await getTombs();
    if (tombs.length) {
      await chrome.userScripts.unregister({ ids: tombs.map(SCRIPT) }).catch(() => {});
      await setTombs([]);
    }
    // Los scripts registrados por versiones anteriores llevan el wrap antiguo (sin `storage` o sin `net`): se reescriben una vez.
    const rewrap = (await chrome.storage.local.get(WRAP_VERSION_KEY))[WRAP_VERSION_KEY] !== WRAP_VERSION;
    let rewrapOk = rewrap;
    const recs = await getRecords();
    const revoked = revokedBy(await getRevocations());
    // Un módulo desactivado o retirado no puede quedar registrado en el navegador.
    const blocked = (rec: Rec | undefined) => !rec || !rec.enabled || !!rec.revoked || revoked.has(rec.hash);
    const have = new Set<string>((await chrome.userScripts.getScripts()).map((s: { id: string }) => s.id));
    for (const rec of Object.values(recs)) {
      if (blocked(rec) || (have.has(SCRIPT(rec.id)) && !rewrap)) continue;
      const source = await getSource(rec.id);
      if (source != null) { try { await upsertScript(rec.id, source); } catch (e) { rewrapOk = false; console.warn('[habbui sw] registro', rec.id, e); } }
    }
    if (rewrap && rewrapOk && Object.keys(recs).length) await chrome.storage.local.set({ [WRAP_VERSION_KEY]: WRAP_VERSION });
    const orphans = [...have].filter((sid) => sid.startsWith('m:') && blocked(recs[sid.slice(2)]));
    if (orphans.length) await chrome.userScripts.unregister({ ids: orphans }).catch(() => {});
  });
}

/**
 * Instalación en caliente: ejecuta el módulo ya en el documento que lo pidió (no necesita el permiso `tabs`).
 * Devuelve el error del código del módulo, si lo hubo: `execute` no lanza, lo deja en el `InjectionResult`.
 */
async function hotExecute(p: { tabId?: number; frameId?: number; documentId?: string }, id: string, source: string, fresh: boolean): Promise<string | undefined> {
  if (p.tabId == null) return undefined;
  try {
    const cap = await ensureCap(id);
    const results = await chrome.userScripts.execute({
      target: p.documentId ? { tabId: p.tabId, documentIds: [p.documentId] } : { tabId: p.tabId, frameIds: [p.frameId ?? 0] },
      world: 'MAIN',
      injectImmediately: true,
      js: [{ code: wrap(id, source, { fresh, cap, extId: chrome.runtime.id }) }],
    });
    const err = (Array.isArray(results) ? results : []).find((r: any) => r?.error)?.error;
    return err ? String(err.message ?? err).slice(0, 300) : undefined;
  } catch (e) { console.warn('[habbui sw] ejecución en caliente', id, e); return undefined; }
}

/** Avisa a todas las pestañas y marcos de Habbo (y a la de origen) de que la lista de módulos cambió. */
async function notifyAll(origin?: number) {
  const ids = new Set<number>();
  try { for (const t of await chrome.tabs.query({ url: HABBO_MATCHES })) if (t?.id != null) ids.add(t.id); } catch { /* sin API */ }
  if (origin != null) ids.add(origin);
  for (const id of ids) Promise.resolve(chrome.tabs.sendMessage(id, { type: 'habbui:event', name: 'changed' })).catch(() => {});
}

// ---------- instalación: pasa siempre por install.html ----------

async function sessionGet<T>(key: string): Promise<T | undefined> { return (await chrome.storage.session.get(key))[key]; }

/** Quita las revisiones caducadas y devuelve las que siguen abiertas. */
async function livePending(): Promise<Pending[]> {
  const all = await chrome.storage.session.get(null);
  const stale: string[] = [];
  const live: Pending[] = [];
  for (const [k, v] of Object.entries<any>(all)) {
    if (!k.startsWith('pending:')) continue;
    let open = false;
    if (Date.now() - v.createdAt < PENDING_TTL) open = v.windowId == null ? Date.now() - v.createdAt < 30_000 : await chrome.windows.get(v.windowId).then(() => true, () => false);
    if (open) live.push(v); else stale.push(k);
  }
  if (stale.length) await chrome.storage.session.remove(stale);
  return live;
}

/**
 * Abre `install.html` con lo que hay que revisar. `build` prepara los ReviewItem (descargas incluidas) y solo corre
 * si no hay ya una ventana abierta; si la hay, se pone al frente y se avisa.
 */
function openReview(op: string, sender: SenderLike, batch: () => boolean, build: () => Promise<ReviewItem[]>): Promise<void> {
  return exclusive(async () => {
    if (!(await userScriptsOn())) throw new Error('userscripts-off');
    const live = await livePending();
    if (live.length) {
      rateLimit('focus', sender); // enfocar también tiene tope: la página no puede robar el foco en bucle
      const wid = live.find((p) => p.windowId != null)?.windowId;
      if (wid != null) await chrome.windows.update(wid, { focused: true }).catch(() => {});
      throw new Error('Ya hay una ventana de instalación abierta: la he puesto al frente. Termina con ella o ciérrala.');
    }
    rateLimit(op, sender);
    const items = await build();
    const token = crypto.randomUUID();
    const pending: Pending = { items, batch: batch(), tabId: sender.tab?.id, frameId: sender.frameId, documentId: sender.documentId, createdAt: Date.now() };
    try { await chrome.storage.session.set({ [PENDING(token)]: pending }); }
    catch { throw new Error('El código es demasiado grande para la revisión: instala los módulos de uno en uno.'); }
    try {
      const win = await chrome.windows.create({ url: `${INSTALL_URL()}#${token}`, type: 'popup', width: 640, height: 780, focused: true });
      await chrome.storage.session.set({ [PENDING(token)]: { ...pending, windowId: win?.id } });
    } catch (e) {
      await chrome.storage.session.remove(PENDING(token)).catch(() => {});
      throw new Error(`No se pudo abrir la ventana de revisión: ${errText(e)}`);
    }
  });
}

/** Prepara lo que ve el usuario: aplica retiradas y bajadas de versión (todos los orígenes) y añade huella y firma. */
async function reviewItem(prior: ReviewItem[], it: ParsedItem, got: Fetched, downloaded: boolean, existing: Rec | undefined): Promise<ReviewItem> {
  if (got.signed) await waitRevocations();
  const states = await getRevocations();
  const signed = got.signed && { keyId: got.signed.keyId, version: got.signed.version, origin: got.signed.origin };
  const item = buildReviewItem(it, got.source, downloaded, existing, { sha256: got.sha256, signed });
  checkAllowed(item, existing, revokedBy(states));
  if (prior.some((x) => x.id === item.id)) throw new Error(`el módulo «${item.id}» está repetido`);
  if (got.signed) item.revocationsStale = staleSince(states);
  return item;
}

async function requestInstall(req: unknown, sender: SenderLike): Promise<{ status: 'review' }> {
  let batch = false;
  await openReview('install', sender, () => batch, async () => {
    const parsed = parseInstallRequest(req);
    batch = parsed.batch;
    const recs = await getRecords();
    const items: ReviewItem[] = [];
    for (const it of parsed.items) {
      // De una URL el código lo baja este worker: lo que se revisa es lo que se instala, aunque la página diga otra cosa.
      // Lo que trae la página (pegado, archivo, lote) no deja URL: no hay de dónde actualizarlo sin que el usuario lo vea.
      const downloaded = !parsed.batch && (it.kind === 'url' || it.kind === 'catalog');
      const got: Fetched = downloaded ? await fetchModule(it.url!) : { source: it.source!, sha256: await sha256(it.source!) };
      const id = peekModule(got.source).id;
      // Una migración solo trae módulos que no están instalados: no puede pisar uno existente.
      if (parsed.batch && id && recs[id]) throw new Error(`«${id}» ya está instalado: la migración no puede sustituirlo`);
      items.push(await reviewItem(items, it, got, downloaded, id ? recs[id] : undefined));
    }
    return items;
  });
  return { status: 'review' };
}

/** Clic del usuario en install.html. Registra, ejecuta en caliente y avisa a las pestañas. */
async function confirmInstall(token: string, consent: boolean, netConsent = false): Promise<{ installed: string[]; warnings: string[] }> {
  await waitRevocations(); // fuera de serial(): refreshRevocations también escribe por ahí
  return serial(async () => {
    const pending = await sessionGet<Pending>(PENDING(token));
    if (!pending) throw new Error('Esta revisión ya no está disponible. Vuelve a pedir la instalación.');
    if (!(await userScriptsOn())) throw new Error('userscripts-off');
    if (pending.items.some((i) => i.needsConsent) && !consent) throw new Error('Falta marcar la casilla de consentimiento.');
    if (pending.items.some((i) => i.needsNetConsent) && !netConsent) throw new Error('Falta marcar la casilla de conexiones a otras webs.');
    const recs = await getRecords();
    // Otra vez aquí: entre la revisión y el clic pudo llegar una retirada. La huella se recalcula, no se fía de lo guardado.
    const revoked = revokedBy(await getRevocations());
    const hashes = new Map<string, string>();
    for (const item of pending.items) {
      const h = await sha256(item.source);
      if (item.signed && h !== item.sha256) throw new Error('La huella SHA-256 del código no coincide con la firmada: no se instala.');
      checkAllowed({ ...item, sha256: h }, recs[item.id], revoked);
      hashes.set(item.id, h);
    }
    const before = structuredClone(recs);
    const tombsBefore = await getTombs();
    const prevSources = new Map<string, string | undefined>();
    const done: Array<{ item: ReviewItem; fresh: boolean }> = [];
    try {
      for (const item of pending.items) {
        prevSources.set(item.id, await getSource(item.id));
        const fresh = !recs[item.id];
        // Se apunta antes de escribir nada: si algo falla a medias, el deshacer también limpia este módulo.
        done.push({ item, fresh });
        // Instalación nueva: capacidad nueva y sin datos (también limpia restos de una desinstalación a medias).
        if (fresh) { await ensureCap(item.id, { rotate: true }); await chrome.storage.local.remove([DATA(item.id), VAULT(item.id)]); }
        await upsertScript(item.id, item.source);
        await chrome.storage.local.set({ [`src:${item.id}`]: item.source });
        recs[item.id] = {
          id: item.id, name: item.name, version: item.version, origin: item.origin, kind: item.kind, url: item.url,
          hash: hashes.get(item.id)!, size: item.size, enabled: true, installedAt: Date.now(),
          ...(item.network.length ? { network: item.network } : {}),
          ...(item.signed ? { signed: { origin: item.signed.origin, keyId: item.signed.keyId, version: item.signed.version } } : {}),
        };
      }
      await chrome.storage.local.set({ [RECORDS]: recs });
      // Sustitución desde otra fuente: el autor nuevo no hereda la sesión. Misma URL: se conservan los hosts que siguen concedidos.
      for (const { item, fresh } of done) {
        if (fresh) continue;
        await pruneVault(item.id, item.replacesOrigin ? [] : item.network);
      }
      if (tombsBefore.length) await setTombs(tombsBefore.filter((t) => !recs[t]));
    } catch (e) {
      // Nada a medias: se deshace lo ya registrado.
      for (const { item, fresh } of done) {
        if (fresh) await chrome.storage.local.remove([CAP(item.id), DATA(item.id), VAULT(item.id)]).catch(() => {});
        const prev = prevSources.get(item.id);
        if (prev == null) { await chrome.storage.local.remove(`src:${item.id}`).catch(() => {}); await dropScript(item.id); }
        else { await chrome.storage.local.set({ [`src:${item.id}`]: prev }).catch(() => {}); await upsertScript(item.id, prev).catch(() => {}); }
      }
      await chrome.storage.local.set({ [RECORDS]: before }).catch(() => {});
      throw e;
    }
    const warnings: string[] = [];
    for (const { item, fresh } of done) {
      const err = await hotExecute(pending, item.id, item.source, fresh);
      if (err) warnings.push(`«${item.id}»: ${err}`);
    }
    await chrome.storage.session.remove(PENDING(token));
    await chrome.storage.session.remove(UPDATES_CACHE).catch(() => {});
    void notifyAll(pending.tabId);
    return { installed: done.map((d) => d.item.id), warnings };
  });
}

async function cancelInstall(token: string) {
  await chrome.storage.session.remove(PENDING(token));
}

chrome.windows?.onRemoved.addListener(async (windowId: number) => {
  const all = await chrome.storage.session.get(null);
  const gone = Object.entries<any>(all).filter(([k, v]) => k.startsWith('pending:') && v.windowId === windowId).map(([k]) => k);
  if (gone.length) await chrome.storage.session.remove(gone);
});

// ---------- operaciones del RPC ----------

async function uninstall(id: unknown, sender: SenderLike) {
  if (typeof id !== 'string' || !id) throw new Error('id inválido');
  await serial(async () => {
    const recs = await getRecords();
    const existed = !!recs[id];
    delete recs[id];
    await chrome.storage.local.set({ [RECORDS]: recs });
    await chrome.storage.local.remove([`src:${id}`, CAP(id), DATA(id), VAULT(id)]);
    // Con el interruptor apagado no se puede quitar el registro del navegador: queda una lápida que aplica syncRegistrations.
    if (existed) { const t = await getTombs(); if (!t.includes(id)) await setTombs([...t, id]); }
    if (await userScriptsOn()) {
      await dropScript(id);
      await setTombs((await getTombs()).filter((x) => x !== id));
    }
  });
  await chrome.storage.session.remove(UPDATES_CACHE).catch(() => {});
  void notifyAll(sender.tab?.id);
}

interface UpdateCache { at: number; items: Array<{ id: string; version?: string; hash: string }> }
let updatesInFlight: Promise<Array<{ id: string; version?: string }>> | undefined;

/** Como mucho una comprobación cada 10 minutos: en medio se devuelve el resultado guardado. */
async function checkUpdates() {
  void refreshRevocations().catch(() => {}); // sin esperar: la lista llega para la próxima ronda
  const recs = await getRecords();
  const cached = await sessionGet<UpdateCache>(UPDATES_CACHE);
  if (cached && Date.now() - cached.at < UPDATES_EVERY) {
    return cached.items.filter((i) => recs[i.id]?.hash === i.hash).map(({ id, version }) => ({ id, version }));
  }
  updatesInFlight ??= (async () => {
    const list = Object.values(recs).filter((r) => r.url && (r.kind === 'url' || r.kind === 'catalog'));
    const items: UpdateCache['items'] = [];
    const revoked = revokedBy(await getRevocations());
    await Promise.all(list.map(async (rec) => {
      try {
        // Firmados con verificación fallida: lanza y no se ofrece nada.
        const got = await fetchModule(rec.url!);
        if (got.sha256 === rec.hash || revoked.has(got.sha256)) return;
        if (got.signed && rec.signed && versionLt(got.signed.version, rec.signed.version)) return;
        items.push({ id: rec.id, version: got.signed?.version ?? peekModule(got.source).version, hash: rec.hash });
      } catch { /* sin conexión o sin firma válida: no se ofrece nada */ }
    }));
    await chrome.storage.session.set({ [UPDATES_CACHE]: { at: Date.now(), items } satisfies UpdateCache });
    return items.map(({ id, version }) => ({ id, version }));
  })().finally(() => { updatesInFlight = undefined; });
  return updatesInFlight;
}

/**
 * Actualizar = descargar otra vez desde la URL guardada y abrir install.html con el código nuevo: nada se registra
 * sin el clic del usuario. Termina siempre con `needs-review` (o con otro error si no procede).
 */
async function applyUpdate(id: unknown, sender: SenderLike) {
  if (typeof id !== 'string' || !id) throw new Error('id inválido');
  await openReview('applyUpdate', sender, () => false, async () => {
    const rec = (await getRecords())[id];
    if (!rec?.url || (rec.kind !== 'url' && rec.kind !== 'catalog')) throw new Error('este módulo no tiene una URL de la que actualizar');
    const got = await fetchModule(rec.url);
    const info = peekModule(got.source);
    if (info.id !== id) throw new Error(`la URL ahora define «${info.id ?? '?'}», no «${id}»`);
    const item = await reviewItem([], { origin: rec.url, kind: rec.kind, url: rec.url }, got, true, rec);
    if (got.sha256 === rec.hash) throw new Error('ya tienes la última versión de este módulo');
    return [item];
  });
  throw new Error('needs-review');
}

async function handleRpc(op: RpcOp, args: unknown[], sender: SenderLike): Promise<unknown> {
  switch (op) {
    case 'fetch': {
      const url = args[0];
      if (!isAllowedFetchUrl(url)) throw new Error('URL no permitida');
      const r = await fetch(url as string, { credentials: 'omit', signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return readCapped(r, MAX_FETCH, 'la respuesta es demasiado grande');
    }
    case 'status': return { userScripts: await userScriptsOn() };
    case 'list': void syncRegistrations(); return Object.values(await getRecords());
    case 'install': return requestInstall(args[0], sender);
    case 'uninstall': await uninstall(args[0], sender); return null;
    case 'checkUpdates': return checkUpdates();
    case 'applyUpdate': await applyUpdate(args[0], sender); return null;
    case 'openSettings':
      rateLimit(op, sender);
      await chrome.tabs.create({ url: `chrome://extensions/?id=${chrome.runtime.id}` });
      return null;
    case 'openWelcome':
      rateLimit(op, sender);
      await chrome.tabs.create({ url: WELCOME_URL() });
      return null;
  }
}

/** `habbui:store` (canal directo de la página): solo con la capacidad del módulo, y todo pasa por `serial()`. */
async function handleStore(msg: unknown, sender: ExternalSenderLike): Promise<unknown> {
  const m = parseStoreMessage(msg);
  const tab = sender.tab!.id;
  if (m.op === 'write') storeRateLimit(`${tab}:${m.id}:write`, STORE_WRITE_WINDOW, STORE_WRITE_MAX);
  else storeRateLimit(`${tab}:${m.id}:load`, STORE_LOAD_WINDOW, STORE_LOAD_MAX);
  return serial(async () => {
    const rec = (await getRecords())[m.id];
    const stored = (await chrome.storage.local.get(CAP(m.id)))[CAP(m.id)];
    if (!rec || !rec.enabled || rec.revoked || !capEquals(m.cap, stored)) throw new Error('forbidden');
    const key = DATA(m.id);
    const current: Record<string, string> = (await chrome.storage.local.get(key))[key] ?? {};
    if (m.op === 'load') {
      let store = current, accepted: string[] = [];
      if (m.legacy && Object.keys(m.legacy).length) {
        const r = mergeLegacy(current, m.legacy);
        accepted = r.accepted;
        store = r.next;
        if (Object.keys(r.next).length !== Object.keys(current).length) await chrome.storage.local.set({ [key]: r.next });
      }
      return { store, accepted };
    }
    const { next } = applyStoreWrite(current, m.entries!);
    if (Object.keys(next).length) await chrome.storage.local.set({ [key]: next }); else await chrome.storage.local.remove(key);
    return null;
  });
}

/** Caja fuerte: un secreto por (módulo, host), ligado a un host concedido. El valor solo lo lee `handleNet` al adjuntarlo. */
interface VaultEntry { host: string; scheme: 'bearer'; value: string; createdAt: number; expiresAt: number }
type Vault = Record<string, VaultEntry>;
const VAULT_MIN_MS = 60_000, VAULT_MAX_MS = 90 * 24 * 3600_000, VAULT_DEFAULT_MS = 30 * 24 * 3600_000;
const VAULT_VALUE = /^[!-~]{1,4096}$/;
const NO_SECRET = { present: false, expiresAt: null as number | null };

async function getVault(id: string): Promise<Vault> {
  const v = (await chrome.storage.local.get(VAULT(id)))[VAULT(id)];
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Vault) : {};
}
async function setVault(id: string, v: Vault) {
  if (Object.keys(v).length) await chrome.storage.local.set({ [VAULT(id)]: v }); else await chrome.storage.local.remove(VAULT(id));
}
/** Entrada vigente de `host`; si caducó la borra. Va por `serial()` solo cuando hay que escribir. */
async function liveSecret(id: string, host: string): Promise<VaultEntry | undefined> {
  const e = (await getVault(id))[host];
  if (!e) return undefined;
  if (e.host === host && e.expiresAt > Date.now()) return e;
  await serial(async () => {
    const v = await getVault(id), cur = v[host];
    if (cur && cur.expiresAt <= Date.now()) { delete v[host]; await setVault(id, v); }
  });
  return undefined;
}
/**
 * Guarda el secreto de (módulo, host) si el módulo sigue instalado y el host está concedido (para `authorize`).
 * `expiresInSec` ausente = 30 días; se limita a 60 s..90 días. Sustituye la entrada anterior de ese host de una vez.
 */
async function storeSecret(id: string, host: string, value: string, expiresInSec?: number): Promise<{ present: true; expiresAt: number }> {
  if (!VAULT_VALUE.test(value)) throw new Error('net-auth-failed');
  return serial(async () => {
    const rec = (await getRecords())[id];
    if (!rec || !(rec.network ?? []).includes(host)) throw new Error('net-host');
    const ms = typeof expiresInSec === 'number' && Number.isFinite(expiresInSec) ? Math.min(Math.max(expiresInSec * 1000, VAULT_MIN_MS), VAULT_MAX_MS) : VAULT_DEFAULT_MS;
    const now = Date.now(), v = await getVault(id);
    v[host] = { host, scheme: 'bearer', value, createdAt: now, expiresAt: now + ms };
    await setVault(id, v);
    return { present: true, expiresAt: now + ms };
  });
}
/** Borra del vault los hosts que ya no están en `keep` (o todo con `[]`). Dentro de `serial()`. */
async function pruneVault(id: string, keep: string[]) {
  const v = await getVault(id);
  let changed = false;
  for (const h of Object.keys(v)) if (!keep.includes(h)) { delete v[h]; changed = true; }
  if (changed) await setVault(id, v);
}

/** Un único inicio de sesión a la vez en todo el service worker. */
let authBusy = false;
const AUTHSTATE = (state: string) => `authstate:${state}`;

/**
 * Inicio de sesión de un módulo en su web: `launchWebAuthFlow` con `redirect_uri` en chromiumapp.org; el token vuelve en el
 * fragmento y va directo a la caja fuerte. La página solo recibe `{ present, expiresAt }`.
 * (La identidad, el host concedido y la URL ya se han comprobado antes de abrir nada.)
 */
async function authorize(id: string, arg: { host: string; url: string }, sender: ExternalSenderLike) {
  const rec = (await getRecords())[id];
  if (!rec || !(rec.network ?? []).includes(arg.host)) throw new Error('net-host');
  const redirect = chrome.identity.getRedirectURL('net/' + id);
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const state = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const url = buildAuthUrl(arg.url, arg.host, redirect, state, id);
  if (authBusy) throw new Error('net-auth-busy');
  rateLimit('authorize', sender);
  authBusy = true;
  try {
    // Si el worker se reinicia a medio flujo, esta entrada ya no la lee nadie: falla cerrado.
    await chrome.storage.session.set({ [AUTHSTATE(state)]: { state, id, host: arg.host, createdAt: Date.now() } });
    let returned: string | undefined;
    try {
      returned = await chrome.identity.launchWebAuthFlow({ url, interactive: true });
    } catch (e) {
      const m = (e as Error)?.message ?? '';
      if (/did not approve|cancel/i.test(m)) throw new Error('net-auth-cancelled');
      let rhost = '';
      try { rhost = new URL(redirect).hostname; } catch { /* sin host */ }
      throw authError('net-auth-failed', rhost.endsWith('.chromiumapp.org') ? `chrome: ${sanitizeChromeMessage(m)}` : 'nonstandard-redirect-domain');
    }
    const live = await sessionGet<{ createdAt: number }>(AUTHSTATE(state));
    if (!live || Date.now() - live.createdAt > AUTH_STATE_TTL) throw authError('net-auth-failed', 'state-expired');
    const { token, expiresIn } = parseAuthResult(returned, redirect, state);
    // storeSecret vuelve a mirar (bajo serial) que el módulo siga instalado y con el host; aquí además habilitado y no retirado.
    const now = (await getRecords())[id];
    if (!now || !now.enabled || now.revoked || !(now.network ?? []).includes(arg.host)) throw new Error('forbidden');
    return await storeSecret(id, arg.host, token, expiresIn);
  } finally {
    authBusy = false;
    await chrome.storage.session.remove(AUTHSTATE(state)).catch(() => {});
  }
}

/** Peticiones en curso por pestaña+módulo y por módulo (`habbui:net`). */
const netInflight = new Map<string, number>();
const netRate = new Map<string, { start: number; n: number }>();
function netRateLimit(key: string) {
  const t = Date.now(), e = netRate.get(key);
  if (!e || t - e.start >= NET_WINDOW) {
    if (netRate.size > 500) netRate.clear();
    netRate.set(key, { start: t, n: 1 });
    return;
  }
  if (++e.n > NET_MAX) throw new Error('rate-limited');
}

/**
 * `habbui:net` (canal directo de la página): el service worker hace la petición del módulo.
 * Solo con la capacidad del módulo, y solo a un host de la concesión revisada de ESE módulo.
 * Nunca se registran cuerpos ni `Authorization`. Sin `serial()`: no escribe y no debe bloquear al almacenamiento.
 */
async function handleNet(msg: unknown, sender: ExternalSenderLike): Promise<unknown> {
  const m = parseNetMessage(msg);
  const tabKey = `${sender.tab!.id}:${m.id}`;
  netRateLimit(tabKey);
  if ((netInflight.get(tabKey) ?? 0) >= NET_CONCURRENCY || (netInflight.get(m.id) ?? 0) >= NET_CONCURRENCY_MODULE) throw new Error('net-busy');
  const bump = (k: string, d: number) => { const n = (netInflight.get(k) ?? 0) + d; if (n > 0) netInflight.set(k, n); else netInflight.delete(k); };
  bump(tabKey, 1); bump(m.id, 1);
  try {
    const rec = (await getRecords())[m.id];
    const stored = (await chrome.storage.local.get(CAP(m.id)))[CAP(m.id)];
    if (!rec || !rec.enabled || rec.revoked || !capEquals(m.cap, stored)) throw new Error('forbidden');
    if (m.op === 'secret') {
      if (!(rec.network ?? []).includes(m.host)) return NO_SECRET;
      const e = await liveSecret(m.id, m.host);
      return e ? { present: true, expiresAt: e.expiresAt } : NO_SECRET;
    }
    if (m.op === 'forget') {
      await serial(async () => { const v = await getVault(m.id); if (m.host in v) { delete v[m.host]; await setVault(m.id, v); } });
      return null;
    }
    if (m.op === 'authorize') {
      try { return await authorize(m.id, m.arg, sender); } catch (e) {
        const detail = (e as { detail?: unknown })?.detail;
        if (typeof detail === 'string') {
          let host = '';
          try { host = new URL(chrome.identity.getRedirectURL('')).hostname; } catch { /* sin host */ }
          console.warn(`[habbui studio] inicio de sesión fallido: módulo=${m.id} host=${m.arg.host} detalle=${detail}` + (detail === 'nonstandard-redirect-domain' ? ` (este navegador cambia la dirección de vuelta a ${host}; la web del módulo debe aceptarla)` : ''));
        }
        throw e;
      }
    }
    if (m.op !== 'fetch') throw new Error('net-unavailable');
    const req = m.req;
    const host = new URL(req.url).hostname;
    if (!(rec.network ?? []).includes(host)) throw new Error('net-host');
    let sendHeaders = req.headers;
    if (req.auth) {
      if (sendHeaders.some(([n]) => n === 'authorization')) throw new Error('net-header');
      const e = await liveSecret(m.id, host);
      if (!e) throw new Error('net-no-secret');
      // Solo dentro del SW: el valor no sale en ninguna respuesta ni error.
      sendHeaders = [...sendHeaders, ['authorization', 'Bearer ' + e.value]];
    }
    let r: Response, bytes: Uint8Array;
    try {
      r = await fetch(req.url, {
        method: req.method, headers: sendHeaders, body: req.body ?? undefined,
        credentials: 'omit', redirect: 'manual', cache: 'no-store', referrerPolicy: 'no-referrer', mode: 'cors',
        signal: AbortSignal.timeout(req.timeoutMs),
      });
      if (r.type === 'opaqueredirect' || r.status === 0) throw new Error('net-redirect');
      bytes = req.method === 'HEAD' ? new Uint8Array(0) : await readBytesCapped(r, NET_MAX_RESPONSE, 'net-too-large');
    } catch (e) {
      const text = (e as Error)?.message;
      if (text === 'net-redirect' || text === 'net-too-large') throw e;
      throw new Error((e as Error)?.name === 'TimeoutError' ? 'net-timeout' : 'net-failed');
    }
    const headers: Array<[string, string]> = [];
    r.headers?.forEach?.((v: string, k: string) => { if (isExposedResponseHeader(k)) headers.push([k.toLowerCase(), v]); });
    return { status: r.status, statusText: r.statusText ?? '', url: req.url, headers, body: new TextDecoder().decode(bytes) };
  } finally {
    bump(tabKey, -1); bump(m.id, -1);
  }
}

chrome.runtime.onMessageExternal?.addListener((msg: unknown, sender: ExternalSenderLike, reply: (r: unknown) => void) => {
  if (!isHabboPageSender(sender)) { reply({ ok: false, error: 'remitente no permitido' }); return false; }
  ((msg as any)?.type === 'habbui:net' ? handleNet : handleStore)(msg, sender).then(
    (result) => reply({ ok: true, result }),
    (e) => {
      const d = (e as { detail?: unknown })?.detail;
      reply({ ok: false, error: errText(e), ...(typeof d === 'string' && d.length <= 200 ? { detail: d } : {}) });
    },
  );
  return true;
});

chrome.runtime.onMessage.addListener((msg: any, sender: SenderLike, reply: (r: unknown) => void) => {
  if (msg?.type === 'habbui:rpc') {
    if (!isHabboSender(sender, chrome.runtime.id)) { reply({ ok: false, error: 'remitente no permitido' }); return false; }
    // Una operación que este service worker no conoce: la página y la extensión no son de la misma versión.
    if (!isRpcOp(msg.op)) { reply({ ok: false, error: 'unknown-op' }); return false; }
    handleRpc(msg.op, Array.isArray(msg.args) ? msg.args : [], sender).then(
      (result) => reply({ ok: true, result }),
      (e) => reply({ ok: false, error: errText(e) }),
    );
    return true; // respuesta asíncrona
  }
  if (typeof msg?.type === 'string' && msg.type.startsWith('habbui:install:')) {
    if (!isInstallPageSender(sender, chrome.runtime.id, INSTALL_URL())) { reply({ ok: false, error: 'remitente no permitido' }); return false; }
    const token = String(msg.token ?? '');
    const run = msg.type === 'habbui:install:get' ? sessionGet<Pending>(PENDING(token)).then((p) => { if (!p) throw new Error('Esta revisión ya no está disponible.'); return p; })
      : msg.type === 'habbui:install:confirm' ? confirmInstall(token, msg.consent === true, msg.netConsent === true)
        : msg.type === 'habbui:install:cancel' ? cancelInstall(token) : Promise.reject(new Error('operación desconocida'));
    run.then((result) => reply({ ok: true, result }), (e) => reply({ ok: false, error: errText(e) }));
    return true;
  }
  if (msg?.type === 'habbui:welcome:status') {
    // La página de bienvenida pregunta qué ve el service worker: es la única que cuenta para instalar módulos.
    if (!isInstallPageSender(sender, chrome.runtime.id, WELCOME_URL())) { reply({ ok: false, error: 'remitente no permitido' }); return false; }
    userScriptsOn().then((on) => reply({ ok: true, result: { userScripts: on } }), (e) => reply({ ok: false, error: errText(e) }));
    return true;
  }
  return false;
});

// ---------- ciclo de vida ----------

// Chrome busca versiones nuevas cada pocas horas. Pedirlo al arrancar (como mucho una vez por hora) acorta ese plazo; la
// versión nueva se instala sola en cuanto el worker queda inactivo.
const UPDATE_CHECKED_AT = 'updateCheckedAt';
const UPDATE_CHECK_EVERY = 60 * 60_000;
async function checkForUpdate(): Promise<void> {
  const at = (await chrome.storage.local.get(UPDATE_CHECKED_AT))[UPDATE_CHECKED_AT];
  if (typeof at === 'number' && Date.now() - at < UPDATE_CHECK_EVERY) return;
  if (typeof chrome.runtime.requestUpdateCheck !== 'function') return;
  await chrome.storage.local.set({ [UPDATE_CHECKED_AT]: Date.now() });
  const r = await chrome.runtime.requestUpdateCheck();
  if (r?.status === 'update_available') console.info('[habbui sw] versión nueva disponible:', r.version);
}

const openWelcome = (hash = '') => chrome.tabs.create({ url: WELCOME_URL() + hash });

// Siempre repone los user scripts que falten. Abre la guía en la primera instalación, tras «Recargar Studio» (la
// bienvenida deja `reopenWelcome`) y al actualizar desde una versión < 0.2.0 con el interruptor apagado.
chrome.runtime.onInstalled?.addListener(async (details: { reason?: string; previousVersion?: string }) => {
  void syncRegistrations().catch(() => {});
  void refreshRevocations(true).catch(() => {});
  try {
    const flag = (await chrome.storage.local.get(REOPEN_WELCOME))[REOPEN_WELCOME];
    if (flag) { await chrome.storage.local.remove(REOPEN_WELCOME); await openWelcome('#reloaded'); return; }
    if (details?.reason === 'install') await openWelcome();
    else if (details?.reason === 'update' && typeof details.previousVersion === 'string' && versionLt(details.previousVersion, '0.2.0') && !(await userScriptsOn())) await openWelcome('#moved');
  } catch (e) { console.warn('[habbui sw] bienvenida', e); }
});
chrome.runtime.onStartup?.addListener(() => { void syncRegistrations().catch(() => {}); void refreshRevocations(true).catch(() => {}); void checkForUpdate().catch(() => {}); });
// Al arrancar el worker (también tras dormir): aplica bajas pendientes y repone registros; la lista de retirados, con tope de frecuencia.
void syncRegistrations().catch(() => {});
void refreshRevocations().catch(() => {});
void checkForUpdate().catch(() => {});
