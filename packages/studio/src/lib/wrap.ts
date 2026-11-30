/**
 * Código del user script de un módulo. El módulo no se evalúa como texto: el navegador lo ejecuta como parte de este
 * script y solo deja en la cola del SDK una fábrica `{ id, factory }`. El SDK la ejecuta con su shim (`Habbui`,
 * `module`, `exports`), igual que hacía `evaluate()`.
 *
 * `fresh` marca la primera instalación (el módulo arranca activado si el usuario no había elegido antes). Solo lo usa
 * la inyección en caliente: el script registrado en el navegador no lo lleva.
 */
export function wrap(id: string, source: string, opts: { fresh?: boolean } = {}): string {
  const head = `(globalThis.__habbuiQueue ||= []).push({id: ${JSON.stringify(id)}, ${opts.fresh ? 'fresh: true, ' : ''}factory: function(Habbui, module, exports){"use strict";\n`;
  // El salto de línea antes de cerrar evita que un `//` final del módulo se coma las llaves.
  // sourceURL: los errores y la consola del navegador nombran el módulo en vez de un script anónimo.
  return `${head}${source}\n}});\n//# sourceURL=habbui-module-${encodeURIComponent(id)}.js`;
}
