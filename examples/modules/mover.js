// Mover objetos: mueve muebles y avatares de sitio, solo en tu pantalla.
// Todo es local: no envía ningún paquete ni cambia nada para los demás ni en el servidor.
//
// Se instala desde el menú de Habbui Studio (Alt+H → Instalar módulo → este archivo, o la URL
// https://habbui.deniolabs.dev/modules/mover.js).
//
// Uso: Alt + arrastrar sobre un mueble o un avatar lo mueve (a pasos de media baldosa; con Mayús, a píxel).
// Usa room.transformObject del SDK: el desplazamiento se suma cada fotograma a donde el cliente pinta el objeto,
// así que un avatar que camina sigue andando y su desplazamiento es relativo a su posición actual.
//
// "Guardar por sala" guarda los desplazamientos en el almacenamiento del módulo con una firma barata de la sala:
// la cantidad de muebles más un hash de sus ids ordenados. Si cambian los muebles de la sala (colocar o recoger),
// la firma cambia y esos desplazamientos ya no se reconocen. Es una firma aproximada a propósito: no hay paquetes.

const Pure = (function () {
  'use strict';

  const HALF_X = 16, HALF_Y = 8;      // media baldosa isométrica en px con zoom 1

  /** Ajusta un desplazamiento (px con zoom 1) a la rejilla de medias baldosas isométricas. */
  function snapOffset(dx, dy) {
    const u = (dx / HALF_X + dy / HALF_Y) / 2;      // pasos a lo largo del eje x de la sala
    const v = (dy / HALF_Y - dx / HALF_X) / 2;      // pasos a lo largo del eje y de la sala
    const ru = Math.round(u), rv = Math.round(v);
    return { dx: HALF_X * (ru - rv), dy: HALF_Y * (ru + rv) };
  }

  /**
   * Objeto bajo el punto (x, y) global. `sprites` va en orden de escena (el último se pinta encima), cada uno
   * { identifier, tag, bounds: {x,y,width,height}, visible }. Devuelve el identifier del más cercano al frente,
   * ignorando suelo y paredes (tag que empieza por "plane") y piezas invisibles. null si no hay.
   */
  function pickTop(sprites, x, y) {
    for (let i = sprites.length - 1; i >= 0; i--) {
      const s = sprites[i];
      if (!s || s.visible === false || !s.identifier || String(s.tag || '').startsWith('plane')) continue;
      const b = s.bounds;
      if (b && b.width > 0 && b.height > 0 && x >= b.x && x <= b.x + b.width && y >= b.y && y <= b.y + b.height) return s.identifier;
    }
    return null;
  }

  /** Firma barata de una sala: número de muebles + hash djb2 de sus ids ordenados. */
  function roomSignature(ids) {
    const sorted = ids.map(String).sort((a, b) => (a.length - b.length) || (a < b ? -1 : a > b ? 1 : 0));
    let hsh = 5381;
    for (const c of sorted.join(',')) hsh = ((hsh * 33) ^ c.charCodeAt(0)) >>> 0;
    return `${sorted.length}:${hsh.toString(36)}`;
  }

  /**
   * Formato guardado: { v: 1, rooms: { [firma]: { [idObjeto]: [dx, dy] } } }
   * Se lee con tolerancia: lo que no cumple el formato se descarta.
   */
  function parseStore(raw) {
    const out = { v: 1, rooms: {} };
    if (!raw || typeof raw !== 'object' || raw.v !== 1 || !raw.rooms || typeof raw.rooms !== 'object') return out;
    for (const [sig, objs] of Object.entries(raw.rooms)) {
      if (!objs || typeof objs !== 'object') continue;
      const clean = {};
      for (const [id, v] of Object.entries(objs)) if (Array.isArray(v) && Number.isFinite(v[0]) && Number.isFinite(v[1]) && (v[0] || v[1])) clean[id] = [v[0], v[1]];
      if (Object.keys(clean).length) out.rooms[sig] = clean;
    }
    return out;
  }

  /** Devuelve un almacén nuevo con los desplazamientos `offsets` ({id: {dx,dy}}) de la sala `sig` (vacío los borra). */
  function storeRoom(store, sig, offsets) {
    const next = parseStore(store);
    const clean = {};
    for (const [id, o] of Object.entries(offsets)) if (o && (o.dx || o.dy)) clean[id] = [Math.round(o.dx * 100) / 100, Math.round(o.dy * 100) / 100];
    if (Object.keys(clean).length) next.rooms[sig] = clean; else delete next.rooms[sig];
    return next;
  }

  /** Desplazamientos guardados de la sala `sig` como {id: {dx,dy}}. */
  function loadRoom(store, sig) {
    const out = {};
    for (const [id, v] of Object.entries(parseStore(store).rooms[sig] || {})) out[id] = { dx: v[0], dy: v[1] };
    return out;
  }

  /** Cuántos de `a` están en `b`, sobre el tamaño de `a` (0..1). */
  function overlap(a, b) {
    if (!a.length) return 0;
    const set = new Set(b);
    let n = 0;
    for (const x of a) if (set.has(x)) n++;
    return n / a.length;
  }

  return { snapOffset, pickTop, roomSignature, parseStore, storeRoom, loadRoom, overlap, HALF_X, HALF_Y };
})();

const MOVER_DEF = {
  id: 'mover',
  name: 'Mover objetos',
  description: 'Alt + arrastrar mueve un mueble o un avatar de sitio, solo en tu pantalla. Todo es local: no se envía ningún paquete y los demás no ven nada.',
  version: '1.0.0',
  author: 'Habbui',

  setup(ctx) {
    const P = Pure;
    const { h } = ctx.ui;
    const room = ctx.room.raw;
    const target = room.target;
    const canvas = target.canvas;
    const win = canvas.ownerDocument.defaultView ?? window;
    const frame = ctx.ui.raw.dom.frame;

    /** id -> { handle, dx, dy, kind } */
    const moved = new Map();
    let saveOn = !!ctx.storage.get('guardar', false);
    let sig = null;            // firma de la sala actual
    let sigIds = [];           // ids de muebles con los que se calculó

    // ---------------------------------------------------------------- estado
    function kindOf(id) { return room.object(id)?.kind ?? moved.get(id)?.kind ?? 'object'; }

    function setOffset(id, dx, dy) {
      id = String(id);
      let m = moved.get(id);
      if (!dx && !dy) { if (m) { m.handle.clear(); moved.delete(id); } persist(); render(); return; }
      if (!m) { m = { handle: ctx.room.transformObject(id, { dx, dy }), dx, dy, kind: kindOf(id) }; moved.set(id, m); }
      else { m.dx = dx; m.dy = dy; m.handle.set({ dx, dy }); }
      persist(); render();
    }

    function resetAll() {
      for (const m of moved.values()) m.handle.clear();
      moved.clear();
      persist(); render();
    }

    function persist() {
      if (!saveOn || !sig) return;
      const offs = {};
      for (const [id, m] of moved) offs[id] = { dx: m.dx, dy: m.dy };
      ctx.storage.set('salas', P.storeRoom(ctx.storage.get('salas', null), sig, offs));
    }

    function restoreForRoom() {
      if (!saveOn || !sig) return;
      for (const [id, o] of Object.entries(P.loadRoom(ctx.storage.get('salas', null), sig))) {
        if (!moved.has(id)) setOffsetQuiet(id, o.dx, o.dy);
      }
      render();
    }
    function setOffsetQuiet(id, dx, dy) { moved.set(id, { handle: ctx.room.transformObject(id, { dx, dy }), dx, dy, kind: kindOf(id) }); }

    // Detecta la sala: cada ~30 fotogramas mira los ids de muebles. Si casi ninguno coincide con los anteriores, es otra sala.
    let tick = 0;
    ctx.room.onFrame((objects) => {
      if (++tick % 30 !== 1) return;
      const ids = objects.filter((o) => o.kind === 'object').map((o) => o.id);
      if (!ids.length) return;
      if (sig && P.overlap(sigIds, ids) >= 0.5) return;       // la misma sala (con algún mueble puesto o recogido)
      const had = sig !== null;
      if (had) { for (const m of moved.values()) m.handle.clear(); moved.clear(); }   // sala nueva: lo de la anterior no vale
      sigIds = ids; sig = P.roomSignature(ids);
      if (!had) persist();                                      // desplazamientos hechos antes de saber la sala
      restoreForRoom();
      render();
    });

    // ---------------------------------------------------------------- arrastre
    function zoomNow() {
      const layer = room._pixiLayer();
      if (!layer) return 1;
      const a = layer.toGlobal({ x: 0, y: 0 }), z = layer.toGlobal({ x: 1, y: 0 });
      return Math.hypot(z.x - a.x, z.y - a.y) || 1;
    }
    function toGlobal(e) {
      const r = canvas.getBoundingClientRect();
      const sc = target.cssScale(r);
      return { x: (e.clientX - r.left) / sc.x, y: (e.clientY - r.top) / sc.y };
    }
    const stop = (e) => { e.preventDefault(); e.stopImmediatePropagation(); };

    let drag = null;
    let swallowClick = false;
    const DRAG_EVENTS = ['pointermove', 'pointerup', 'pointercancel', 'mouseup', 'mousemove'];

    function onDown(e) {
      if (e.type !== 'pointerdown') return;
      swallowClick = false;
      if (!e.altKey || e.button !== 0 || e.target !== canvas) return;       // sin Alt, el juego recibe el clic normal
      const g = toGlobal(e);
      const sprites = room.sprites().map((s) => ({ identifier: s.identifier, tag: s.tag, bounds: s.bounds, visible: s.pixi.visible !== false && s.pixi.renderable !== false }));
      const id = P.pickTop(sprites, g.x, g.y);
      if (!id) return;
      stop(e);
      const cur = moved.get(id);
      drag = { id, start: g, base: { dx: cur?.dx ?? 0, dy: cur?.dy ?? 0 }, zoom: zoomNow() };
      swallowClick = true;
      for (const t of DRAG_EVENTS) win.addEventListener(t, onDrag, true);
    }
    function onDrag(e) {
      if (!drag) return;
      stop(e);
      if (e.type === 'pointermove') {
        const g = toGlobal(e);
        let dx = drag.base.dx + (g.x - drag.start.x) / drag.zoom;
        let dy = drag.base.dy + (g.y - drag.start.y) / drag.zoom;
        if (!e.shiftKey) ({ dx, dy } = P.snapOffset(dx, dy));
        else { dx = Math.round(dx); dy = Math.round(dy); }
        setOffset(drag.id, dx, dy);
      } else if (e.type === 'pointerup' || e.type === 'pointercancel') {
        drag = null;
        for (const t of DRAG_EVENTS) win.removeEventListener(t, onDrag, true);
      }
    }
    // Los eventos de ratón clásicos tras un arrastre con Alt no deben llegar al juego.
    function onClickSwallow(e) {
      if (!swallowClick) return;
      stop(e);
      if (e.type === 'click' || e.type === 'dblclick') swallowClick = false;
    }
    const SWALLOW = ['mousedown', 'click', 'dblclick'];
    win.addEventListener('pointerdown', onDown, true);
    for (const t of SWALLOW) win.addEventListener(t, onClickSwallow, true);
    ctx.onCleanup(() => {
      win.removeEventListener('pointerdown', onDown, true);
      for (const t of SWALLOW) win.removeEventListener(t, onClickSwallow, true);
      for (const t of DRAG_EVENTS) win.removeEventListener(t, onDrag, true);
      for (const m of moved.values()) m.handle.clear();
      moved.clear();
    });

    // ---------------------------------------------------------------- panel
    const style = frame.ownerDocument.createElement('style');
    style.textContent = `
.mv-list { display: grid; gap: 4px; margin-top: 8px; max-height: 240px; overflow: auto; }
.mv-row { display: grid; grid-template-columns: 1fr auto; gap: 4px 8px; align-items: center; padding: 5px 6px; border-radius: 7px; background: rgba(255,255,255,.05); }
.mv-name { font: 600 12px ui-monospace, Consolas, monospace; }
.mv-meta { font-size: 11.5px; opacity: .7; }
.mv-btns { display: flex; gap: 3px; grid-column: 1 / -1; flex-wrap: wrap; }
.mv-btns button { all: unset; cursor: pointer; padding: 2px 7px; border-radius: 5px; background: rgba(255,255,255,.1); font-size: 12px; }
.mv-btns button:hover { background: rgba(255,255,255,.18); }
`;
    frame.append(style);
    ctx.onCleanup(() => style.remove());

    const panel = ctx.ui.panel({ title: 'Mover objetos', x: 16, y: 120, width: 268 });
    const list = h('div', { class: 'mv-list' });
    const saveIn = h('input', { type: 'checkbox', id: 'mv-save', checked: saveOn, onchange: () => {
      saveOn = saveIn.checked; ctx.storage.set('guardar', saveOn);
      if (saveOn) { persist(); restoreForRoom(); }
    } });
    panel.body.append(
      h('div', { class: 'pi-muted', style: 'font-size:11.5px;line-height:1.45' }, 'Alt + arrastrar mueve un objeto. Solo lo ves tú.'),
      list,
      h('div', { class: 'pi-row', style: 'margin-top:8px' }, h('label', { for: 'mv-save', class: 'pi-muted' }, 'Guardar por sala'), saveIn,
        h('button', { class: 'pi-btn pi-btn-ghost', type: 'button', onclick: () => resetAll() }, 'Restablecer todo')),
    );

    function render() {
      if (!moved.size) { list.replaceChildren(h('div', { class: 'pi-muted', style: 'font-size:12px' }, 'Ningún objeto movido.')); return; }
      const nudge = (id, ddx, ddy) => { const m = moved.get(id); if (m) setOffset(id, m.dx + ddx, m.dy + ddy); };
      list.replaceChildren(...[...moved].map(([id, m]) => h('div', { class: 'mv-row' },
        h('div', null, h('div', { class: 'mv-name' }, `#${id}`), h('div', { class: 'mv-meta' }, `${m.kind === 'avatar' ? 'avatar' : 'mueble'} · ${m.dx}, ${m.dy} px`)),
        h('button', { class: 'pi-btn pi-btn-ghost', type: 'button', onclick: () => setOffset(id, 0, 0) }, 'Reset'),
        h('div', { class: 'mv-btns' },
          h('button', { type: 'button', title: '1 px a la izquierda', onclick: () => nudge(id, -1, 0) }, '◀'),
          h('button', { type: 'button', title: '1 px a la derecha', onclick: () => nudge(id, 1, 0) }, '▶'),
          h('button', { type: 'button', title: '1 px arriba', onclick: () => nudge(id, 0, -1) }, '▲'),
          h('button', { type: 'button', title: '1 px abajo', onclick: () => nudge(id, 0, 1) }, '▼')))));
    }
    render();
  },
};

if (typeof Habbui !== 'undefined' && Habbui.modules) Habbui.modules.register(MOVER_DEF);
if (typeof module !== 'undefined' && module.exports) module.exports.Pure = Pure;
