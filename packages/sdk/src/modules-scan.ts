/**
 * Lector léxico mínimo de JavaScript, sin dependencias: separa código, comentarios, cadenas, plantillas y regex para que
 * las comprobaciones de `habbui check` y el ensamblado de `habbui build` no tropiecen con texto que parece código.
 * Es una aproximación (no un parser): el Market es la autoridad y lee el AST.
 */
export interface StringLiteral { start: number; end: number; line: number; raw: string }
export interface Scan {
  /** `mask[i] === 1` si el carácter i es código (no comentario, cadena ni regex). */
  mask: Uint8Array;
  strings: StringLiteral[];
  /** Mismo texto con comentarios, cadenas y regex en blanco (se conservan saltos de línea y comillas). */
  code: string;
  /** Posiciones de `import`/`export` como palabra clave a profundidad 0. */
  topLevelModuleKeywords: Array<{ at: number; word: 'import' | 'export'; line: number }>;
  identifiers: string[];
}

const REGEX_PREV = new Set(['', '(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '+', '-', '*', '%', '<', '>', '~', '^']);
const REGEX_WORDS = new Set(['return', 'typeof', 'case', 'in', 'of', 'delete', 'void', 'throw', 'new', 'else', 'do', 'instanceof']);
const isIdStart = (c: string) => /[A-Za-z_$\u0080-￿]/.test(c);
const isIdPart = (c: string) => /[\w$\u0080-￿]/.test(c);

export function scanSource(src: string): Scan {
  const n = src.length;
  const mask = new Uint8Array(n);
  const strings: StringLiteral[] = [];
  const identifiers: string[] = [];
  const kw: Scan['topLevelModuleKeywords'] = [];
  const lineAt: number[] = new Array(n + 1);
  { let l = 1; for (let i = 0; i <= n; i++) { lineAt[i] = l; if (src[i] === '\n') l++; } }
  const tpl: number[] = []; // llaves abiertas dentro de cada `${`
  let depth = 0, prev = '', prevWord = '', i = 0;

  const readTemplate = (from: number): void => {
    // `from` apunta tras la comilla invertida o tras la `}` que cierra un `${`
    let j = from;
    while (j < n) {
      const c = src[j];
      if (c === '\\') { j += 2; continue; }
      if (c === '`') { j++; strings.push({ start: from - 1, end: j, line: lineAt[from - 1], raw: src.slice(from - 1, j) }); mask[j - 1] = 1; i = j; prev = '`'; prevWord = ''; return; }
      if (c === '$' && src[j + 1] === '{') { strings.push({ start: from - 1, end: j, line: lineAt[from - 1], raw: src.slice(from - 1, j) }); tpl.push(0); i = j + 2; prev = '{'; prevWord = ''; return; }
      j++;
    }
    i = n;
  };

  while (i < n) {
    const c = src[i];
    if (c === '\n' || c === ' ' || c === '\t' || c === '\r') { mask[i] = 1; i++; continue; }
    if (c === '/' && src[i + 1] === '/') { while (i < n && src[i] !== '\n') i++; continue; }
    if (c === '/' && src[i + 1] === '*') { const e = src.indexOf('*/', i + 2); i = e < 0 ? n : e + 2; continue; }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n && src[j] !== c && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1;
      j = Math.min(n, j + 1);
      strings.push({ start: i, end: j, line: lineAt[i], raw: src.slice(i, j) });
      mask[i] = 1; if (j - 1 > i) mask[j - 1] = 1; // las comillas se conservan como código
      i = j; prev = c; prevWord = ''; continue;
    }
    if (c === '`') { mask[i] = 1; readTemplate(i + 1); continue; }
    if (c === '/' && (REGEX_PREV.has(prev) || REGEX_WORDS.has(prevWord))) {
      let j = i + 1, cls = false;
      while (j < n && src[j] !== '\n') {
        const d = src[j];
        if (d === '\\') { j += 2; continue; }
        if (d === '[') cls = true; else if (d === ']') cls = false; else if (d === '/' && !cls) break;
        j++;
      }
      if (src[j] === '/') { j++; while (j < n && isIdPart(src[j])) j++; i = j; prev = ')'; prevWord = ''; continue; }
    }
    mask[i] = 1;
    if (isIdStart(c)) {
      let j = i + 1;
      while (j < n && isIdPart(src[j])) j++;
      const w = src.slice(i, j);
      identifiers.push(w);
      if (depth === 0 && (w === 'import' || w === 'export') && prev !== '.') {
        let k = j; while (k < n && /\s/.test(src[k])) k++;
        if (w === 'export' || (src[k] !== '(' && src[k] !== '.')) kw.push({ at: i, word: w, line: lineAt[i] });
      }
      for (let k = i; k < j; k++) mask[k] = 1;
      i = j; prev = 'a'; prevWord = w; continue;
    }
    if (c === '{') { if (tpl.length) tpl[tpl.length - 1]++; depth++; }
    else if (c === '}') {
      if (tpl.length && tpl[tpl.length - 1] === 0) { tpl.pop(); mask[i] = 1; readTemplate(i + 1); continue; }
      if (tpl.length) tpl[tpl.length - 1]--;
      depth = Math.max(0, depth - 1);
    } else if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth = Math.max(0, depth - 1);
    prev = /\d/.test(c) ? 'a' : c; prevWord = '';
    i++;
  }
  let code = '';
  for (let k = 0; k < n; k++) code += mask[k] ? src[k] : src[k] === '\n' ? '\n' : ' ';
  return { mask, strings, code, topLevelModuleKeywords: kw, identifiers };
}

/**
 * Localiza `X.modules.register(arg)` y la definición: `arg` literal de objeto o identificador inicializado con uno.
 * Devuelve la posición de su `{` o el motivo del fallo.
 */
export function findDefinition(scan: Scan): { pos: number } | { error: 'no-register' | 'unresolved' } {
  const m = /\.\s*modules\s*\.\s*register\s*\(\s*/.exec(scan.code);
  if (!m) return { error: 'no-register' };
  const at = m.index + m[0].length;
  if (scan.code[at] === '{') return { pos: at };
  const id = /^([A-Za-z_$][\w$]*)\s*[,)]/.exec(scan.code.slice(at));
  if (!id) return { error: 'unresolved' };
  const init = new RegExp('(?:^|[^\\w$.])(?:var|let|const)\\s+' + id[1].replace(/\$/g, '\\$') + '\\s*(?::[^=]+)?=\\s*\\{').exec(scan.code);
  return init ? { pos: init.index + init[0].length - 1 } : { error: 'unresolved' };
}
