/**
 * Datos para mostrar antes de ejecutar nada: se leen con regex, sin evaluar el código.
 * Sin dependencias: lo usan también el service worker y la página de instalación de Studio.
 */
export function peekModule(source: string): { id?: string; name?: string; version?: string } {
  const pick = (k: string) => source.match(new RegExp('(?<![\\w$.])' + k + '\\s*:\\s*([\'"`])((?:(?!\\1).)+)\\1'))?.[2];
  return { id: pick('id'), name: pick('name'), version: pick('version') };
}

/** Invisibles y marcas de dirección que pueden hacer que el código parezca otro (siempre como escapes). */
export const INVISIBLE_RE = /[\u00AD\u061C\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]|\uDB40[\uDC00-\uDC7F]/g;
export interface InvisibleMark { cp: number; label: string }
export interface InvisibleScan { parts: Array<string | InvisibleMark>; count: number; leadingBom: boolean }

const INVISIBLE_NAMES: Record<number, string> = {
  0x200B: 'ZWSP', 0x200C: 'ZWNJ', 0x200D: 'ZWJ', 0x200E: 'LRM', 0x200F: 'RLM',
  0x202A: 'LRE', 0x202B: 'RLE', 0x202C: 'PDF', 0x202D: 'LRO', 0x202E: 'RLO',
  0x2060: 'WJ', 0x2066: 'LRI', 0x2067: 'RLI', 0x2068: 'FSI', 0x2069: 'PDI', 0xFEFF: 'BOM',
};

/** Trocea `source` en texto y marcas de invisibles (`U+202E RLO`). Un BOM en la posición 0 no cuenta. */
export function scanInvisibles(source: string): InvisibleScan {
  const parts: Array<string | InvisibleMark> = [];
  let count = 0, last = 0;
  const leadingBom = source.charCodeAt(0) === 0xFEFF;
  for (const m of source.matchAll(INVISIBLE_RE)) {
    const at = m.index!;
    const cp = m[0].length === 2 ? m[0].codePointAt(0)! : m[0].charCodeAt(0);
    if (at > last) parts.push(source.slice(last, at));
    const hex = 'U+' + cp.toString(16).toUpperCase().padStart(4, '0');
    const name = INVISIBLE_NAMES[cp];
    parts.push({ cp, label: name ? `${hex} ${name}` : hex });
    last = at + m[0].length;
    if (!(leadingBom && at === 0)) count++;
  }
  if (last < source.length) parts.push(source.slice(last));
  return { parts, count, leadingBom };
}

/**
 * Nombre exacto del interruptor de Chrome (detalles de la extensión, Chrome 138+) en cada idioma. Textos de
 * `IDS_EXTENSIONS_ITEM_ALLOW_USER_SCRIPTS` en las traducciones de Chromium (generated_resources_<idioma>.xtb):
 * es y es-419, pt-BR y pt-PT confirmados. Otros idiomas de Chrome: se usa el nombre en inglés.
 */
export const USER_SCRIPTS_LABELS = {
  en: 'Allow User Scripts',
  es: 'Permitir secuencias de comandos del usuario',
  pt: 'Permitir scripts de usuário',
  ptPT: 'Permitir scripts do utilizador',
} as const;

/** Nombre del interruptor para el idioma de Chrome (`navigator.language` o `chrome.i18n.getUILanguage()`). */
export function userScriptsLabel(lang?: string): string {
  const l = (lang ?? '').toLowerCase().replace('_', '-');
  if (l.startsWith('es')) return USER_SCRIPTS_LABELS.es;
  if (l.startsWith('pt-pt')) return USER_SCRIPTS_LABELS.ptPT;
  if (l.startsWith('pt')) return USER_SCRIPTS_LABELS.pt;
  return USER_SCRIPTS_LABELS.en;
}

export interface ToggleWatcherOptions {
  /** ¿Está el interruptor activado? Si lanza, se cuenta como «sin respuesta» y se reintenta. */
  check(): Promise<boolean>;
  /** Primera respuesta y cada cambio posterior. */
  onChange(on: boolean): void;
  /** Tras cada comprobación (incluso sin cambios). */
  onTick?(on: boolean | undefined): void;
  /** Mientras devuelva false (pestaña oculta) no se pregunta; `poke()` reanuda. */
  visible?: () => boolean;
  /** Intervalo base (1,5 s). Cada comprobación sin cambios lo multiplica por 1,5 hasta `maxIntervalMs`. */
  intervalMs?: number;
  maxIntervalMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
}

export interface ToggleWatcher {
  start(): void;
  stop(): void;
  /** Vuelve a preguntar ya y reinicia el intervalo (al recuperar el foco o la visibilidad). */
  poke(): void;
}

/**
 * Pregunta por el interruptor mientras la pestaña es visible, con un intervalo que crece poco a poco, y se detiene al
 * detectarlo activado. Lo comparten el menú del juego y la página de bienvenida de Studio.
 */
export function createToggleWatcher(o: ToggleWatcherOptions): ToggleWatcher {
  const base = o.intervalMs ?? 1500, max = o.maxIntervalMs ?? 8000;
  const set = o.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clear = o.clearTimer ?? ((id) => clearTimeout(id as any));
  let timer: unknown, delay = base, started = false, running = false, busy = false, last: boolean | undefined, gen = 0;

  const schedule = () => { if (!running) return; const wait = delay; delay = Math.min(max, Math.round(delay * 1.5)); timer = set(() => void tick(), wait); };
  const tick = async (): Promise<void> => {
    timer = undefined;
    if (!running || busy) return;
    if (o.visible && !o.visible()) return; // pausado hasta el próximo poke()
    busy = true;
    const g = gen;
    let on: boolean | undefined;
    try { on = await o.check(); } catch { on = undefined; } finally { busy = false; }
    if (!running) return;
    if (g !== gen) { void tick(); return; } // se pidió una comprobación nueva mientras esta estaba en curso
    if (on !== undefined && on !== last) { last = on; delay = base; o.onChange(on); }
    o.onTick?.(on);
    if (on === true) { running = false; return; }
    schedule();
  };
  const kick = () => { gen++; if (timer !== undefined) clear(timer); timer = undefined; delay = base; running = true; void tick(); };
  return {
    start() { started = true; last = undefined; kick(); },
    stop() { started = false; running = false; gen++; if (timer !== undefined) clear(timer); timer = undefined; },
    poke() { if (started) kick(); },
  };
}
