# Habbui Studio

English · [Español](README.es.md) · [Português](README.pt.md)

A G-Earth-style Chrome extension for the Habbo HTML5 client, built with the [`habbui`](../sdk) SDK. It needs neither
G-Earth nor a proxy: it works inside the client itself.

Note: the Studio UI is in Spanish. Where you need to find a control, the literal label is given in parentheses.

## Install

```bash
npm install
npm run build
```

In Chrome: `chrome://extensions` → **Developer mode** ("Modo de desarrollador") → **Load unpacked** ("Cargar
descomprimida") → `packages/studio/dist`. Enter the hotel with **Play in browser**. After changing the code, run
`npm run build`, press ↻ on the extension card and reload the game.

## Built-in modules

The **icon button** on the left edge (or **Alt+H**) opens the Studio menu: one switch per module, another one to show
or hide all panels, and the **Install module** ("Instalar módulo") section (`.js` file, pasted code or URL). Each
module panel has a **pin** (it stays visible even if you hide the rest) and a **✕** (turns the module off). The state
is saved between sessions; room overlays stay visible when you hide the panels.

| Module | |
| --- | --- |
| **Packet logger** | Decrypted packets in both directions, with bytes and the exact G-Earth expression. Filter, pause, copy. |
| **Packet injector** | Sends G-Earth expressions (`{h:2103}{i:1}`, `{out:Name}{s:"x"}` or bytes) to the server or the client. With history. |
| **Room inspector** | Id on every object drawn in the room and a box around avatars. |

The SDK is available in the console of the client frame as `window.Habbui`.

## Developing with auto-reload

```bash
npm run dev
```

Load the development extension **once**: `chrome://extensions` → Load unpacked → `packages/studio/dist-dev` (remove
the normal version while you use it). From then on, when you save:

- **A Studio module** (`src/`): replaced in place. The game isn't reloaded; you stay in the room.
- **The SDK** (`packages/sdk/src/`): the extension and the game tab reload on their own.

The development extension also has a service worker that listens on `localhost:5199`. The normal version doesn't
include any of this.

## Adding a module

Create `src/modules/my-module.ts` (see [docs/modules.md](../../docs/modules.md)), register it in `src/content.ts` and
rebuild.

## Packet names

`src/packet-names.ts` holds the headers identified for the current build. They change with every client version.
