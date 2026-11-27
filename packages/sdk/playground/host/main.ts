// App anfitriona de prueba: un "juego" Pixi v8 normal que no sabe nada de habbui.
import { Application, Container, Graphics, Text } from 'pixi.js';

const app = new Application();
await app.init({ background: '#1d2633', resizeTo: window, antialias: true });
document.getElementById('game')!.appendChild(app.canvas);

const world = new Container({ label: 'world' });
app.stage.addChild(world);

// Suelo en rejilla
const grid = new Graphics({ label: 'grid' });
for (let i = -20; i <= 20; i++) {
  grid.moveTo(i * 60, -1200).lineTo(i * 60, 1200);
  grid.moveTo(-1200, i * 60).lineTo(1200, i * 60);
}
grid.stroke({ width: 1, color: 0x2c3a4d });
world.addChild(grid);

const npcs: Container[] = [];
const colors = [0xf6a93b, 0x5ad18a, 0xe5577a, 0x7a8cff, 0x48c6d9];
for (let i = 0; i < 5; i++) {
  const npc = new Container({ label: `npc-${i}` });
  npc.addChild(new Graphics().circle(0, 0, 18).fill(colors[i]).stroke({ width: 3, color: 0x000000, alpha: 0.3 }));
  npc.position.set(Math.cos(i * 1.3) * 250, Math.sin(i * 1.3) * 160);
  world.addChild(npc);
  npcs.push(npc);
}

const player = new Container({ label: 'player' });
player.addChild(new Graphics().roundRect(-20, -20, 40, 40, 8).fill(0xffffff));
world.addChild(player);

const hud = new Text({ text: '', style: { fill: 0xffffff, fontSize: 14, fontFamily: 'monospace' }, label: 'hud' });
hud.position.set(12, 12);
app.stage.addChild(hud);

// Controles del "juego": teclas en window (como casi todos los juegos) y zoom con rueda.
const keys = new Set<string>();
let hostKeyCount = 0;
window.addEventListener('keydown', (e) => { keys.add(e.key.toLowerCase()); hostKeyCount++; });
window.addEventListener('keyup', (e) => keys.delete(e.key.toLowerCase()));
let zoom = 1;
app.canvas.addEventListener('wheel', (e) => { e.preventDefault(); zoom = Math.min(3, Math.max(0.4, zoom * (e.deltaY < 0 ? 1.1 : 0.9))); }, { passive: false });

// Clic en un NPC -> lo esconde 2 s (para probar que las etiquetas se ocultan)
for (const n of npcs) {
  n.eventMode = 'static';
  n.cursor = 'pointer';
  n.on('pointertap', () => { n.visible = false; setTimeout(() => (n.visible = true), 2000); });
}

let t = 0;
app.ticker.add((tk) => {
  t += tk.deltaTime / 60;
  const sp = 4 * tk.deltaTime;
  if (keys.has('arrowleft') || keys.has('a')) player.x -= sp;
  if (keys.has('arrowright') || keys.has('d')) player.x += sp;
  if (keys.has('arrowup') || keys.has('w')) player.y -= sp;
  if (keys.has('arrowdown') || keys.has('s')) player.y += sp;
  npcs.forEach((n, i) => { n.x += Math.cos(t + i) * 0.6; n.y += Math.sin(t * 0.8 + i) * 0.4; });
  world.scale.set(zoom);
  world.position.set(app.screen.width / 2 - player.x * zoom, app.screen.height / 2 - player.y * zoom);
  hud.text = `teclas recibidas por el juego: ${hostKeyCount}   zoom ${zoom.toFixed(2)}`;
});
