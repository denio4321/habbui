# Extension template with Habbui

English · [Español](README.es.md) · [Português](README.pt.md)

A minimal Chrome extension that uses the SDK directly: packets, a panel and room overlays.

1. Copy the SDK into this folder:
   - from npm: `node_modules/habbui/dist/habbui.iife.js`
   - from this repo: `packages/sdk/dist/habbui.iife.js` (after `npm run build`)
2. Change `matches` in `manifest.json` to the hotel you want.
3. In Chrome: `chrome://extensions` → Developer mode → Load unpacked → this folder.
4. Enter the hotel with "Play in browser".

`content.js` runs in the page's `MAIN` world (where the client lives) and in all frames, because the HTML5 client is
loaded inside a `/client/...` iframe.
