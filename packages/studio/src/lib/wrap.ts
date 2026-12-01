/**
 * Código del user script de un módulo. El módulo no se evalúa como texto: el navegador lo ejecuta como parte de este
 * script y solo deja en la cola del SDK una fábrica `{ id, storage, factory }`. El SDK la ejecuta con su shim (`Habbui`,
 * `module`, `exports`), igual que hacía `evaluate()`.
 *
 * `storage` es la capacidad de almacenamiento del módulo: un objeto con un único `claim()` que el SDK reclama al
 * recibir el elemento. El secreto (`cap`) solo vive en el cierre de esa función de arranque: no está en la fábrica que
 * ve el módulo ni en ninguna función cuya referencia escape (`toString`), y nunca viaja por `window.postMessage`.
 *
 * `fresh` marca la primera instalación (el módulo arranca activado si el usuario no había elegido antes). Solo lo usa
 * la inyección en caliente: el script registrado en el navegador no lo lleva.
 */
export function wrap(id: string, source: string, opts: { fresh?: boolean; cap: string; extId: string }): string {
  const ID = JSON.stringify(id), CAP = JSON.stringify(opts.cap), EXTID = JSON.stringify(opts.extId);
  const head = `(function(storage){(globalThis.__habbuiQueue ||= []).push({id:${ID}, ${opts.fresh ? 'fresh: true, ' : ''}storage, factory: function(Habbui, module, exports){"use strict";\n`;
  const tail = `(function(){var S=${CAP},X=${EXTID},I=${ID},C=globalThis.chrome,R=C&&C.runtime,send=R&&R.sendMessage&&R.sendMessage.bind(R),used=false;`
    + `function call(op,a){return new Promise(function(ok,ko){if(!send)return ko(new Error('no-ext'));try{send(X,{type:'habbui:store',op:op,id:I,cap:S,args:a},function(r){var e=R.lastError;if(e||!r)return ko(new Error(e?'stale':'sin respuesta'));r.ok?ok(r.result):ko(new Error(r.error));});}catch(e){ko(e);}});}`
    + `return Object.freeze({claim:function(){if(used)throw new Error('storage-claimed');used=true;return Object.freeze({load:function(l){return call('load',[{legacy:l||{}}]);},write:function(e){return call('write',[e]);}});}});})()`;
  // El salto de línea antes de cerrar evita que un `//` final del módulo se coma las llaves.
  // sourceURL: los errores y la consola del navegador nombran el módulo en vez de un script anónimo.
  return `${head}${source}\n}});})(${tail});\n//# sourceURL=habbui-module-${encodeURIComponent(id)}.js`;
}
