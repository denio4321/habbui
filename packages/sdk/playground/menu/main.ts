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
modules.mountMenu({ dom, toast: createToaster(frame) }, { title: 'Habbui Studio', catalogUrl });
modules.setMenuOpen(true);
