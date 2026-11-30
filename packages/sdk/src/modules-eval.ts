/**
 * `habbui/modules/eval`: el único sitio del SDK que evalúa texto (`new Function`).
 *
 * Lo usa todo lo que corre fuera de la versión de la tienda de Studio (userscripts, la consola, extensiones propias,
 * el playground). Habbui Studio de la tienda no lo importa: sus módulos de terceros los ejecuta el navegador como
 * user scripts y llegan por la cola `__habbuiQueue`. `habbui/modules` ya lo activa; con `habbui/modules/core` hay
 * que llamar a `enableEval()` a mano.
 */
import { modules, runModuleFactory, type Evaluator, type ModuleDefinition, type ModuleManager } from './modules-core';

/** Ejecuta el código de un módulo y devuelve su definición, sin registrarla. */
export const evaluate: Evaluator = (source: string): ModuleDefinition => {
  // eslint-disable-next-line no-new-func
  const factory = new Function('Habbui', 'module', 'exports', `"use strict";\n${source}\n//# sourceURL=habbui-module.js`) as Parameters<typeof runModuleFactory>[0];
  return runModuleFactory(factory);
};

/** Hace que `manager` pueda instalar módulos desde texto (archivo, URL, pegado). Por defecto, el gestor compartido. */
export function enableEval(manager: ModuleManager = modules): void {
  manager.useEvaluator(evaluate);
}
