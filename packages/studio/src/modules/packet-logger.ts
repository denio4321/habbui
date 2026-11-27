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
    const panel = ctx.ui.panel({ title: 'Packet logger', x: 332, y: 64, width: 540 });
    const filter = h('input', { class: 'pi-input', placeholder: 'Filtrar por header o texto', value: ctx.storage.get('filter', '') });
    const showIn = h('input', { type: 'checkbox', id: 'pl-in', checked: true });
    const showOut = h('input', { type: 'checkbox', id: 'pl-out', checked: true });
    const showRaw = h('input', { type: 'checkbox', id: 'pl-raw', checked: ctx.storage.get('raw', true) });
    const pause = h('input', { type: 'checkbox', id: 'pl-pause' });
    const copy = h('button', { class: 'pi-btn' }, 'Copiar');
    const clear = h('button', { class: 'pi-btn' }, 'Limpiar');
    const count = h('span', { style: 'opacity:.6;font-size:12px' });
    const list = h('div', { style: 'font:11px/1.45 ui-monospace,Consolas,monospace;max-height:340px;overflow:auto;user-select:text' });
    panel.body.append(
      h('div', { class: 'pi-row' }, filter, copy, clear),
      h('div', { class: 'pi-row', style: 'font-size:12px;gap:6px' },
        showIn, h('label', { for: 'pl-in' }, 'Incoming'),
        showOut, h('label', { for: 'pl-out' }, 'Outgoing'),
        showRaw, h('label', { for: 'pl-raw' }, 'Bytes'),
        pause, h('label', { for: 'pl-pause' }, 'Pausa'),
        count),
      list,
    );

    const entries: PacketLogEntry[] = [];
    const visible = (e: PacketLogEntry) => {
      if (e.direction === 0 ? !showIn.checked : !showOut.checked) return false;
      const f = filter.value.trim();
      return !f || String(e.headerId) === f || e.expression.includes(f);
    };
    const row = (e: PacketLogEntry) => {
      const color = e.blocked ? '#ff8a8a' : e.direction === 0 ? '#8fd3ff' : '#ffd38f';
      const el = h('div', { style: `color:${color};padding:3px 0;border-bottom:1px solid #ffffff12;white-space:pre-wrap;word-break:break-all` });
      if (showRaw.checked) el.append(h('div', null, formatLogLine(e)));
      el.append(h('div', { style: 'opacity:.85', title: e.exact ? 'Estructura leída por el cliente' : 'Estructura supuesta' }, `${e.exact ? '' : '~ '}${e.expression}`));
      return el;
    };
    const render = () => {
      list.replaceChildren(...entries.filter(visible).slice(-200).reverse().map(row));
      count.textContent = `${entries.length} paquetes`;
    };
    filter.addEventListener('input', () => { ctx.storage.set('filter', filter.value); render(); });
    showRaw.addEventListener('change', () => { ctx.storage.set('raw', showRaw.checked); render(); });
    for (const el of [showIn, showOut]) el.addEventListener('change', render);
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
      for (let i = fresh.length - 1; i >= 0; i--) frag.append(row(fresh[i]));
      list.prepend(frag);
      while (list.childElementCount > 200) list.lastChild!.remove();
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
