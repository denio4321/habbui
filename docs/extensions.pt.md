# Criar extensões

[English](extensions.md) · [Español](extensions.es.md) · Português

Há três formas de publicar algo feito com o Habbui. Escolha conforme quem vai executá-lo e quanto você quer manter:

| | O que você publica | Bom para |
| --- | --- | --- |
| [Módulo do Studio](#1-um-módulo-do-studio) | Um único arquivo `.js` | A maioria das ferramentas. O usuário instala pelo menu do Studio; ativar, desativar e limpar já vêm prontos. |
| [Sua própria extensão do Chrome](#2-sua-própria-extensão-do-chrome) | Uma pasta com `manifest.json` | Um produto independente, com nome, ícone e configurações próprios, sem o Studio. |
| [Script injetado](#3-userscripts-e-o-cliente-desktop) | Um script | Gerenciadores de userscripts, o console do navegador ou o cliente desktop (Electron). |

As três usam o mesmo SDK, então o código passa de uma para outra com poucas mudanças.

## Onde seu código executa

A página do hotel carrega o jogo dentro de um iframe em `/client/...`. Os objetos do jogo vivem no **mundo
principal** desse frame, então seu código precisa rodar lá também:

- Em uma extensão do Chrome: `"world": "MAIN"` e `"all_frames": true` no content script.
- Descarte todos os outros frames: `if (!location.pathname.startsWith('/client/')) return;`
- Carregue em `document_start`: desde a build 126 o cliente não publica mais `__habboAirLauncher`, e o Habbui encontra a
  `Application` do Pixi e o `HabboAir` com um toque inicial em `Object.defineProperty` (`habbui/early`, `installEarlyCapture()`).
  Vale igual para outros apps Pixi v8, para o overlay capturar o app enquanto ele inicia.

Coisas que mudam a cada build do cliente:

- **Headers de pacotes.** Interceptar pelo id do header sempre funciona; interceptar pelo nome precisa de uma tabela
  de nomes (veja [Nomes de pacotes](#nomes-de-pacotes)).
- **Nomes internos** do cliente (`_r1a2b…`). O Habbui não depende deles e sua extensão também não deveria: use o SDK
  em vez de mexer direto no cliente.

## 1. Um módulo do Studio

> [!WARNING]
> **O código de um módulo é perigoso se você não sabe de onde ele vem.** Ele roda dentro do jogo com a sua sessão
> aberta: pode ler suas mensagens privadas, falar, negociar ou gastar créditos em seu nome e enviar seus dados para
> outro site. Ninguém revisa os módulos. Instale só código que você leu ou de alguém em quem confia, e nunca cole código
> porque alguém pediu no jogo. O Studio mostra este aviso e pede confirmação antes de instalar.

Um módulo é um script comum que chama `Habbui.modules.register()`. Tudo o que ele cria através de `ctx`
(interceptadores, painéis, overlays, loops por quadro) é desfeito quando o usuário o desliga.

```js
// latency.js
Habbui.modules.register({
  id: 'latency',              // estável: usado para lembrar se está ativo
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
    return () => clearInterval(timer);   // ou ctx.onCleanup(...)
  },
});
```

Para testar: abra o menu do Studio (o botão na borda esquerda ou **Alt+H**) → **Instalar módulo** (a interface do
Studio está em espanhol) → escolha o arquivo, cole o código ou informe uma URL `https://`. O Studio mostra de onde ele
vem e suas primeiras linhas antes de executá-lo.

O que o `ctx` oferece:

| | |
| --- | --- |
| `ctx.ext` | Uma `Extension` conectada (API do G-Node) com os nomes de pacotes do Studio. |
| `ctx.room` | `objects()`, `object(id)`, `overlay()`, `renderOnObject()`, `renderOnSprite()`, `onFrame()`. |
| `ctx.ui` | `panel()`, `toast()`, `h()`, `layer()`. Os painéis lembram posição e tamanho, podem ser fixados, e o ✕ deles desliga o módulo. |
| `ctx.storage` | `get(key, fallback)` / `set(key, value)`, por módulo; com o Studio na extensão, sem o Studio no `localStorage` da página e não é privado ([ver](modules.pt.md#isolamento-e-segredos)). |
| `ctx.log(...)` | Saída de console com o nome do módulo como prefixo. |
| `ctx.onCleanup(fn)` | Executa quando o módulo é desligado. |

Se `setup` lançar um erro, o módulo fica desligado e o erro aparece no menu. Mais detalhes, incluindo os módulos
TypeScript embutidos no Studio: [modules.pt.md](modules.pt.md).

## 2. Sua própria extensão do Chrome

Parta de [`examples/extension-template`](../examples/extension-template). São três arquivos:

```
manifest.json
habbui.iife.js      copiado de node_modules/habbui/dist/ (ou packages/sdk/dist/ neste repositório)
content.js          seu código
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

  // Pacotes
  const ext = new Extension({ name: 'my-extension', description: '', version: '0.1.0', author: 'you' });
  ext.interceptByHeaderId(HDirection.TOCLIENT, 2899, (msg) => {   // Chat (build 114)
    const p = msg.getPacket();
    const index = p.readInteger();
    const text = p.readString('utf8');
    if (text.includes('spoiler')) msg.blocked = true;
  });
  await ext.run();

  // Interface sobre o jogo
  const ui = await inject();
  const panel = ui.panel({ title: 'My extension', persist: 'my-extension', closable: true });
  panel.body.append(h('button', { class: 'pi-btn', onclick: () => ext.sendToServer(new HPacket('{h:2777}{i:1}')) }, 'Wave'));

  // Overlays sobre objetos da sala
  const room = await HabboRoom.attach();
  room.onFrame((objects) => { /* executa antes de cada quadro */ });
})();
```

Carregue em `chrome://extensions` → **Modo do desenvolvedor** → **Carregar sem compactação** → sua pasta, e entre no
hotel com **Play in browser**. Depois de uma mudança: ↻ no cartão da extensão e recarregue o jogo.

### Com um bundler

Se você prefere TypeScript e `import`s, instale o pacote e empacote em um único arquivo IIFE:

```bash
npm install habbui
npx esbuild src/content.ts --bundle --format=iife --outfile=dist/content.js
```

```ts
import { Extension, HDirection, HabboRoom, inject } from 'habbui';
```

Importe só o que usar (`habbui/protocol`, `habbui/client`, `habbui/overlay`) para manter o bundle pequeno.
`habbui/protocol` também funciona no Node, o que ajuda em testes unitários do parsing de pacotes.

### Converter uma extensão do G-Node

Troque `import … from 'gnode-api'` por `import … from 'habbui'`, passe uma tabela `packetNames` se você intercepta por
nome e remova o código de conexão com o G-Earth: `ext.run()` se conecta diretamente ao cliente. `ext.dispose()` o
desconecta.

## 3. Userscripts e o cliente desktop

O mesmo código do `content.js`, carregado depois do build IIFE:

- **Gerenciadores de userscripts**: `@match https://www.habbo.fi/client/*`, `@run-at document-idle`, `@grant none`
  (para rodar na página) e `@require https://cdn.jsdelivr.net/npm/habbui@0.1/dist/habbui.iife.min.js`.
- **Console**: abra o DevTools, escolha o frame `/client/...` no seletor de contexto, cole o IIFE e depois o seu
  código.
- **Cliente desktop**: é um app Electron que executa o mesmo cliente. Adicione os dois scripts à página que ele
  carrega. Guarde uma cópia dos arquivos originais: uma atualização os substitui.

## Nomes de pacotes

O cliente só conhece headers numéricos. Para interceptar pelo nome, dê uma tabela à `Extension`:

```js
const ext = new Extension(info, {
  packetNames: [
    { direction: 'in', id: 2899, name: 'Chat' },
    { direction: 'out', id: 2385, name: 'Chat' },
  ],
});
ext.interceptByNameOrHash(HDirection.TOCLIENT, 'Chat', (msg) => { /* … */ });
```

Os módulos do Studio já recebem a tabela do Studio. Para descobrir um header por conta própria, ative o **registro de
pacotes**, faça o que quiser no jogo e observe o que passa. Os headers mudam a cada build do cliente, então guarde-os
em um único lugar.

## Ser um bom vizinho

- Os overlays são visuais por padrão (`interactive: false`): os cliques passam para o jogo. Só os torne interativos
  quando precisarem do mouse.
- Trabalhe no máximo uma vez por quadro. `room.onFrame` entrega os objetos já calculados; não percorra a cena você
  mesmo.
- Limpe: `ext.dispose()`, `overlay.destroy()`, `panel.destroy()`. Os módulos do Studio fazem isso por você.
- Pergunte antes de enviar pacotes em nome do usuário. Pacotes injetados não se distinguem dos do próprio usuário.

## Publicar

- **Módulo do Studio**: hospede o `.js` onde quiser via `https://` (uma release do GitHub, a URL raw de um gist) e
  compartilhe o link.
- **Extensão do Chrome**: compacte a pasta em um zip para a Chrome Web Store, ou compartilhe-a para **Carregar sem
  compactação**.
- Diga com clareza o que sua extensão envia e lê. Os termos do Habbo não permitem ferramentas que modifiquem o
  cliente; os usuários as executam por sua conta e risco.
