import type { Overlay } from 'habbui';
import type { ModuleDefinition } from 'habbui/modules';

/** Inspector de sala: qué objetos se están pintando, con su id y su caja. */
export const roomInspector: ModuleDefinition = {
  id: 'room-inspector',
  name: 'Room inspector',
  description: 'Muestra el id de cada objeto pintado en la sala y recuadra los avatares.',
  version: '1.0.0',
  author: 'Habbui',

  setup(ctx) {
    const { h } = ctx.ui;
    const panel = ctx.ui.panel({ title: 'Room inspector', x: 16, y: 360, width: 300 });
    const ids = h('input', { type: 'checkbox', class: 'pi-switch', id: 'ri-ids', checked: ctx.storage.get('ids', true) });
    const boxes = h('input', { type: 'checkbox', class: 'pi-switch', id: 'ri-boxes', checked: ctx.storage.get('boxes', true) });
    const height = h('input', { type: 'range', id: 'ri-height', min: -60, max: 0, value: ctx.storage.get('offset', -4), style: 'flex:1' });
    const summary = h('div', { class: 'pi-muted', role: 'status' });
    panel.body.append(
      h('div', { class: 'pi-row' }, h('label', { for: 'ri-ids' }, 'Id sobre cada objeto'), ids),
      h('div', { class: 'pi-row' }, h('label', { for: 'ri-boxes' }, 'Recuadro en los avatares'), boxes),
      h('div', { class: 'pi-row' }, h('label', { for: 'ri-height', style: 'flex:none' }, 'Altura de las etiquetas'), height),
      summary,
    );

    const labels = new Map<string, Overlay>();
    const frames = new Map<string, Overlay>();
    const offset = () => ({ x: 0, y: Number(height.value) });
    const reset = (m: Map<string, Overlay>) => { m.forEach((o) => o.destroy()); m.clear(); };

    ids.onchange = () => { ctx.storage.set('ids', ids.checked); if (!ids.checked) reset(labels); };
    boxes.onchange = () => { ctx.storage.set('boxes', boxes.checked); if (!boxes.checked) reset(frames); };
    height.oninput = () => { ctx.storage.set('offset', Number(height.value)); labels.forEach((o) => o.set({ offset: offset() })); };

    ctx.room.onFrame((objects) => {
      const present = new Set(objects.map((o) => o.id));
      let avatars = 0, furni = 0;
      for (const o of objects) {
        if (o.kind === 'avatar') avatars++; else if (o.kind === 'object') furni++;
        if (ids.checked && o.kind !== 'room' && !labels.has(o.id)) {
          labels.set(o.id, ctx.room.overlay(o.id,
            { html: `<span style="display:inline-flex;align-items:center;gap:4px;background:rgba(14,17,26,.88);color:#eef1f5;font:600 11px ui-monospace,Consolas,monospace;font-variant-numeric:tabular-nums;padding:1px 6px;border-radius:5px;border:1px solid rgba(255,255,255,.14)">${o.kind === 'avatar' ? '<i style="width:6px;height:6px;border-radius:50%;background:#94aaff"></i>' : ''}${o.id}</span>` },
            { anchor: [0.5, 0], pivot: [0.5, 1], offset: offset() }));
        }
        if (boxes.checked && o.kind === 'avatar' && !frames.has(o.id)) {
          frames.set(o.id, ctx.room.renderOnObject(o.id, ({ container, width, height: hh, classes }) => {
            container.addChild(new classes.graphics!().roundRect(0, 0, width, hh, 6).stroke({ width: 2, color: 0x6c8cff, alpha: 0.9 }));
          }));
        }
      }
      for (const m of [labels, frames]) for (const [id, ov] of m) if (!present.has(id)) { ov.destroy(); m.delete(id); }
      const text = objects.length ? `${avatars} avatares · ${furni} furnis` : 'No estás en una sala.';
      if (summary.textContent !== text) summary.textContent = text;
    });
    ctx.onCleanup(() => { reset(labels); reset(frames); });
  },
};
