# Creating extensions

English · [Español](extensions.es.md) · [Português](extensions.pt.md)

There are three ways to ship something built with Habbui. Pick by who runs it and how much you want to maintain:

| | What you ship | Good for |
| --- | --- | --- |
| [Studio module](#1-a-studio-module) | One `.js` file | Most tools. Users install it from the Studio menu; enable, disable and cleanup come for free. |
| [Your own Chrome extension](#2-your-own-chrome-extension) | A folder with `manifest.json` | A standalone product with its own name, icon and settings, without Studio. |
| [Injected script](#3-userscripts-and-the-desktop-client) | A script | Userscript managers, the browser console, or the desktop (Electron) client. |

All three use the same SDK, so code moves between them with small changes.

## Where your code runs

The hotel page loads the game inside an iframe at `/client/...`. The game's objects live in that frame's **main
world**, so your code has to run there too:

- In a Chrome extension: `"world": "MAIN"` and `"all_frames": true` in the content script.
- Skip every other frame: `if (!location.pathname.startsWith('/client/')) return;`
- Load at `document_start`: since build 126 the client no longer publishes `__habboAirLauncher`, and Habbui finds the
  Pixi `Application` and `HabboAir` with an early `Object.defineProperty` tap (`habbui/early`, `installEarlyCapture()`).
  The same goes for other Pixi v8 apps, so the overlay can catch the app as it starts.

Things that change with every client build:

- **Packet headers.** Intercepting by header id always works; intercepting by name needs a name table (see
  [Packet names](#packet-names)).
- **Internal names** of the client (`_r1a2b…`). Habbui doesn't depend on them, and your extension shouldn't either:
  use the SDK instead of reaching into the client.

## 1. A Studio module

> [!WARNING]
> **Module code is dangerous if you don't know where it comes from.** It runs inside the game with your session open:
> it can read your private messages, talk, trade or spend credits as you, and send your data to another site. Nobody
> reviews modules. Only install code you have read or whose author you trust, and never paste code because someone in
> the game asked you to. Studio shows this warning and asks for confirmation before installing.

A module is a plain script that calls `Habbui.modules.register()`. Everything it creates through `ctx`
(interceptors, panels, overlays, per-frame loops) is undone when the user turns it off.

```js
// latency.js
Habbui.modules.register({
  id: 'latency',              // stable: used to remember whether it's enabled
  name: 'Latency',
  description: 'Round-trip time to the server.',
  version: '1.0.0',
  author: 'you',

  setup(ctx) {
    const label = ctx.ui.h('div', { class: 'pi-mono' }, '…');
    ctx.ui.panel({ title: 'Latency', width: 160 }).body.append(label);

    const sent = new Map();
    ctx.ext.interceptByHeaderId(Habbui.HDirection.TOSERVER, 2103, (m) => {
      sent.set(m.getPacket().readInteger(), performance.now());
    });
    ctx.ext.interceptByHeaderId(Habbui.HDirection.TOCLIENT, 636, (m) => {
      const t = sent.get(m.getPacket().readInteger());
      if (t) label.textContent = `${Math.round(performance.now() - t)} ms`;
    });

    const timer = setInterval(() => sent.clear(), 60_000);
    return () => clearInterval(timer);   // or ctx.onCleanup(...)
  },
});
```

To try it: open the Studio menu (the button on the left edge, or **Alt+H**) → **Install module** → pick the file,
paste the code or give an `https://` URL. Studio shows where it comes from and its first lines before running it.

What `ctx` gives you:

| | |
| --- | --- |
| `ctx.ext` | A connected `Extension` (G-Node API) with Studio's packet names. |
| `ctx.room` | `objects()`, `object(id)`, `overlay()`, `renderOnObject()`, `renderOnSprite()`, `onFrame()`. |
| `ctx.ui` | `panel()`, `toast()`, `h()`, `layer()`. Panels remember position and size, can be pinned, and their ✕ turns the module off. |
| `ctx.storage` | `get(key, fallback)` / `set(key, value)`, per module; in the extension with Studio, in the page's `localStorage` (not private) without it ([see](modules.md#isolation-and-secrets)). |
| `ctx.log(...)` | Console output prefixed with the module name. |
| `ctx.onCleanup(fn)` | Runs when the module is turned off. |

If `setup` throws, the module stays off and the error shows in the menu. More detail, including TypeScript modules
built into Studio: [modules.md](modules.md).

## 2. Your own Chrome extension

Start from [`examples/extension-template`](../examples/extension-template). It's three files:

```
manifest.json
habbui.iife.js      copied from node_modules/habbui/dist/ (or packages/sdk/dist/ in this repo)
content.js          your code
```

```json
{
  "manifest_version": 3,
  "name": "My Habbo extension",
  "version": "0.1.0",
  "content_scripts": [{
    "matches": ["https://www.habbo.fi/*"],
    "js": ["habbui.iife.js", "content.js"],
    "run_at": "document_idle",
    "world": "MAIN",
    "all_frames": true
  }]
}
```

```js
// content.js
(async () => {
  if (!location.pathname.startsWith('/client/')) return;
  const { Extension, HDirection, HPacket, HabboRoom, inject, h } = Habbui;

  // Packets
  const ext = new Extension({ name: 'my-extension', description: '', version: '0.1.0', author: 'you' });
  ext.interceptByHeaderId(HDirection.TOCLIENT, 2899, (msg) => {   // Chat (build 114)
    const p = msg.getPacket();
    const index = p.readInteger();
    const text = p.readString('utf8');
    if (text.includes('spoiler')) msg.blocked = true;
  });
  await ext.run();

  // UI on top of the game
  const ui = await inject();
  const panel = ui.panel({ title: 'My extension', persist: 'my-extension', closable: true });
  panel.body.append(h('button', { class: 'pi-btn', onclick: () => ext.sendToServer(new HPacket('{h:2777}{i:1}')) }, 'Wave'));

  // Overlays on room objects
  const room = await HabboRoom.attach();
  room.onFrame((objects) => { /* runs before every frame */ });
})();
```

Load it with `chrome://extensions` → **Developer mode** → **Load unpacked** → your folder, then enter the hotel with
**Play in browser**. After a change: ↻ on the extension card and reload the game.

### With a bundler

If you prefer TypeScript and `import`s, install the package and bundle to a single IIFE file:

```bash
npm install habbui
npx esbuild src/content.ts --bundle --format=iife --outfile=dist/content.js
```

```ts
import { Extension, HDirection, HabboRoom, inject } from 'habbui';
```

Import only what you use (`habbui/protocol`, `habbui/client`, `habbui/overlay`) to keep the bundle small.
`habbui/protocol` also runs in Node, which is handy for unit tests of your packet parsing.

### Turning a G-Node extension into one

Change `import … from 'gnode-api'` to `import … from 'habbui'`, pass a `packetNames` table if you intercept by name,
and drop the G-Earth connection code: `ext.run()` attaches to the client directly. `ext.dispose()` detaches it.

## 3. Userscripts and the desktop client

Same code as `content.js`, loaded after the IIFE build:

- **Userscript managers**: `@match https://www.habbo.fi/client/*`, `@run-at document-idle`, `@grant none` (so it
  runs in the page), and `@require https://cdn.jsdelivr.net/npm/habbui@0.1/dist/habbui.iife.min.js`.
- **Console**: open DevTools, pick the `/client/...` frame in the context selector, paste the IIFE and then your code.
- **Desktop client**: it's an Electron app that runs the same client. Add both scripts to the page it loads. Keep a
  copy of the original files: an update replaces them.

## Packet names

The client only knows numeric headers. To intercept by name, give the `Extension` a table:

```js
const ext = new Extension(info, {
  packetNames: [
    { direction: 'in', id: 2899, name: 'Chat' },
    { direction: 'out', id: 2385, name: 'Chat' },
  ],
});
ext.interceptByNameOrHash(HDirection.TOCLIENT, 'Chat', (msg) => { /* … */ });
```

Studio modules get Studio's table already. To find a header yourself, turn on the **Packet logger**, do the thing in
game and watch what goes past. Headers change with every client build, so keep them in one place.

## Being a good neighbour

- Overlays are visual by default (`interactive: false`): clicks go through to the game. Only make something
  interactive when it needs the mouse.
- Do work once per frame at most. `room.onFrame` gives you the objects already computed; don't walk the scene
  yourself.
- Clean up: `ext.dispose()`, `overlay.destroy()`, `panel.destroy()`. Studio modules do this for you.
- Ask before sending packets for the user. Injected packets are indistinguishable from the user's own.

## Publishing

- **Studio module**: host the `.js` anywhere over `https://` (a GitHub release, a gist's raw URL) and share the link.
- **Chrome extension**: zip the folder for the Chrome Web Store, or share it for **Load unpacked**.
- Say clearly what your extension sends and reads. Habbo's terms don't allow tools that modify the client; users run
  them at their own risk.
