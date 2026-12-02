# O cliente HTML5 por dentro

[English](html5-client.md) · [Español](html5-client.es.md) · Português

Notas sobre como o cliente "classic-js" do Habbo é feito e como o Habbui se conecta a ele. Medido nas builds
`113_classic-js` (Electron) e `114_classic-js` (web), novembro de 2026.

## O que é

Não é um cliente novo: é o **cliente AIR/Flash de sempre transpilado para JavaScript**. O manifesto declara
`protocol: "FLASH32"` e os módulos são os clássicos (`habbo-room-ui-com`, `habbo-catalog-com`…, empacotados como
`.hab`). Um runtime próprio emula a display list do Flash e desenha com **Pixi v8** (WebGL ou WebGPU).

- **Web**: habbo.fi → *Play in browser* → `/hotel`, que carrega o cliente em um iframe de mesma origem
  `/client/v2/…` com `HabboAirLauncher.browser.js`.
- **Electron**: o launcher baixa `classic-electron/…/native-release.json`, um host `HabboClassicWin.zip` e o
  `app.asar` do cliente, e confere o SHA-256 ao baixá-los.

## Pontos de entrada

- Até a build 122, `globalThis.__habboAirLauncher = { application, stage, habboAir }` dentro do iframe. Não existe mais desde a build 126 (e os ganchos de devtools do Pixi estão vazios). O Habbui encontra a `Application` do Pixi e a raiz `HabboAir` com um toque inicial em `Object.defineProperty` em `document_start` (`habbui/early`).
- O Pixi v8 chama `globalThis.__PIXI_APP_INIT__` / `__PIXI_RENDERER_INIT__` ao iniciar.

## Ofuscação

Os membros internos são renomeados para `_r<hash>` e as classes para `_i<hash>`, e **os hashes mudam a cada build**
(o mesmo campo era `_r2e493d27a755f3` na 113 e `_rce0a6080df501d` na 114). O Habbui nunca usa esses nomes.
Ele se apoia em:

- **Nomes públicos que sobrevivem**: `send`, `sendUnencrypted`, `processReceivedData`, `setEncryption`,
  `encode`, `getMessageArray`, `parse`, `flush`, `parserClass`, `connection`, `identifier`, `tag`, `children`,
  `name`, `writeBytes`, `flush`, `toUint8Array`, `_id`, `_data`…
- **A forma do código**: lê-se o código-fonte de um método público (`Function.prototype.toString`) e extrai-se com
  expressões regulares o nome ofuscado do campo que ele usa. Por exemplo, em `send()`:
  `this.<codec>.encode(id, msg.getMessageArray())` e `this.<cifrador>.<método>(t), this.<socket>.writeBytes(t)`.
- **Strings de erro**: o registro de mensagens é encontrado procurando o método que lança
  `"Unknown message event class"`.

## Rede

- `WebSocket` para `wss://game-fi.habbo.com:30001/websocket`, subprotocolo `habbo-classic`, binário.
- Formato clássico: `[int32 tamanho][int16 header][dados]`, big-endian. Strings com prefixo `uint16` em UTF-8.
- **Servidor → cliente em claro. Cliente → servidor cifrado com RC4** (implementado em JS, após uma troca
  Diffie-Hellman).
- O `ClientHello` envia `[releaseId, "FLASH32", plataforma, …]`, p. ex. `114_classic-js-a1a5852f502f`.

## Como o Habbui intercepta os pacotes

A conexão é um objeto do cliente; o Habbui substitui dois métodos nessa instância (não no protótipo):

- **`processReceivedData()`**: quando é chamado, o buffer de entrada da conexão tem os bytes decifrados desde a
  posição 0. O Habbui os divide em pacotes, passa pelos interceptadores e reescreve o buffer se algo mudou.
- **`send(composer)`**: o Habbui codifica igual ao cliente (`codec.encode(id, getMessageArray())`) para ver os
  bytes em claro. Se uma extensão os modifica, ele os cifra com o cifrador do cliente e os escreve no socket dele,
  de modo que o estado do RC4 continua sincronizado.

Para o registro, o Habbui também envolve o método do codec que divide os dados recebidos em envelopes (`_id`,
`_data`) e instrumenta os métodos de leitura desses envelopes: assim ele sabe o que o parser do cliente leu e obtém a
estrutura exata de cada pacote.

## Registro de mensagens

Um objeto com três `Map`: nome de classe de composer → header, nome de classe de evento → header, e header →
eventos com listener. Os nomes de classe estão ofuscados (`_i…`), então servem como identificador dentro de uma
build, mas não como nome legível. Na 114: 603 composers e 622 eventos.

Os headers **não** coincidem com os últimos dados públicos do Sulek (de 2023) e mudam entre versões: é preciso
manter uma tabela de nomes por build.

## Sala

- A sala é desenhada em um DisplayObject Flash chamado `canvas_scene` (dentro de `canvas`); há um para cada visão de
  sala, incluindo as pré-visualizações.
- Seus `children` são `ExtendedSprite` com dois campos públicos:
  - `identifier`: id do objeto no motor de sala, compartilhado por todas as suas peças.
  - `tag`: `avatar`, `plane.wall@N`, `plane.floor@N`… (vazio na maioria dos furnis).
- Cada DisplayObject emulado guarda seu nó do Pixi em um campo cujo rótulo coincide com seu `name`; daí saem as
  caixas na tela.
- As janelas do jogo são contêineres do Pixi com rótulo `GC {nome}`.

Pendente: resolver `identifier` → objeto do motor (tipo de furni, id do servidor, nome do habbo).
