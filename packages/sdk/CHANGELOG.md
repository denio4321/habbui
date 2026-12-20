# Changelog

## 0.4.4

- A control being dragged no longer jumps back for an instant to where the drag began.
- Hover over a drawn control no longer drops while the mouse is still.
- While the mouse is over a drawn control (or dragging it), the room no longer reacts to the mouse underneath: no floor cursor, highlights or name tags show through the control. It returns as soon as the pointer leaves. New `gameHover: 'hide' | 'pass'` drag handle option (default `'hide'`); `'pass'` keeps the previous behaviour for that control. Touch, pen, clicks, the wheel and keys are unaffected.

## 0.4.3

- While a drawn control is dragged with the mouse, the game's hover (floor cursor, highlights) now follows the pointer instead of staying behind where the press began.
- Packet names for the running build now win over a `packetNames` table written for another build: once they load, an entry whose name is known under a different id is ignored (your own aliases stay, and before they load `packetNames` works as before). New `packetStructures` option (`[{ direction, name, structure }]`) to give structures by name, without ids. The hub's latency reading now finds the ping exchange by name too, so it keeps working when a new client build renumbers the packets.
- New `redraw: 'manual'` option value for `draw` overlays: draws the first time and again only after `overlay.redraw()` or `overlay.follow()`, never because the target's size changed (useful for a tag over an avatar, whose box changes with every animation frame). Older versions treat an unknown value as `'once'`.
- Redrawing or destroying an overlay, and destroying a `PixiLayer`, now release the graphics they drew (previously each redraw left its GraphicsContext behind); shared contexts and textures are left alone.
- Reading the room (`objects()`, `object()`, `sprites()` and every overlay's target lookup) is much cheaper per frame. `bounds` on a `RoomSprite` / `RoomObjectView` is now a getter on the prototype, so it reads the same but is no longer copied by spread, `Object.keys` or `JSON.stringify`.
- Fixed: keys typed into a text field inside a shadow root (such as Habbui's own DOM layer) are no longer taken by an active drag handle; Escape reaches the field.
- Fixed: a module that focuses one of its fields from `onStart` keeps that focus.
- New `onDeactivate(reason)` option for drag handles: called when the handle stops being the active control (Escape, a press elsewhere, the window losing focus, the object hidden or disabled). Returning `false` on Escape keeps it active. Not called on destroy.
- Several `PixiLayer` instances kept on top of the same stage no longer swap places on every frame (each swap made Pixi rebuild the scene's render instructions). Layers keep their creation order.
- Drag handles: `cursor` now also accepts a CSS cursor keyword from `DRAG_CURSORS` (such as `'pointer'` or `'text'`) or a function `(point, pressed) => keyword`; other values are ignored. `cursor: false` is now respected while dragging too.
- New `onHover(point | null)` option: the pointer moves over the topmost handle, or leaves it.
- New `onWheel(event, point)` option: the wheel over the topmost handle that has it goes to the module and not to the game, unless it returns `false`.
- When drag handles overlap, the one drawn on top now takes the press (it was the one registered last).
- New `ctx.ui.layer()`: a Pixi container above the game for the module's drawn UI, with `raise()`; removed when the module is disabled.
- `VERSION` (and `Habbui.VERSION`) now reports the SDK's package version; it always said `'0.1.0'` before.

## 0.4.2

- New `habbui` command (`bin`): `habbui build <entry> [-o file.js] [--no-check]` compiles a multi-file or TypeScript module project
  into ONE readable classic-script `.js` file that Habbui Studio installs and the Habbui Market accepts for review. It bundles
  with esbuild, turns `import { … } from 'habbui'` into `const { … } = Habbui;`, writes the default-exported definition as an object literal inside a
  top-level `Habbui.modules.register({ … })` call (the Market only reads `name` and `description` from a literal written there;
  it falls back to `register(def)` when the object is used elsewhere) and prepends a header with `id`/`name`/`version` so the static reader never picks a literal from a
  helper file. `habbui check <file.js>` pre-flights any single-file module against the Market shape rules.
- esbuild is an optional peer dependency (`>=0.21.0`); the SDK still has no runtime dependencies. The command tells you to run
  `npm i -D esbuild` when it is missing.
- New subpaths: `habbui/build` (`buildModule`, Node only) and `habbui/modules/check` (`checkModule`, pure
  checks, `assembleModule`). Neither is part of any browser entry or of Studio.
- Docs: modules guide section on writing a module in several files or TypeScript (en, es, pt).
- `NetError.detail` (optional, read-only string): a short sanitized diagnostic reason, set by Studio on `net-auth-failed`. Modules must not branch on it. Values: `state-expired`, `bad-redirect`, `state-mismatch`, `provider-error`, `bad-token-type`, `no-token`, `nonstandard-redirect-domain`, or `chrome: <sanitized message>`. It never contains the token, the `state` or any URL.
- New `HabboRoom.avatars()`, `avatar(id)` and `avatarsStatus()`, and the same on `ctx.room`: the room's avatars with their room index and, when available, name and figure.
- New `HabboRoom.drag(node, opts)` and `ctx.room.drag`, plus `DragHub` in `habbui/overlay`: make a drawn Pixi object draggable with `onStart`/`onMove`/`onEnd` (global and room-space deltas, cancel on Escape or blur) and optional `onKey` while it is the active control. A press the handle takes does not reach the game; every other press is left untouched. The handle is removed when the module is disabled.

## 0.4.1

- Habbo client build 126 no longer publishes `globalThis.__habboAirLauncher` and its Pixi devtools hooks are empty. Habbui now
  finds the client with an early tap on `Object.defineProperty`: the Pixi `Application` (when its `ticker`/`resizeTo` plugins are
  defined, or on its first `render()`) and the `HabboAir` root instance (by wrapping `initialize`). `inject`/`waitForPixi` and
  `HabboRoom.attach` work again; the legacy global and the `__PIXI_*` hooks are still used when present.
- `HabboClientBridge` works again on builds 125+. It now reads the traffic at the WebSocket and through the client's own
  encoder instead of inspecting the client, so it needs `habbui/early` (`installEarlyCapture()` at `document_start`); without
  it `attach` rejects with an explicit message. Packet names come from Sulek. Behaviour changes: a blocked outgoing packet makes
  the client's `send` return `true`, and `sendToClient` is processed by the client before it returns (or right after the
  current batch when called from inside an incoming handler).
- New `habbui/early` subpath: `installEarlyCapture()` installs the tap, the registry and the client capture. It has no side
  effects when evaluated and must run at `document_start`, before the client bundle. Importing the main entry or
  `habbui/client` never wraps a builtin on its own: they only subscribe when the tap is already installed.
- New helpers `clientRootOf`, `flashStageOf` and `pixiAppOf` (exported from `habbui/client`).
- `waitForPixi` timeout message says so when habbui loaded too late.

## 0.4.0

- New `ModuleDefinition.network` (literal list of lowercase hostnames, max 20) and `ctx.net`: `fetch(url, init)`, plus
  `authorize`, `secret` and `forget` for per-module sessions kept by the host. Only declared hosts are reachable (`net-host`
  otherwise); an HTTP error status resolves with `ok: false`, only network and policy failures reject with `NetError`
  (`code`: `net-unavailable`, `forbidden`, `net-host`, `net-url`, `net-method`, `net-header`, `net-body`, `net-too-large`,
  `net-timeout`, `net-redirect`, `net-failed`, `rate-limited`, `net-busy`, `net-cancelled`, `stale`, `net-no-secret`,
  `net-auth-busy`, `net-auth-cancelled`, `net-auth-failed`). A secret value never reaches the page: `secret` only reports
  `{ present, expiresAt }` and `fetch(..., { auth: true })` lets the host attach the token.
- New `QueueItem.net` (`{ claim(): NetBackend }`): claimed once, as soon as the item reaches the queue. `burnQueue` now
  claims `net` as well as `storage`. With a host and no backend, `ctx.net` rejects `net-unavailable`; it never falls back to
  the page's `fetch`.
- Without a host (userscripts, other extensions, the playground) `ctx.net.fetch` uses the page's `fetch` (no credentials, no
  redirects, 2 MiB cap), subject to the page's CSP and CORS, so it generally fails on habbo.* pages. `authorize`, `secret`,
  `forget` and `auth: true` reject `net-unavailable` there.
- New `peekNetwork`, `isNetworkHost` and `NETWORK_MAX` in `habbui/modules/peek` (no dependencies), to read the declaration
  from source without running it. New exports `ModuleNet`, `NetError`, `normalizeNetRequest` and the `Net*` types.

## 0.3.0

- `ctx.storage` with a host (Habbui Studio 0.3.0) now lives in the extension's storage, separate per module, instead of the
  page's `localStorage`. The module API is unchanged: `get` is still synchronous (the module's store is preloaded before
  `setup`) and `set` returns nothing (writes are coalesced and saved asynchronously, flushed on `pagehide`).
- New `QueueItem.storage` (`{ claim(): StorageBackend }`): the SDK claims it once, as soon as the item reaches the queue.
  New exports `ModuleStorage`, `localStorageStorage`, `StorageBackend`, `StorageApi` (`habbui/modules/core`).
- Fail-closed: if the preload fails or takes more than 5 s, the module does not start and shows an error; there is never a
  fallback to `localStorage` when a backend exists.
- Settings saved by older versions under `habbui:<id>:*` are migrated to the extension on the first run and removed from
  `localStorage` only once the extension has accepted them.
- Without a host (userscripts, other extensions, the playground), built-in modules and modules whose queue item has no
  `storage`: unchanged, page `localStorage` with the `habbui:<id>:` prefix.

## 0.2.0

- Studio menu is now a draggable hub (header drag with mouse/touch, arrow keys 16/64 px, double-click or "Recolocar" to reset,
  clamped to the viewport, position remembered per origin) with tabs (Resumen, Módulos, Catálogo, Instalar), collapsible
  sections, a user-scripts status chip and footer links. Resumen shows live connection info: packets and bytes per second
  (in/out, last 60 s, SVG), session totals, names loaded and latency measured from the client's ping exchange (2103 / 636).
  New options `version`, `builtinIds`, `stats` (`StatsSource`), new `openModule()`, `StatsCollector`, `createViewGate`.
- Menu sections only redraw when what they show changes, so clicks no longer get lost when `change` events burst.
- New subpaths: `habbui/modules/core` (the module manager without evaluating text), `habbui/modules/eval` (`evaluate`,
  `enableEval`: the only `new Function`) and `habbui/modules/peek` (`peekModule`, no dependencies). `habbui/modules` is
  unchanged for consumers: core plus eval, enabled.
- `ManagerOptions.host?: ModuleHost` (`install`, `uninstall`, `list`, `checkUpdates`, `applyUpdate`, `status`, optional
  `openSettings` and `onChange`). With a host the manager never evaluates text, delegates storage and updates to it,
  disables file watching, shows a notice when user scripts are off and offers to migrate modules saved by older
  versions in `localStorage['habbui:installed']` (the key is deleted once the host has them all).
- Module queue `globalThis.__habbuiQueue` (`{ id, factory, fresh? }`): drained at `start()` and processed on every
  push, so it does not matter whether the module script or the manager runs first. New `ModuleManager.runFactory()`,
  `attach()`, `useEvaluator()` and the helpers `runModuleFactory`, `bindQueue`, `selectMigratable`.
- `install()` now returns `Promise<ModuleDefinition | undefined>` (`undefined` with a host: the module arrives through
  the queue once the user accepts the review).
- Saving a module's on/off state keeps the state of modules that are not registered yet (they may still be arriving).
- `HabboRoom.transformObject(id, { dx, dy, tiles, alpha, hidden, scale })` (+ `transformedObjects()`, `clearTransforms()`,
  `ctx.room.transformObject` in modules): client-side visual move/fade/hide/scale of room objects, applied each frame
  before overlays.
- Studio menu: fixed header and a single scroll area, so the install review and its buttons are never clipped.
- Install flow: three entry buttons (file, URL, paste), drag-and-drop of a `.js` file onto the menu, a review that
  replaces the form in place (name, id and version read with a regex, never evaluated before consent), toasts for
  success and errors, and a highlight on the new row. Updating a module from the same origin, or installing from the
  official catalog, needs no checkbox.
- Updates: installed records now carry `kind` (`url` | `file` | `paste` | `catalog`), `url` and `hash` (old records still
  load). `checkUpdates()` / `applyUpdate()` / `hasUpdate()` compare the source of URL installs (`cache: 'no-store'`,
  at most every 10 minutes); the row shows an "Actualizar" pill.
- File watching: `watchFile()` / `resumeWatch()` / `unwatchFile()` keep a `FileSystemFileHandle` in IndexedDB and
  hot-reload the module when the file is saved.
- Official catalog: `catalog()` loads `https://habbui.deniolabs.dev/modules/index.json` (option `catalogUrl`).
- `install(source, origin, meta?)` takes an optional third argument; new `mountMenu()` renders the menu without the
  game (used by `playground/menu`).

## 0.1.1

- `HEntityUpdate` reads the integer the HTML5 client sends between the orientation and the status (checked against a
  real `UserUpdate` from build 114). In 0.1.0 it failed to parse.
- Performance: `HabboRoom` computes the scene once per frame, looks objects up by id without walking the room, and
  only computes the boxes that are read. In a room with 348 objects, locating all of them goes from 190 ms to 1.4 ms
  per frame.
- Performance: overlays and anchors only write to the DOM or to Pixi when something changes; scale and zoom are
  computed once per frame; the bridge copies each incoming packet only once.
- The packet log computes `string`, `expression` and `structure` only when they are read.
- New `interactive` option on room overlays. By default they are visual only (clicks go through to the game and their
  text can't be selected), except for panels.
- `ModuleManager`: menu with a button on the left edge and Alt+H; `setMenuOpen()`, `setHidden()` (hide panels; pinned
  ones stay), `install()` / `uninstall()` / `installed()` / `evaluate()` for JS modules, `unregister()`.
  `register()` with an existing id replaces the module (hot reload).
- Panels: pin (`pinnable`, `pin()`), the last one touched comes to the front, animated collapse, SVG icons, color and
  motion tokens (respects `prefers-reduced-motion`), no `backdrop-filter`.
- New `{ label }` overlay content: a text label drawn with Pixi inside the room, so it stays under Habbo's windows and
  Habbui's panels. `overlay.setLabel()` changes its text.
- New `layer` option (`'room'` | `'dom'`). HTML overlays now sit under Habbui's panels.
- Module menu: search, filters (all, enabled, installed), an enabled count and "turn all off". Installing code shows a
  clear warning and needs an explicit confirmation.
- Packet names from Sulek by client version, like G-Earth (`remotePacketInfo`, `loadSulekPacketInfo()`,
  `Extension.packetName()`), cached in `localStorage`. Studio fetches them from its service worker (Sulek has no CORS)
  and the packet logger shows the name and filters by it.
- `h()` assigns `innerHTML` and `textContent` as properties.

## 0.1.0

First release.

- habbui/overlay: UI on top of any Pixi v8 app (DOM layer in a Shadow DOM, Pixi layer, panels, anchored labels).
- habbui/protocol: HPacket, HMessage, HDirection, PacketInfoManager, HEntity, HEntityUpdate with the G-Node API;
  G-Earth expressions and text format.
- habbui/client: connection to the Habbo HTML5 client (intercept, block, modify, inject), G-Node-compatible
  Extension, packet log with exact structure, HabboRoom with overlays on room objects.
- habbui/modules: modules that can be turned on and off with automatic cleanup.
- Fixed relative to gnode-api: HEntity.appendToPacket dropped the last integer of habbos.
