# habbui

English · [Español](https://github.com/denio4321/habbui/blob/main/packages/sdk/README.es.md) · [Português](https://github.com/denio4321/habbui/blob/main/packages/sdk/README.pt.md)

SDK for the **Habbo HTML5 client** and for any **Pixi v8** app. No dependencies.

```bash
npm install habbui
```

```js
import { Extension, HDirection, HPacket, HabboRoom, inject } from 'habbui';
```

Or as a plain script (userscripts, extensions without a bundler), with the `Habbui` global:

```html
<script src="https://cdn.jsdelivr.net/npm/habbui@0.1/dist/habbui.iife.min.js"></script>
```

| Import | Contents | Needs |
| --- | --- | --- |
| `habbui` | Everything below except modules | browser |
| `habbui/overlay` | UI on top of any Pixi v8 app | browser |
| `habbui/protocol` | `HPacket`, `HMessage`, `HDirection`, parsers, G-Earth expressions | nothing (Node too) |
| `habbui/client` | Connection to the Habbo client, `Extension`, room and overlays | Habbo HTML5 client |
| `habbui/modules` | Modules that can be turned on and off (what Habbui Studio uses) | Habbo HTML5 client |

> **Where it runs.** The Habbo client lives inside a `/client/...` iframe on the hotel's website. Your code has to
> run in the page's `MAIN` world (not in an extension's isolated world), and the easiest place is inside that iframe:
> in an extension, `"world": "MAIN"` and `"all_frames": true`. See `examples/extension-template`.

Looking to build and ship your own extension? See
[Creating extensions](https://github.com/denio4321/habbui/blob/main/docs/extensions.md).

---

## Packets (`habbui/protocol` + `habbui/client`)

The same API as [G-Node](https://github.com/WiredSpast/G-Node) (`gnode-api`), but inside the client.

```js
import { Extension, HDirection, HPacket } from 'habbui';

const ext = new Extension({ name: 'demo', description: '', version: '1.0.0', author: 'me' });

ext.interceptByHeaderId(HDirection.TOCLIENT, 636, (msg) => {
  const p = msg.getPacket();
  console.log(p.readInteger());
  // msg.blocked = true;          // block
  // p.replaceInt(6, 0);           // modify
});
ext.interceptAll(HDirection.TOSERVER, (msg) => console.log(msg.getPacket().toString()));

await ext.run();
ext.sendToServer(new HPacket('{h:2103}{i:1}'));
ext.sendToClient(new HPacket(1234).appendString('hello', 'utf8'));
```

- **Incoming**: arrive in the clear and go through your interceptors before the client processes them.
- **Outgoing**: you see them before the client's RC4 encryption. `sendToServer` encrypts using the client itself.
- **Names**: the client only ships numeric headers. For `interceptByNameOrHash('Users', …)` pass a table:
  `new Extension(info, { packetNames: [{ direction: 'in', id: 1234, name: 'Users' }] })`.
- **Sulek, like G-Earth**: on connect, the extension also asks [Sulek](https://api.sulek.dev) for the names of the
  client's version and caches them (`remotePacketInfo`, on by default; once loaded, its names for the running
  build win over a `packetNames` entry that Sulek knows under another id; your own aliases stay, and before it loads
  (or if it fails) `packetNames` rules; `packetStructures: [{ direction, name, structure }]` adds structures by name,
  without ids). Sulek sends no
  CORS headers: Habbui Studio fetches it from its service worker, and elsewhere you pass your own
  `remotePacketInfo: (url) => …` that returns the text.
- **Porting from G-Node**: change `import … from 'gnode-api'` to `import … from 'habbui'` and add `packetNames`.
- `ext.dispose()` detaches the extension (G-Node has no equivalent).

### Packet log (G-Earth format)

```js
import { formatLogLine } from 'habbui';

ext.onPacketLog((e) => {
  console.log(formatLogLine(e));   // Outgoing[2103] -> [0][0][0][6][8]7[0][0][0][1]
  console.log(e.expression);       // {h:2103}{i:1}
});
```

The structure is **exact**: for outgoing packets it comes from the values the client encodes, and for incoming packets
from the reads its parser performs. When the client doesn't process a packet, the structure is guessed the way
G-Earth does it (`e.exact === false`).

### HPacket

| | |
| --- | --- |
| Create | `new HPacket(header)`, `new HPacket(bytes)`, `new HPacket('{h:1}{i:5}{s:"x"}')`, `new HPacket('Users', HDirection.TOCLIENT)` |
| Read | `readInteger/Short/UShort/Byte/Boolean/Long/Float/Double/String/LongString/Bytes`, `read('iSB…')` |
| Write | `append*`, `insert*`, `replace*`, `append('iSB', 1, 'a', true)`, `replaceAllStrings`, `replaceAllIntegers`… |
| Text | `toString()` (G-Earth bytes), `toExpression('iS')`, `stringify()` / `constructFromString()` |
| Strings | latin1 by default, as in G-Node. For accents and emoji: `appendString(s, 'utf8')`, `readString('utf8')` |

Structure codes: `b` byte · `i` int · `s` short · `u` ushort · `l` long · `d` double · `f` float · `B` boolean · `S` string.

---

## Room and overlays (`habbui/client`)

```js
import { HabboRoom } from 'habbui';

const room = await HabboRoom.attach();
room.objects();   // [{ id, kind: 'avatar' | 'object' | 'room', tags, sprites, bounds }]
room.sprites();   // every drawn piece: { flash, pixi, identifier, tag, bounds }
```

Attach any content to an object or to a piece:

```js
// Pixi drawing, with (0,0) at the object's top-left corner
room.renderOnObject(id, ({ container, width, height, classes }) => {
  container.addChild(new classes.graphics().rect(0, 0, width, height).stroke(0x00ff88));
});

// Image, HTML or panel, with placement
room.overlay(id, { image: 'https://…/icon.png', width: 24 }, { anchor: [0.5, 0], pivot: [0.5, 1] });
room.overlay(id, { label: 'Chair', dot: 0x94aaff }, { anchor: [0.5, 0], pivot: [0.5, 1] });   // text label, drawn in the room
const tag = room.overlay(id, { html: '<b>hello</b>' }, { anchor: [0.5, 0], pivot: [0.5, 1], offset: { x: 0, y: -4 } });
room.overlay(id, { panel: { title: 'Furni' }, body: 'info' }, { anchor: [1, 0] });

tag.set({ offset: { x: 0, y: -30 } });   // move live
tag.follow(otherId);                     // change target
tag.destroy();

room.onFrame((objects) => { /* before every frame */ });
```

| Option | |
| --- | --- |
| `anchor` | Point on the target's box, `[0..1, 0..1]`. Defaults to `[0, 0]`. |
| `pivot` | Point of the content that lands on `anchor`. Defaults to `[0, 0]`. |
| `offset` | Offset in pixels. |
| `zoom` | HTML: scale with the room zoom. |
| `layer` | `'room'` (default for labels, images and drawings): drawn with Pixi inside the room, under Habbo's windows and Habbui's panels. `'dom'` (default and only option for HTML and panels): HTML layer above the canvas, under Habbui's panels but above Habbo's windows. |
| `redraw` | Drawing: `'once'` (default: first time and when the target's size changes), `'frame'` (every frame) or `'manual'` (first time and on `overlay.redraw()`; for drawings that don't use `width`/`height`, such as a tag over an avatar). |
| `interactive` | `false` (default, except panels): visual only, clicks go through to the game and text can't be selected. `true`: receives mouse input (in the room layer, through Pixi events: `overlay.container.on('pointertap', …)`). |

Pixi drawings and images go **inside the room** (above the furni, below the game's windows). HTML and panels go in a
DOM layer on top of everything.

`identifier` is the object's id in the client's room engine. Which furni or which habbo each one is (type, server id,
name) is not resolved yet.

### Move objects

Move, fade, hide or scale a room object **only on your screen** (nothing is sent to the server):

```js
const h = room.transformObject(id, { tiles: { x: 1 }, alpha: 0.5 });  // dx/dy in px at zoom 1, tiles: isometric delta
h.set({ dy: -10, scale: 1.2, hidden: false });   // merge
h.get(); h.clear();                              // clear: the object snaps back on the next frame
room.transformedObjects(); room.clearTransforms();
```

`dx = (x − y)·32`, `dy = (x + y)·16 − z·32` at zoom 1; offsets are multiplied by the current room zoom. It is applied every
frame to the object's current pieces (the client recycles Pixi nodes), at the start of the frame, before overlays measure
their targets, so overlays follow the moved object. In modules, `ctx.room.transformObject` is cleared on disable.
The "Mover objetos" module (Alt + drag) uses it.

### Dragging drawn objects

Makes any drawn Pixi object draggable with the mouse, pen or touch. `room.drag(node, opts)` takes any object you draw or
create (a Graphics, a Sprite, a Container) once you have added it to a layer:

```js
import { PixiLayer } from 'habbui';

const { graphics: Graphics } = room.target.classes();          // the app's classes, not your own pixi.js
const g = new Graphics().circle(0, 0, 10).fill(0xff2bd6);      // anything you draw: a Graphics, a Sprite, a Container
new PixiLayer(room.target).container.addChild(g);              // any layer on the stage works
let start;

const handle = room.drag(g, {
  onStart: () => { start = { x: g.x, y: g.y }; },
  onMove: (d) => g.position.set(start.x + d.local.dx, start.y + d.local.dy),   // d.dx/d.dy: screen px; d.local: the parent's space
  onEnd: (d) => { if (d.cancelled) g.position.set(start.x, start.y); },         // Escape or losing focus cancels
  onKey: (e) => e.key === 'ArrowLeft' ? (g.x -= 1, true) : false,               // keys while it is the active control
  cursor: 'pointer',
  onHover: (p) => { g.alpha = p ? 1 : 0.7; }, // the pointer is over it (point) or left (null)
  onWheel: (e) => { g.scale.set(g.scale.x * (e.deltaY < 0 ? 1.1 : 0.9)); }, // the wheel over it; return false to let it through to the game
});
handle.destroy();
```

The press that starts on the object is not passed on to the game; every other press is left untouched. After you press
the object it is the active control and receives keys through `onKey` until you press somewhere else or hit Escape. In
modules, `ctx.room.drag` is removed automatically when the module is disabled. `handle.hits(clientX, clientY)` tells
another tool whether a press belongs to the handle, so the two don't take the same press. `onDeactivate(reason)` tells you when it stops being the active control, so a drawn menu can close itself. `cursor` also takes a CSS cursor keyword from `DRAG_CURSORS` (such as `'pointer'` or `'text'`) or a function `(point, pressed) => keyword`; `cursor: false` leaves the cursor alone. With `onWheel`, the wheel over the object goes to your module and not to the game. Inside a module, use `ctx.ui.layer().container` instead of `new PixiLayer(...)`: it is removed with the module.

---

## UI on any Pixi v8 app (`habbui/overlay`)

Works with any site built on Pixi v8, not only Habbo. It hooks into Pixi's startup hooks (`__PIXI_APP_INIT__`), so it
must load **before** the app (`document_start`), or the app must be published on `window.__PIXI_APP__` /
`__PIXI_DEVTOOLS__`, or you can hand it over with `register(app)`.

```js
import { inject } from 'habbui/overlay';

const ui = await inject();
const panel = ui.panel({ title: 'My panel', persist: 'my-panel' });      // draggable, collapsible, remembers position
panel.body.append(ui.h('button', { class: 'pi-btn', onclick: () => ui.toast('hello') }, 'Try it'));

const player = ui.target.findByLabel('player');
ui.tag(player, 'Me');                                                    // label that follows the object
ui.anchor(myElement, player, { bounds: [0.5, 1], align: [0.5, 0] });
ui.onFrame((t) => { /* after every render */ });

const { graphics: Graphics } = ui.target.classes();                      // the APP's classes, not your own pixi.js
ui.pixi.add(new Graphics().circle(0, 0, 8).fill(0xffd23f));
```

- The DOM layer lives in a Shadow DOM, follows the canvas (scroll, resize, fullscreen) and keeps your UI's events
  (keys, wheel, clicks) from leaking to the page.
- The Pixi layer is a `Container` of the app itself, always on top. Use it if the canvas is fullscreen on its own.

---

## Modules (`habbui/modules`)

Optional. This is what Habbui Studio uses: units that can be turned on and off and that clean up everything when
turned off. See [docs/modules.md](https://github.com/denio4321/habbui/blob/main/docs/modules.md).

Multi-file or TypeScript modules: `habbui build` compiles them into the single readable `.js` file Studio installs and the Market reviews, and `habbui check` pre-flights it (`npm i -D habbui esbuild`). See [Several files or TypeScript](https://github.com/denio4321/habbui/blob/main/docs/modules.md#several-files-or-typescript-habbui-build).

Three entry points:

- `habbui/modules`: the full manager. Users can install modules from a file, URL or pasted code, which are evaluated
  with `new Function` (nothing changes for existing code).
- `habbui/modules/core`: the same manager **without** evaluating text. Use it where remote code is not allowed (the
  Chrome Web Store build of Studio). Third-party modules arrive through the `globalThis.__habbuiQueue` queue
  (`{ id, factory }`, drained at `start()` and processed on every push) and storage and updates are delegated to a
  `ModuleHost` passed as `modules.start({ host })`. With a host the manager never evaluates text and file watching is off.
- `habbui/modules/eval`: the only place that calls `new Function` (`evaluate`, `enableEval`). `habbui/modules` already
  enables it; with `core` you can call `enableEval()` yourself.

## Support the project

Free and open source. If you find it useful: [ko-fi.com/denio4321](https://ko-fi.com/denio4321).

## License

MIT
