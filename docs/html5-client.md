# The HTML5 client from the inside

English · [Español](html5-client.es.md) · [Português](html5-client.pt.md)

Notes on how Habbo's "classic-js" client is built and how Habbui hooks into it. Measured on the `113_classic-js`
(Electron) and `114_classic-js` (web) builds, November 2026.

## What it is

It is not a new client: it is **the same old AIR/Flash client transpiled to JavaScript**. The manifest declares
`protocol: "FLASH32"` and the modules are the classic ones (`habbo-room-ui-com`, `habbo-catalog-com`…, packaged as
`.hab`). A custom runtime emulates Flash's display list and draws with **Pixi v8** (WebGL or WebGPU).

- **Web**: habbo.fi → *Play in browser* → `/hotel`, which loads the client in a same-origin iframe
  `/client/v2/…` with `HabboAirLauncher.browser.js`.
- **Electron**: the launcher downloads `classic-electron/…/native-release.json`, a `HabboClassicWin.zip` host and the
  client's `app.asar`, and checks their SHA-256 on download.

## Entry points

- Until build 122, `globalThis.__habboAirLauncher = { application, stage, habboAir }` inside the iframe. It no longer exists since build 126 (and Pixi's devtools hooks are empty). Habbui finds the Pixi `Application` and the `HabboAir` root with an early `Object.defineProperty` tap at `document_start` (`habbui/early`).
- Pixi v8 calls `globalThis.__PIXI_APP_INIT__` / `__PIXI_RENDERER_INIT__` on startup.

## Obfuscation

Internal members are renamed to `_r<hash>` and classes to `_i<hash>`, and **the hashes change with every build**
(the same field was `_r2e493d27a755f3` in 113 and `_rce0a6080df501d` in 114). Habbui never uses those names.
It relies on:

- **Public names that survive**: `send`, `sendUnencrypted`, `processReceivedData`, `setEncryption`,
  `encode`, `getMessageArray`, `parse`, `flush`, `parserClass`, `connection`, `identifier`, `tag`, `children`,
  `name`, `writeBytes`, `flush`, `toUint8Array`, `_id`, `_data`…
- **The shape of the code**: the source of a public method is read (`Function.prototype.toString`) and the obfuscated
  name of the field it uses is extracted with regular expressions. For example, in `send()`:
  `this.<codec>.encode(id, msg.getMessageArray())` and `this.<cipher>.<method>(t), this.<socket>.writeBytes(t)`.
- **Error strings**: the message registry is found by looking for the method that throws
  `"Unknown message event class"`.

## Network

- `WebSocket` to `wss://game-fi.habbo.com:30001/websocket`, subprotocol `habbo-classic`, binary.
- Classic format: `[int32 length][int16 header][data]`, big-endian. Strings are `uint16`-prefixed UTF-8.
- **Server → client in the clear. Client → server encrypted with RC4** (implemented in JS, after a Diffie-Hellman
  exchange).
- `ClientHello` sends `[releaseId, "FLASH32", platform, …]`, e.g. `114_classic-js-a1a5852f502f`.

## How Habbui hooks packets

The connection is a client object; Habbui patches two methods on that instance (not on the prototype):

- **`processReceivedData()`**: when it is called, the connection's input buffer holds the decrypted bytes from
  position 0. Habbui splits them into packets, runs them through the interceptors and rewrites the buffer if anything
  changed.
- **`send(composer)`**: Habbui encodes the same way the client does (`codec.encode(id, getMessageArray())`) to see the
  bytes in the clear. If an extension modifies them, Habbui encrypts them with the client's cipher and writes them to
  its socket, so the RC4 state stays in sync.

For logging, Habbui also wraps the codec method that splits incoming data into envelopes (`_id`, `_data`) and
instruments those envelopes' read methods: that way it knows what the client's parser read and gets the exact
structure of each packet.

## Message registry

An object with three `Map`s: composer class name → header, event class name → header, and header → events with a
listener. The class names are obfuscated (`_i…`), so they work as an identifier within a build but not as a readable
name. In 114: 603 composers and 622 events.

Headers do **not** match Sulek's latest public data (from 2023) and they change between versions: you have to
maintain a name table per build.

## Room

- The room is drawn in a Flash DisplayObject called `canvas_scene` (inside `canvas`); there is one per room view,
  previews included.
- Its `children` are `ExtendedSprite`s with two public fields:
  - `identifier`: the object's id in the room engine, shared by all of its pieces.
  - `tag`: `avatar`, `plane.wall@N`, `plane.floor@N`… (empty on most furnis).
- Each emulated DisplayObject keeps its Pixi node in a field whose label matches its `name`; the on-screen boxes come
  from there.
- Game windows are Pixi containers labelled `GC {name}`.

Pending: resolve `identifier` → room engine object (furni type, server id, habbo name).
