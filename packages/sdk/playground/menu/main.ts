// Arnés para ver el menú de Studio sin el cliente de Habbo: monta la interfaz mínima (shadow DOM, tokens y toasts)
// y llama a `modules.mountMenu()`. Construir: `npm run build -w habbui`; servir: `npm run playground -w habbui`
// y abrir /playground/menu/index.html. El catálogo sale de ./catalog/index.json y los módulos de ./remote/.
import { modules } from '../../src/modules';
import { UI_CSS, createToaster } from '../../src/overlay/ui';

const host = document.createElement('div');
const shadow = host.attachShadow({ mode: 'open' });
const frame = document.createElement('div');
frame.className = 'pi-frame';
frame.style.cssText = 'position:fixed;inset:0;pointer-events:none';
const addCss = (css: string) => { const st = document.createElement('style'); st.textContent = css; shadow.append(st); };
addCss(UI_CSS + '.pi-frame > * { pointer-events: auto; }');
shadow.append(frame);
document.body.append(host);

const dom: any = { frame, addCss };
const catalogUrl = new URL('./catalog/index.json', location.href).href;
(window as any).__modules = modules;

// Datos de mentira para ver el hub fuera del juego: un flujo de paquetes con ráfagas y un host con el interruptor activo.
// `?us=off` simula «Permitir scripts de usuario» apagado.
const q = new URLSearchParams(location.search);
const names: Record<string, string> = { 'in:515': 'UserUpdate', 'in:636': 'LatencyPingResponse', 'in:1234': 'Chat', 'out:3320': 'MoveAvatar', 'out:2103': 'LatencyPingRequest', 'out:1314': 'Chat' };
const listeners = new Set<(p: { dir: 'in' | 'out'; id: number; bytes: number }) => void>();
const emit = (dir: 'in' | 'out', id: number, bytes: number) => { for (const cb of listeners) cb({ dir, id, bytes }); };
let phase = 0;
setInterval(() => {
  phase += 0.35;
  const burst = Math.max(0, Math.sin(phase)) * 14 + (Math.random() < 0.1 ? 22 : 0);
  for (let i = 0; i < 3 + burst; i++) emit('in', i % 4 ? 515 : 1234, 40 + Math.round(Math.random() * 260));
  for (let i = 0; i < Math.round(burst / 5) + (Math.random() < 0.5 ? 1 : 0); i++) emit('out', i % 2 ? 3320 : 1314, 12 + Math.round(Math.random() * 60));
}, 250);
setInterval(() => { emit('out', 2103, 10); setTimeout(() => emit('in', 636, 10), 30 + Math.round(Math.random() * 40)); }, 5000);
const stats = {
  onPacket(cb: (p: { dir: 'in' | 'out'; id: number; bytes: number }) => void) { listeners.add(cb); return () => { listeners.delete(cb); }; },
  name: (dir: 'in' | 'out', id: number) => names[`${dir}:${id}`] ?? null,
  info: () => ({ connected: true, hotel: 'game-es.habbo.com', build: '114_classic-js-3f2a9c', namesSource: 'Studio + Sulek', namesCount: 2847 }),
};
const modHost = {
  install: async () => ({ status: 'review' as const }),
  uninstall: async () => {},
  list: async () => [{ id: 'eco', name: 'Eco', version: '1.0.0', origin: 'https://habbui.deniolabs.dev/modules/eco.js', kind: 'url' as const, url: 'https://habbui.deniolabs.dev/modules/eco.js' }],
  checkUpdates: async () => [{ id: 'eco', version: '1.1.0' }],
  applyUpdate: async () => {},
  status: async () => ({ userScripts: q.get('us') !== 'off' }),
  openSettings: async () => {},
  openGuide: async () => {},
};
for (const [id, name, description] of [['packet-logger', 'Packet logger', 'Paquetes en los dos sentidos.'], ['packet-injector', 'Packet injector', 'Envía expresiones G-Earth.'], ['eco', 'Eco', 'Módulo de ejemplo instalado.']]) {
  modules.register({ id, name, description, version: '1.0.0', author: 'Habbui', enabledByDefault: id !== 'packet-injector', setup() {} });
}
modules.mountMenu({ dom, toast: createToaster(frame) }, { title: 'Habbui Studio', version: '0.2.0', catalogUrl, host: modHost, stats, builtinIds: ['packet-logger', 'packet-injector'] });
modules.setMenuOpen(true);
