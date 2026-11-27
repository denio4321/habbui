import { HPacket } from 'habbui';
import type { ModuleDefinition } from 'habbui/modules';

/** Inyector de paquetes: expresiones G-Earth hacia el servidor o hacia el cliente. */
export const packetInjector: ModuleDefinition = {
  id: 'packet-injector',
  name: 'Packet injector',
  description: 'Envía paquetes escritos como expresión G-Earth ({h:2103}{i:1}) al servidor o al cliente.',
  version: '1.0.0',
  author: 'Habbui',

  setup(ctx) {
    const { h } = ctx.ui;
    const panel = ctx.ui.panel({ title: 'Packet injector', x: 332, y: 470, width: 420 });
    const input = h('textarea', {
      class: 'pi-input', rows: 3, spellcheck: false,
      placeholder: '{h:2103}{i:1}   ·   {out:Nombre}{s:"hola"}   ·   [0][0][0][6][8]7[0][0][0][1]',
      style: 'width:100%;font:12px ui-monospace,Consolas,monospace;resize:vertical',
    });
    input.value = ctx.storage.get('last', '');
    const status = h('div', { style: 'font-size:12px;min-height:16px;opacity:.8' });
    const toServer = h('button', { class: 'pi-btn' }, 'Enviar al servidor →');
    const toClient = h('button', { class: 'pi-btn', style: 'background:#2f8f6b' }, '← Enviar al cliente');
    const history = h('div', { style: 'display:grid;gap:2px;font:11px ui-monospace,Consolas,monospace;max-height:120px;overflow:auto' });
    panel.body.append(input, h('div', { class: 'pi-row' }, toServer, toClient), status, history);

    const past: string[] = ctx.storage.get('history', []);
    const renderHistory = () => history.replaceChildren(...past.map((x) =>
      h('div', { style: 'cursor:pointer;opacity:.75;white-space:nowrap;overflow:hidden;text-overflow:ellipsis', title: x, onclick: () => { input.value = x; } }, x)));

    const send = (dir: 'server' | 'client') => {
      const text = input.value.trim();
      if (!text) return;
      let packet: HPacket;
      try { packet = new HPacket(text); } catch (e) { status.textContent = `Expresión no válida: ${(e as Error).message}`; return; }
      if (packet.isCorrupted()) { status.textContent = 'El paquete está corrupto (la longitud no cuadra).'; return; }
      const ok = dir === 'server' ? ctx.ext.sendToServer(packet) : ctx.ext.sendToClient(packet);
      status.textContent = ok
        ? `Enviado ${dir === 'server' ? 'al servidor' : 'al cliente'}: header ${packet.headerId()}, ${packet.getBytesLength()} bytes`
        : 'No se pudo enviar (¿nombre de paquete desconocido o sin conexión?).';
      if (ok) {
        ctx.storage.set('last', text);
        const i = past.indexOf(text);
        if (i >= 0) past.splice(i, 1);
        past.unshift(text);
        past.length = Math.min(past.length, 20);
        ctx.storage.set('history', past);
        renderHistory();
      }
    };
    toServer.onclick = () => send('server');
    toClient.onclick = () => send('client');
    renderHistory();
  },
};
