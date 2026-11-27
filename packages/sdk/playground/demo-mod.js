// Mod de ejemplo: lo que escribirías tú. Usa el global `Habbui` (build IIFE).
// En una extensión o userscript se ejecuta igual, siempre que cargue en document_start.
(async () => {
  const ui = await Habbui.inject();
  console.log('[demo-mod] Pixi', ui.target.version, 'encontrado', ui.target);

  // --- Panel con controles ---
  const { h } = ui;
  const panel = ui.panel({ title: 'habbui demo', x: 16, y: 48, width: 240, persist: 'demo' });
  const stats = h('div', { style: 'font: 12px monospace; opacity: .8' });
  const tagsToggle = h('input', { type: 'checkbox', id: 'tags', checked: true });
  const input = h('input', { class: 'pi-input', placeholder: 'Escribe aquí: el juego no se entera' });
  panel.body.append(
    stats,
    h('div', { class: 'pi-row' }, h('label', { for: 'tags' }, 'Etiquetas sobre los NPC'), tagsToggle),
    input,
    h('button', { class: 'pi-btn', onclick: addBadge }, 'Añadir insignia Pixi al jugador'),
  );

  // --- Etiquetas DOM pegadas a objetos de la escena ---
  const npcs = ui.target.findAll((n) => /^npc-/.test(n.label));
  const tags = npcs.map((n) => ui.tag(n, n.label, { scale: { min: 0.6, max: 1.6 } }));
  tagsToggle.addEventListener('change', () => tags.forEach((t) => (t.element.hidden = !tagsToggle.checked)));

  const player = ui.target.findByLabel('player');
  const coords = ui.tag(player, '', { bounds: [0.5, 1], align: [0.5, 0], offset: { x: 0, y: 6 } });

  // --- Bucle por fotograma ---
  let frames = 0, last = performance.now();
  ui.onFrame((t) => {
    coords.set(`x ${player.x.toFixed(0)}  y ${player.y.toFixed(0)}`);
    frames++;
    const now = performance.now();
    if (now - last > 500) {
      let nodes = 0; t.walk(() => { nodes++; });
      stats.textContent = `fps ${(frames * 1000 / (now - last)).toFixed(0)} · nodos ${nodes} · pixi ${t.version}`;
      frames = 0; last = now;
    }
  });

  // --- Capa Pixi nativa, con las clases del propio anfitrión ---
  function addBadge() {
    const { graphics: Graphics } = ui.target.classes();
    if (!Graphics) return ui.toast('El anfitrión no usa Graphics');
    const badge = new Graphics().star(0, 0, 5, 12, 6).fill(0xffd23f);
    badge.label = 'mod-badge';
    ui.pixi.add(badge);
    ui.onFrame(() => {
      const p = player.toGlobal({ x: 0, y: -34 });
      badge.position.set(p.x, p.y);
      badge.rotation += 0.03;
    });
    ui.toast('Insignia añadida en la capa Pixi');
  }

  ui.toast('Mod cargado');
  window.__demoUi = ui; // para depurar desde la consola
})();
