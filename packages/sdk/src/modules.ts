/**
 * `habbui/modules`: el sistema de módulos completo, con instalación desde texto (archivo, URL, pegado, catálogo).
 *
 * Son `habbui/modules/core` (el gestor, sin evaluar nada) más `habbui/modules/eval` (el `new Function`), activado.
 * Quien no pueda evaluar texto (Studio de la tienda de Chrome) importa `habbui/modules/core` y pasa un `host`.
 */
import { modules } from './modules-core';
import { enableEval } from './modules-eval';

export * from './modules-core';
export { evaluate, enableEval } from './modules-eval';

enableEval(modules);
