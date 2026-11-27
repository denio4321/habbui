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
      class: 'pi-input pi-mono', rows: 3, spellcheck: false, 'aria-label': 'Paquete a enviar',
      placeholder: '{h:2103}{i:1}  ·  {out:Nombre}{s:"hola"}  ·  [0][0][0][6][8]7[0][0][0][1]',
      style: 'width:100%;font-size:12px;resize:vertical;min-height:64px',
    });
    input.value = ctx.storage.get('last', '');
    const status = h('div', { class: 'pi-muted', role: 'status', style: 'min-height:16px' });
    const toServer = h('button', { class: 'pi-btn', type: 'button', title: 'Ctrl+Enter' }, 'Enviar al servidor');
    const toClient = h('button', { class: 'pi-btn pi-btn-ghost', type: 'button', title: 'Ctrl+Shift+Enter' }, 'Enviar al cliente');
    const historyTitle = h('div', { class: 'pi-muted', style: 'margin-top:2px' }, 'Historial');
    const history = h('div', { class: 'pi-mono', style: 'display:grid;gap:1px;font-size:11px;max-height:120px;overflow:auto' });
    panel.body.append(input, h('div', { class: 'pi-row' }, toServer, toClient), status, historyTitle, history);

    const past: string[] = ctx.storage.get('history', []);
    const renderHistory = () => {
      historyTitle.hidden = past.length === 0;
      history.replaceChildren(...past.map((x) => h('button', {
        type: 'button', title: x, onclick: () => { input.value = x; input.focus(); },
        style: 'all:unset;cursor:pointer;color:var(--hb-muted);padding:3px 6px;border-radius:6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis',
        onmouseenter: (e: Event) => { (e.target as HTMLElement).style.background = 'rgba(255,255,255,.06)'; (e.target as HTMLElement).style.color = 'var(--hb-text)'; },
        onmouseleave: (e: Event) => { (e.target as HTMLElement).style.background = ''; (e.target as HTMLElement).style.color = 'var(--hb-muted)'; },
      }, x)));
    };
    input.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(e.shiftKey ? 'client' : 'server'); }
    });
    const say = (text: string, ok: boolean) => { status.textContent = text; status.style.color = ok ? 'var(--hb-ok)' : 'var(--hb-danger)'; };

    const send = (dir: 'server' | 'client') => {
      const text = input.value.trim();
      if (!text) return;
      let packet: HPacket;
      try { packet = new HPacket(text); } catch (e) { say(`Expresión no válida: ${(e as Error).message}`, false); return; }
      if (packet.isCorrupted()) { say('El paquete está corrupto: la longitud no cuadra con los bytes.', false); return; }
      const ok = dir === 'server' ? ctx.ext.sendToServer(packet) : ctx.ext.sendToClient(packet);
      say(ok
        ? `Enviado ${dir === 'server' ? 'al servidor' : 'al cliente'}: header ${packet.headerId()}, ${packet.getBytesLength()} bytes.`
        : 'No se pudo enviar: el nombre del paquete no está en la tabla o no hay conexión.', ok);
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
