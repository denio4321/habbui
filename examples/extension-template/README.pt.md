# Modelo de extensão com Habbui

[English](README.md) · [Español](README.es.md) · Português

Extensão mínima do Chrome que usa o SDK diretamente: pacotes, um painel e overlays sobre o quarto.

1. Copie o SDK para esta pasta:
   - pelo npm: `node_modules/habbui/dist/habbui.iife.js`
   - por este repositório: `packages/sdk/dist/habbui.iife.js` (depois de `npm run build`)
2. Troque `matches` em `manifest.json` pelo hotel que você quiser.
3. No Chrome: `chrome://extensions` → Modo do desenvolvedor → Carregar sem compactação → esta pasta.
4. Entre no hotel com "Play in browser".

`content.js` roda no mundo `MAIN` da página (onde o cliente vive) e em todos os frames, porque o cliente HTML5 é
carregado dentro de um iframe `/client/...`.
