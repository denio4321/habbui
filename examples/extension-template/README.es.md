# Plantilla de extensión con Habbui

[English](README.md) · Español · [Português](README.pt.md)

Extensión de Chrome mínima que usa el SDK directamente: paquetes, un panel y overlays sobre la sala.

1. Copia el SDK en esta carpeta:
   - desde npm: `node_modules/habbui/dist/habbui.iife.js`
   - desde este repo: `packages/sdk/dist/habbui.iife.js` (después de `npm run build`)
2. Cambia `matches` en `manifest.json` por el hotel que quieras.
3. En Chrome: `chrome://extensions` → Modo de desarrollador → Cargar descomprimida → esta carpeta.
4. Entra en el hotel con "Play in browser".

`content.js` se ejecuta en el mundo `MAIN` de la página (donde vive el cliente) y en todos los frames,
porque el cliente HTML5 se carga dentro de un iframe `/client/...`.
