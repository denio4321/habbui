// Guarda anti código remoto de la versión de la tienda: qué no puede aparecer en ningún dist/*.js.
const FORBIDDEN = [
  [/new Function/, 'new Function'],
  [/(^|[^\w$.])eval\(/, 'eval('],
  [/(?<!new\s)(?<![\w$.])Function\s*\(/, 'Function('],
  [/\(\s*0\s*,\s*eval\s*\)/, '(0,eval)'],
  [/\bset(?:Timeout|Interval)\(\s*["'`]/, 'setTimeout/setInterval con texto'],
  [/(^|[^\w$.])importScripts\s*\(/, 'importScripts('],
  [/(^|[^\w$.])import\s*\(/, 'import('],
  [/habbui:hot/, 'habbui:hot'],
];

/** Etiquetas de lo prohibido que contiene `text` (vacío si está limpio). */
export const findForbidden = (text) => FORBIDDEN.filter(([re]) => re.test(text)).map(([, label]) => label);
