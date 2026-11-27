# Habbui

English · [Español](README.es.md) · [Português](README.pt.md) · [habbui.deniolabs.dev](https://habbui.deniolabs.dev)

SDK and tools for building extensions for the **Habbo HTML5 client** (the "classic-js" client, rendered with Pixi v8).
It runs inside the client itself, so you don't need G-Earth or a proxy. It has no dependencies.

| Package | What it is |
| --- | --- |
| [`habbui`](packages/sdk) | The SDK, published on npm. UI on top of Pixi v8, packets with the G-Node API, the client connection and room overlays. Usable on its own, without modules. |
| [`habbui-studio`](packages/studio) | A Chrome extension in the spirit of G-Earth: module manager, packet logger, packet injector and room inspector. Built with the SDK. |

## What it does

- Reads decrypted packets in both directions and shows them in G-Earth format (`{h:2103}{i:42}`), with the structure
  the client itself reads.
- Intercepts, blocks, edits and injects packets with the G-Node API (`Extension`, `HPacket`, `HMessage`…). Porting a
  G-Node extension is usually just a matter of changing the `import`.
- Lists the furni and avatars being drawn in the room and lets you draw on top of them: Pixi graphics, images, HTML or
  panels that follow the object and the camera.
- Puts UI on top of any Pixi v8 app, not only Habbo.

```js
import { Extension, HDirection, HabboRoom } from 'habbui';

const ext = new Extension({ name: 'hello', description: '', version: '1.0.0', author: 'me' });
ext.interceptAll(HDirection.TOCLIENT, (msg) => console.log(msg.getPacket().toString()));
await ext.run();

const room = await HabboRoom.attach();
room.overlay(room.objects()[0].id, { html: '<b>Hi!</b>' }, { anchor: [0.5, 0], pivot: [0.5, 1] });
```

To package your own code as a Chrome extension, see [docs/extensions.md](docs/extensions.md) and the template in
[`examples/extension-template`](examples/extension-template).

## Layout

```
packages/
  sdk/          habbui: the SDK (src/overlay, src/protocol, src/client, src/modules.ts), tests and playground
  studio/       habbui-studio: the Chrome extension and its built-in modules
examples/
  extension-template/   minimal extension using the SDK directly
docs/
  extensions.md         creating extensions
  modules.md            writing Studio modules
  html5-client.md       how the client works inside
site/                   habbui.deniolabs.dev
```

## Development

```bash
npm install
npm run build        # SDK + Studio
npm test             # protocol tests
npm run playground   # Pixi test app with overlays at http://localhost:5181/playground/
```

To try Studio: `chrome://extensions` → Developer mode → Load unpacked → `packages/studio/dist`.

## Status

Version 0.1, tested against build `114_classic-js` on Habbo.fi, where the HTML5 client is being piloted.

- The client's internal names are obfuscated and **change with every build**. Habbui doesn't rely on them: it finds
  what it needs through public names and the shape of the code. See [docs/html5-client.md](docs/html5-client.md).
- Packet **headers** also change with every build, and the client doesn't ship their names. Intercepting by header
  always works; intercepting by name (`'Users'`, `'Chat'`…) needs a name table.

## Support

Habbui is free. If it's useful to you and you want to support it: [ko-fi.com/denio4321](https://ko-fi.com/denio4321).

## Disclaimer

Independent project, not affiliated with Sulake or Habbo. Habbo's terms of use don't allow tools that modify the
client: use it at your own risk.

## License

[MIT](LICENSE)
