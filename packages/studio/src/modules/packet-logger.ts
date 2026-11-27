import { formatLogLine, type PacketLogEntry } from 'habbui';
import type { ModuleDefinition } from 'habbui/modules';

/** Packet logger al estilo G-Earth: paquetes descifrados con sus bytes y su expresión. */
export const packetLogger: ModuleDefinition = {
  id: 'packet-logger',
  name: 'Packet logger',
  description: 'Paquetes descifrados en los dos sentidos, con bytes y expresión al estilo G-Earth.',
  version: '1.0.0',
  author: 'Habbui',
  enabledByDefault: true,

  setup(ctx) {
    const { h } = ctx.ui;
    if (!styled.has(ctx.ui.raw.dom)) { ctx.ui.raw.dom.addCss(LOGGER_CSS); styled.add(ctx.ui.raw.dom); }
    const panel = ctx.ui.panel({ title: 'Packet logger', x: 332, y: 64, width: 540 });
    const filter = h('input', { class: 'pi-input', type: 'search', placeholder: 'Filtrar por header, nombre o texto', 'aria-label': 'Filtrar paquetes', value: ctx.storage.get('filter', '') });
    const check = (label: string, checked: boolean) => {
      const input = h('input', { type: 'checkbox', checked });
      return { input, el: h('label', { class: 'pi-check' }, input, label) };
    };
    const showIn = check('Incoming', true), showOut = check('Outgoing', true);
    const showRaw = check('Bytes', ctx.storage.get('raw', true)), pauseC = check('Pausa', false);
    const pause = pauseC.input;
    const copy = h('button', { class: 'pi-btn pi-btn-ghost', type: 'button' }, 'Copiar');
    const clear = h('button', { class: 'pi-btn pi-btn-ghost', type: 'button' }, 'Limpiar');
    const count = h('span', { class: 'pi-muted pi-mono', style: 'margin-left:auto' });
    const list = h('div', { class: 'pl-list pi-mono', role: 'log', 'aria-live': 'off' });
    const empty = h('div', { class: 'pi-empty' });
    panel.body.append(
      h('div', { class: 'pi-row' }, filter, copy, clear),
      h('div', { class: 'pi-row', style: 'gap:12px' }, showIn.el, showOut.el, showRaw.el, pauseC.el, count),
      list, empty,
    );

    const entries: PacketLogEntry[] = [];
    const visible = (e: PacketLogEntry) => {
      if (e.direction === 0 ? !showIn.input.checked : !showOut.input.checked) return false;
      const f = filter.value.trim();
      if (!f) return true;
      const name = ctx.ext.packetName(e.direction, e.headerId);
      return String(e.headerId) === f || e.expression.includes(f) || (!!name && name.toLowerCase().includes(f.toLowerCase()));
    };
    const row = (e: PacketLogEntry, fresh = false) => {
      const kind = e.blocked ? 'blocked' : e.direction === 0 ? 'in' : 'out';
      const el = h('div', { class: `pl-row ${kind}${fresh ? ' fresh' : ''}` });
      // Nombre de packetNames o de Sulek (por la versión del cliente, como G-Earth), si se conoce.
      const name = ctx.ext.packetName(e.direction, e.headerId);
      if (name) el.append(h('div', { class: 'pl-name' }, name));
      if (showRaw.input.checked) el.append(h('div', null, formatLogLine(e)));
      el.append(h('div', { class: 'pl-exp', title: e.exact ? 'Estructura leída por el cliente' : 'Estructura supuesta' }, `${e.exact ? '' : '~ '}${e.expression}`));
      return el;
    };
    const updateEmpty = () => {
      const has = list.childElementCount > 0;
      empty.hidden = has;
      if (!has) empty.textContent = entries.length ? 'Ningún paquete coincide con el filtro.' : 'Esperando paquetes…';
    };
    const render = () => {
      list.replaceChildren(...entries.filter(visible).slice(-200).reverse().map((e) => row(e)));
      count.textContent = `${entries.length} paquetes`;
      updateEmpty();
    };    filter.addEventListener('input', () => { ctx.storage.set('filter', filter.value); render(); });
    showRaw.input.addEventListener('change', () => { ctx.storage.set('raw', showRaw.input.checked); render(); });
    for (const c of [showIn, showOut]) c.input.addEventListener('change', render);
    clear.onclick = () => { entries.length = 0; render(); };
    copy.onclick = () => navigator.clipboard
      .writeText(entries.filter(visible).map((e) => `${formatLogLine(e)}\n${e.expression}`).join('\n\n'))
      .then(() => ctx.ui.toast('Copiado al portapapeles'));

    // Los paquetes se acumulan y se pintan por lotes, una vez por fotograma como mucho, y solo si
    // el panel se ve: plegado, en pausa o con Studio oculto no se toca el DOM.
    let pending: PacketLogEntry[] = [];
    let scheduled = false;
    let stale = false;
    const shown = () => !pause.checked && !panel.root.classList.contains('collapsed') && panel.root.offsetParent !== null;
    const flush = () => {
      scheduled = false;
      count.textContent = `${entries.length} paquetes`;
      if (!shown()) { stale = true; pending = []; return; }
      if (stale) { stale = false; pending = []; render(); return; }
      const fresh = pending.filter(visible).slice(-200);
      pending = [];
      if (!fresh.length) return;
      const frag = document.createDocumentFragment();
      for (let i = fresh.length - 1; i >= 0; i--) frag.append(row(fresh[i], true));
      list.prepend(frag);
      while (list.childElementCount > 200) list.lastChild!.remove();
      updateEmpty();
    };
    ctx.ext.onPacketLog((e) => {
      entries.push(e);
      if (entries.length > 5000) entries.splice(0, entries.length - 5000);
      pending.push(e);
      if (!scheduled) { scheduled = true; requestAnimationFrame(flush); }
    });
    // Al despausar o desplegar, ponerse al día.
    pause.addEventListener('change', () => { if (!pause.checked) render(); });
    new MutationObserver(() => { if (shown() && stale) { stale = false; render(); } }).observe(panel.root, { attributes: true, attributeFilter: ['class'] });
    render();
  },
};

const styled = new WeakSet<object>();

const LOGGER_CSS = `
.pl-list { max-height: 340px; overflow: auto; font-size: 11px; line-height: 1.5; user-select: text; margin: 0 -4px; padding: 0 4px; }
.pl-list:empty { display: none; }
.pl-row { padding: 4px 0; border-bottom: 1px solid var(--hb-line-soft); white-space: pre-wrap; word-break: break-all; }
.pl-name { font: 600 11px var(--hb-mono); color: var(--hb-muted); }
.pl-row.in { color: var(--hb-in); } .pl-row.out { color: var(--hb-out); } .pl-row.blocked { color: var(--hb-danger); }
.pl-exp { opacity: .82; }
@keyframes pl-in { from { opacity: 0; transform: translateY(-3px); } }
.pl-row.fresh { animation: pl-in .18s var(--hb-ease-out); }
`;