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

> Studio installs **one classic-script `.js` file** (see below): a top-level `import`/`export` in it is a syntax error.
> The `import`/`export` form above is what you write in a project and what `habbui build` takes as input, or what
> you register yourself with `modules.register` (see [Registering](#registering)).

## The context

| | |
| --- | --- |
| `ctx.ext` | An already connected `Extension` (G-Node API), with Studio's name table. |
| `ctx.room` | `objects()`, `object(id)`, `overlay()`, `renderOnObject()`, `renderOnSprite()`, `onFrame()`, `drag()`. `ctx.room.raw` is the full `HabboRoom`. |
| `ctx.ui` | `panel()` (remembers its position per module), `toast()`, `h()`, `layer()` (a Pixi layer above the game, removed on disable; `raise()` brings it to the front). `ctx.ui.raw` is the full injection. |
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

## Several files or TypeScript: `habbui build`

If your module outgrows one file, or you prefer TypeScript, write it as a normal project and let `habbui build` compile it
into **one readable `.js` file**: the one Studio installs and the Habbui Market reviews.

```sh
npm i -D habbui esbuild
```

```ts
// src/index.ts
import type { ModuleDefinition } from 'habbui/modules';
import { HDirection, HPacket } from 'habbui';
import { distancia } from './util';

export default {
  id: 'mi-modulo',
  name: 'Mi módulo',
  version: '1.0.0',
  network: ['api.example.com'],
  setup(ctx) { /* ctx is typed through `satisfies` */ },
} satisfies ModuleDefinition;
```

```sh
npx habbui build src/index.ts            # writes dist/mi-modulo.js (or choose it with -o file.js)
npx habbui check dist/mi-modulo.js       # checks any single-file module (also hand-written ones)
```

**We recommend building with `habbui build` (or at least running `habbui check`) before uploading to the Market**, because
it produces the single readable file the review needs and catches the problems that block an upload.

Two entry styles are accepted: a **default export** of the definition object (preferred; the tool adds
`Habbui.modules.register(…)`), or no default export, with the entry calling `Habbui.modules.register({ … })` itself.
The definition has to be an object literal (no `defineModule()`-style wrapper) and `id`, `name` and `version` plain string
literals: Studio and the Market read them without running code.

The output is plain, unminified JavaScript: a header comment with `id`, `name` and `version` (so a helper file with its own
`id:` can't be read by mistake), each source file under a `// path/to/file.ts` marker, imports from `habbui` turned into
`const { HPacket } = Habbui;`, and `Habbui.modules.register(…)` at the end. Other packages are bundled in; `habbui build`
stops with an error if one can't be (and for `pixi.js` or Node modules). `habbui check` reports what the Market blocks
(lines over 1000 characters, minified or obfuscated code, `eval`/`new Function`, a leftover `import`/`export`, a second
`network:`, more than 512 KiB…) and warns about invisible characters; `habbui build` runs it for you (`--no-check` skips it).
Ordinary comments, including JSDoc, are dropped from the built file (esbuild only keeps `/*! … */`, `@license` and `@preserve` comments), so write the comments a reviewer should see as `/*! … */`. The Market's own review has the last word. esbuild is an optional peer dependency: the SDK has no runtime dependencies.

## Sessions (`ctx.net.authorize`)

When a module signs in to a website through `ctx.net.authorize`, Studio keeps the token in its vault. If the sign-in fails, the `NetError` (`net-auth-failed`) carries a short `detail` with the reason; use it to diagnose, never to branch.

For site owners: some Chromium builds (Ungoogled Chromium) return to `https://<extension-id>.ch40m1umapp.qjz9zk/…` instead of `https://<extension-id>.chromiumapp.org/…`, so a site that validates `redirect_uri` should accept both for its trusted extension ids.

## Checking what the SDK supports

Functions are detected with `typeof` (`ctx.room.drag`, `ctx.ui.layer`). New options of existing functions (drag `cursor` keywords, `onHover`, `onWheel`, `onDeactivate`, `gameHover`, overlay `redraw: 'manual'`) are ignored by older versions, so compare `Habbui.VERSION` (0.4.3 or later; versions before 0.4.3 report `'0.1.0'`). Compare numerically, not as strings (`'0.10.0' < '0.4.3'` as text):

```js
const [maj, min, pat] = Habbui.VERSION.split('.').map(Number);
const hasHover = maj > 0 || min > 4 || (min === 4 && pat >= 3);
```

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
