# Writing modules

English · [Español](modules.es.md) · [Português](modules.pt.md)

A module is a unit the user turns on and off in Habbui Studio. Everything it creates through its context
(interceptors, panels, overlays, per-frame loops) **is undone automatically when it is turned off**: you don't write
the cleanup by hand.

If you only want an extension of your own, you don't need modules: use the SDK directly (see
`examples/extension-template`, and [Creating extensions](extensions.md)).

```ts
import { HDirection } from 'habbui';
import type { ModuleDefinition } from 'habbui/modules';

export const latency: ModuleDefinition = {
  id: 'latency',                  // stable: used to remember whether it's enabled
  name: 'Latency',
  description: 'Shows the ping to the server.',
  version: '1.0.0',
  author: 'me',
  enabledByDefault: false,

  setup(ctx) {
    const label = ctx.ui.h('div', null, '…');
    ctx.ui.panel({ title: 'Latency', width: 160 }).body.append(label);

    const sent = new Map<number, number>();
    ctx.ext.interceptByHeaderId(HDirection.TOSERVER, 2103, (m) => { sent.set(m.getPacket().readInteger(), performance.now()); });
    ctx.ext.interceptByHeaderId(HDirection.TOCLIENT, 636, (m) => {
      const t = sent.get(m.getPacket().readInteger());
      if (t) label.textContent = `${Math.round(performance.now() - t)} ms`;
    });

    // If you need to clean up something of your own:
    const timer = setInterval(() => {}, 1000);
    ctx.onCleanup(() => clearInterval(timer));   // or `return () => clearInterval(timer)`
  },
};
```

## The context

| | |
| --- | --- |
| `ctx.ext` | An already connected `Extension` (G-Node API), with Studio's name table. |
| `ctx.room` | `objects()`, `object(id)`, `overlay()`, `renderOnObject()`, `renderOnSprite()`, `onFrame()`. `ctx.room.raw` is the full `HabboRoom`. |
| `ctx.ui` | `panel()` (remembers its position per module), `toast()`, `h()`. `ctx.ui.raw` is the full injection. |
| `ctx.storage` | `get(key, fallback)` / `set(key, value)`, separate per module; with Studio it lives in the extension, without Studio it is not private (see below). |
| `ctx.log(...)` | Console output prefixed with the module name. |
| `ctx.onCleanup(fn)` | Called when the module is turned off. |

If `setup` throws, the module is left turned off and the error shows in the Studio panel.

## Isolation and secrets

Modules are **not isolated** from each other. Studio runs them in the same JavaScript context as the Habbo page, because
they need direct access to the client.

- With Studio, `ctx.storage` lives in the extension's storage, separate per module and behind a capability that only that
  module's script carries: reading the page's `localStorage` no longer reveals it to the page, an XSS, other extensions or
  other modules, and it is deleted when the module is uninstalled. Without Studio (the SDK in a userscript or another
  extension) the data stays in the page's `localStorage` under the `habbui:<id>:` prefix, which protects nothing.
- A module can replace global or SDK functions and intercept what other modules do.
- Do not keep passwords, API tokens or anything another installed module should not read in `ctx.storage`.

What is still not protected, even under Studio: code in the same page context (a malicious module, an XSS or an extension
in the MAIN world) that actively hooks the SDK, `chrome.runtime.sendMessage` or the module itself can intercept the data
while the module uses it. The settings of the built-in modules (packet-logger, packet-injector) and panel positions
still live in `localStorage`. The real protection is installing only reviewed or trusted modules.

## Installing a module in Studio without building anything

> [!WARNING]
> **Module code is dangerous if you don't know where it comes from.** It runs inside the game with your session open:
> it can read your private messages, talk, trade or spend credits as you, and send your data to another site. Nobody
> reviews modules. Only install code you have read or whose author you trust, and never paste code because someone in
> the game asked you to. Studio shows this warning and asks for confirmation before installing.

A module can be a single `.js` file that calls `Habbui.modules.register(...)`:

```js
// latency.js
Habbui.modules.register({
  id: 'latency',
  name: 'Latency',
  description: 'Shows the ping to the server.',
  version: '1.0.0',
  setup(ctx) {
    const label = ctx.ui.h('div', null, '…');
    ctx.ui.panel({ title: 'Latency', width: 160 }).body.append(label);
    // …
  },
});
```

In the Studio menu (the button on the left edge, or Alt+H) → **Install module** ("Instalar módulo"): from a `.js`
file, by pasting the code, or from an `https://` URL. Before running it, Studio shows where it comes from, its size
and its first lines, and asks for confirmation: the code runs inside the game with access to the account. Installed
modules are saved and loaded automatically; each one has its own switch and a **Remove** ("Quitar") button.

**Chrome Web Store version.** There, third-party modules run as Chrome user scripts, so turn on **Allow User Scripts**
("Permitir secuencias de comandos del usuario" in a Spanish Chrome, "Permitir scripts de usuário" in Brazilian Portuguese) in the extension's details (the menu shows an **Activar** button that opens that page).
The review is a separate extension window with the **complete** code, the origin, the warning and the checkbox, and
nothing is registered until you accept there; the module code is declared with a literal `id: '…'` that Studio reads
before running anything. In the GitHub ZIP / unpacked build and the playground, the review stays inside the game and the
code is evaluated, as before. Modules from the previous version (stored in the game page) are offered for migration
("Tienes N módulos de la versión anterior").

Faster ways in: drop a `.js` file anywhere on the menu to go straight to the review, or pick one of the three buttons
(file, URL, paste). Updating an installed module from the same origin needs one click and no checkbox. Modules installed
from a URL are checked for changes when the menu opens (at most every 10 minutes) and get an **Actualizar** pill. For a
module installed from a file, **Vigilar archivo** (Chromium, File System Access API) reloads it every time you save the
file: the developer loop. After reloading the page, press **Reanudar vigilancia** to grant access again. The
**Catálogo** list at the bottom installs the demos from the Habbui catalog with a single button.

`module.exports = { id, name, setup }` also works.

## Module panels

Panels created with `ctx.ui.panel()` come with:

- **Pin**: a pinned panel stays visible even when the others are hidden from the menu.
- **✕**: turns the whole module off (the same as its switch in the menu).
- The last panel you touch comes to the front. They can be dragged, collapsed and resized, and they remember
  position, size, collapsed state and whether they are pinned.

## Registering

In Studio, add the module to the list in `packages/studio/src/content.ts`. Outside Studio:

```ts
import { modules } from 'habbui/modules';
modules.register(latency);
await modules.start({ title: 'My modules' });   // opens the manager and starts the enabled ones
```
