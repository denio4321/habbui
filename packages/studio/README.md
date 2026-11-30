# Habbui Studio

English · [Español](README.es.md) · [Português](README.pt.md)

A G-Earth-style Chrome extension for the Habbo HTML5 client, built with the [`habbui`](../sdk) SDK. It needs neither
G-Earth nor a proxy: it works inside the client itself.

Note: the Studio UI is in Spanish. Where you need to find a control, the literal label is given in parentheses.

## Install

**From the Chrome Web Store** (recommended): install *Habbui Studio* and enter the hotel with **Play in browser**. The
store listing is not live yet; until then use the GitHub ZIP below.

**Third-party modules need one switch.** Modules you install yourself (file, URL, pasted code or the catalog) run as
Chrome *user scripts*, so Chrome asks you to allow them: `chrome://extensions` → Habbui Studio → **Details** → turn on
**Allow User Scripts** (in a Spanish Chrome: "Permitir secuencias de comandos del usuario"; Brazilian Portuguese:
"Permitir scripts de usuário"). On first install Studio opens a short illustrated guide (`welcome.html`) that opens that
page for you and notices by itself when the switch is on. Later, if you try to install a third-party module with the
switch off, the Studio menu shows a notice with an **Activar** button that opens the same page, waits for you, and
finishes the install by itself (**¿No lo encuentras?** reopens the guide). If Chrome does not pick the switch up, the
guide offers **Recargar Studio**, which restarts only the extension. The built-in modules (packet logger and injector) work
with the switch off. Requires Chrome 138 or newer.

When you install a module, Studio opens a review window with the complete code, where it comes from and the warning,
and nothing is registered until you accept there.

**From GitHub (developer channel):** download `habbui-studio-X.Y.Z.zip` from the
[releases](https://github.com/denio4321/habbui/releases) (tags `studio-vX.Y.Z`), unzip it and load it in
`chrome://extensions` → **Developer mode** ("Modo de desarrollador") → **Load unpacked** ("Cargar descomprimida"). It
has a different extension id than the store version and does not update itself. Or build it from source:

```bash
npm install
npm run build
```

and load `packages/studio/dist`. After changing the code, run `npm run build`, press ↻ on the extension card and reload
the game. The build fails if any file in `dist` contains `new Function`, `eval(` or the dev hot-reload code.

### Coming from the previous version (modules in the game page)

Older versions kept the installed modules' code in the game page's storage. If Studio finds them there, the menu shows
**"Tienes N módulos de la versión anterior"** with a **Migrar** button: it opens the review window in batch mode and,
once migrated, deletes the old copy. To switch from the unpacked copy to the store version: remove the unpacked one,
install the store one and press **Migrar**.

## Built-in modules

The **icon button** on the left edge (or **Alt+H**) opens the Studio menu: one switch per module, another one to show
or hide all panels, and the **Install module** ("Instalar módulo") section (`.js` file, pasted code or URL). Each
module panel has a **pin** (it stays visible even if you hide the rest) and a **✕** (turns the module off). The state
is saved between sessions; room overlays stay visible when you hide the panels.

| Module | |
| --- | --- |
| **Packet logger** | Decrypted packets in both directions, with bytes and the exact G-Earth expression. Filter, pause, copy. |
| **Packet injector** | Sends G-Earth expressions (`{h:2103}{i:1}`, `{out:Name}{s:"x"}` or bytes) to the server or the client. With history. |

These two are the only built-in modules. Everything else is a demo you install from the catalogue (marked **Demo**), for example **Fluidos** and **Room inspector** (id on every object drawn in the room and a box around avatars). If you used the old built-in inspector, the menu offers once to install it from the catalogue.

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
