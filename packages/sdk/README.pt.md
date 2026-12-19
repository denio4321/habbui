# habbui

[English](README.md) · [Español](README.es.md) · Português

SDK para o **cliente HTML5 do Habbo** e para qualquer app **Pixi v8**. Sem dependências.

```bash
npm install habbui
```

```js
import { Extension, HDirection, HPacket, HabboRoom, inject } from 'habbui';
```

Ou como script avulso (userscripts, extensões sem bundler), com o global `Habbui`:

```html
<script src="https://cdn.jsdelivr.net/npm/habbui@0.1/dist/habbui.iife.min.js"></script>
```

| Import | Conteúdo | Requer |
| --- | --- | --- |
| `habbui` | Tudo abaixo, exceto os módulos | navegador |
| `habbui/overlay` | Interface sobre qualquer app Pixi v8 | navegador |
| `habbui/protocol` | `HPacket`, `HMessage`, `HDirection`, parsers, expressões G-Earth | nada (também Node) |
| `habbui/client` | Conexão com o cliente do Habbo, `Extension`, sala e overlays | cliente HTML5 do Habbo |
| `habbui/modules` | Módulos que podem ser ativados e desativados (o que o Habbui Studio usa) | cliente HTML5 do Habbo |

> **Onde executa.** O cliente do Habbo vive dentro de um iframe `/client/...` no site do hotel. Seu código precisa
> rodar no mundo `MAIN` da página (não no mundo isolado de uma extensão), e o mais cômodo é dentro desse iframe: em
> uma extensão, `"world": "MAIN"` e `"all_frames": true`. Veja `examples/extension-template`.

Quer criar e publicar sua própria extensão? Veja [Criar extensões](../../docs/extensions.pt.md).

---

## Pacotes (`habbui/protocol` + `habbui/client`)

A mesma API do [G-Node](https://github.com/WiredSpast/G-Node) (`gnode-api`), mas dentro do cliente.

```js
import { Extension, HDirection, HPacket } from 'habbui';

const ext = new Extension({ name: 'demo', description: '', version: '1.0.0', author: 'eu' });

ext.interceptByHeaderId(HDirection.TOCLIENT, 636, (msg) => {
  const p = msg.getPacket();
  console.log(p.readInteger());
  // msg.blocked = true;          // bloquear
  // p.replaceInt(6, 0);           // modificar
});
ext.interceptAll(HDirection.TOSERVER, (msg) => console.log(msg.getPacket().toString()));

await ext.run();
ext.sendToServer(new HPacket('{h:2103}{i:1}'));
ext.sendToClient(new HPacket(1234).appendString('olá', 'utf8'));
```

- **Recebidos**: chegam em claro e passam pelos seus interceptadores antes de o cliente processá-los.
- **Enviados**: você os vê antes da cifragem RC4 do cliente. `sendToServer` cifra usando o próprio cliente.
- **Nomes**: o cliente só traz headers numéricos. Para `interceptByNameOrHash('Users', …)` passe uma tabela:
  `new Extension(info, { packetNames: [{ direction: 'in', id: 1234, name: 'Users' }] })`.
- **Sulek, como o G-Earth**: ao conectar, a extensão também pede ao [Sulek](https://api.sulek.dev) os nomes da versão
  do cliente e guarda em cache (`remotePacketInfo`, ativado por padrão; depois de carregados, os nomes dele para a
  build em execução têm prioridade sobre uma entrada de `packetNames` que o Sulek conhece com outro id; seus apelidos
  ficam, e antes de carregar (ou se falhar) vale `packetNames`; `packetStructures: [{ direction, name, structure }]`
  acrescenta estruturas por nome, sem ids). O Sulek não
  envia cabeçalhos CORS: o Habbui Studio busca pelo seu service worker, e fora dele você passa seu próprio
  `remotePacketInfo: (url) => …` que devolva o texto.
- **Portar do G-Node**: troque `import … from 'gnode-api'` por `import … from 'habbui'` e adicione `packetNames`.
- `ext.dispose()` desengancha a extensão (o G-Node não tem isso).

### Registro de pacotes (formato G-Earth)

```js
import { formatLogLine } from 'habbui';

ext.onPacketLog((e) => {
  console.log(formatLogLine(e));   // Outgoing[2103] -> [0][0][0][6][8]7[0][0][0][1]
  console.log(e.expression);       // {h:2103}{i:1}
});
```

A estrutura é **exata**: nos enviados vem dos valores que o cliente codifica, e nos recebidos das leituras que o
parser dele faz. Quando o cliente não processa um pacote, a estrutura é deduzida como no G-Earth (`e.exact === false`).

### HPacket

| | |
| --- | --- |
| Criar | `new HPacket(header)`, `new HPacket(bytes)`, `new HPacket('{h:1}{i:5}{s:"x"}')`, `new HPacket('Users', HDirection.TOCLIENT)` |
| Ler | `readInteger/Short/UShort/Byte/Boolean/Long/Float/Double/String/LongString/Bytes`, `read('iSB…')` |
| Escrever | `append*`, `insert*`, `replace*`, `append('iSB', 1, 'a', true)`, `replaceAllStrings`, `replaceAllIntegers`… |
| Texto | `toString()` (bytes G-Earth), `toExpression('iS')`, `stringify()` / `constructFromString()` |
| Strings | latin1 por padrão, como no gnode. Para acentos e emojis: `appendString(s, 'utf8')`, `readString('utf8')` |

Estruturas: `b` byte · `i` int · `s` short · `u` ushort · `l` long · `d` double · `f` float · `B` boolean · `S` string.

---

## Sala e overlays (`habbui/client`)

```js
import { HabboRoom } from 'habbui';

const room = await HabboRoom.attach();
room.objects();   // [{ id, kind: 'avatar' | 'object' | 'room', tags, sprites, bounds }]
room.sprites();   // cada peça desenhada: { flash, pixi, identifier, tag, bounds }
```

Anexe qualquer conteúdo a um objeto ou a uma peça:

```js
// Desenho do Pixi, com (0,0) no canto superior esquerdo do objeto
room.renderOnObject(id, ({ container, width, height, classes }) => {
  container.addChild(new classes.graphics().rect(0, 0, width, height).stroke(0x00ff88));
});

// Imagem, HTML ou painel, com posicionamento
room.overlay(id, { image: 'https://…/icone.png', width: 24 }, { anchor: [0.5, 0], pivot: [0.5, 1] });
room.overlay(id, { label: 'Cadeira', dot: 0x94aaff }, { anchor: [0.5, 0], pivot: [0.5, 1] });   // etiqueta de texto, desenhada na sala
const tag = room.overlay(id, { html: '<b>olá</b>' }, { anchor: [0.5, 0], pivot: [0.5, 1], offset: { x: 0, y: -4 } });
room.overlay(id, { panel: { title: 'Furni' }, body: 'info' }, { anchor: [1, 0] });

tag.set({ offset: { x: 0, y: -30 } });   // mover em tempo real
tag.follow(outroId);                     // trocar de alvo
tag.destroy();

room.onFrame((objects) => { /* antes de cada quadro */ });
```

| Opção | |
| --- | --- |
| `anchor` | Ponto da caixa do alvo, `[0..1, 0..1]`. Padrão `[0, 0]`. |
| `pivot` | Ponto do conteúdo que cai em `anchor`. Padrão `[0, 0]`. |
| `offset` | Deslocamento em pixels. |
| `zoom` | HTML: escalar com o zoom da sala. |
| `layer` | `'room'` (padrão em etiquetas, imagens e desenhos): com Pixi dentro da sala, abaixo das janelas do Habbo e dos painéis do Habbui. `'dom'` (padrão e única opção para HTML e painéis): camada HTML acima do canvas, abaixo dos painéis do Habbui mas acima das janelas do Habbo. |
| `redraw` | Desenho: `'once'` (padrão: na primeira vez e ao mudar o tamanho do alvo), `'frame'` (a cada quadro) ou `'manual'` (na primeira vez e com `overlay.redraw()`; para desenhos que não usam `width`/`height`, como uma etiqueta sobre um avatar). |
| `interactive` | `false` (padrão, exceto painéis): só visual, os cliques passam para o jogo e o texto não é selecionável. `true`: recebe o mouse (na camada da sala, com eventos do Pixi: `overlay.container.on('pointertap', …)`). |

Os desenhos e imagens do Pixi ficam **dentro da sala** (acima dos furnis, abaixo das janelas do jogo). O HTML e os
painéis ficam em uma camada DOM acima de tudo.

`identifier` é o id do objeto no motor de sala do cliente. Ainda não está resolvido qual furni ou qual habbo é cada um
(tipo, id do servidor, nome).

### Mover objetos

Move, clareia, oculta ou escala um objeto da sala **só na sua tela** (nada é enviado ao servidor):

```js
const h = room.transformObject(id, { tiles: { x: 1 }, alpha: 0.5 });  // dx/dy em px com zoom 1, tiles: delta isométrico
h.set({ dy: -10, scale: 1.2, hidden: false });   // mescla
h.get(); h.clear();                              // clear: o objeto volta ao lugar no quadro seguinte
room.transformedObjects(); room.clearTransforms();
```

`dx = (x − y)·32`, `dy = (x + y)·16 − z·32` com zoom 1; o deslocamento é multiplicado pelo zoom atual da sala. É aplicado a
cada quadro às peças que o objeto tem naquele momento (o cliente reutiliza os nós do Pixi), no início do quadro e antes de
os overlays medirem o alvo, então os overlays acompanham o objeto movido. Em módulos, `ctx.room.transformObject` é limpo ao
desativar. O módulo "Mover objetos" (Alt + arrastar) o usa.

### Arrastar objetos desenhados

Torna arrastável com o mouse, a caneta ou o toque qualquer objeto Pixi desenhado. `room.drag(node, opts)` aceita qualquer
coisa que você desenhou ou criou (um Graphics, um Sprite, um Container) depois de adicioná-la a uma camada:

```js
import { PixiLayer } from 'habbui';

const { graphics: Graphics } = room.target.classes();          // as classes do app, não o seu próprio pixi.js
const g = new Graphics().circle(0, 0, 10).fill(0xff2bd6);      // qualquer coisa que você desenhe: um Graphics, um Sprite, um Container
new PixiLayer(room.target).container.addChild(g);              // serve qualquer camada da cena
let start;

const handle = room.drag(g, {
  onStart: () => { start = { x: g.x, y: g.y }; },
  onMove: (d) => g.position.set(start.x + d.local.dx, start.y + d.local.dy),   // d.dx/d.dy: px de tela; d.local: o espaço do pai
  onEnd: (d) => { if (d.cancelled) g.position.set(start.x, start.y); },         // Escape ou perder o foco cancela
  onKey: (e) => e.key === 'ArrowLeft' ? (g.x -= 1, true) : false,               // teclas enquanto é o controle ativo
  cursor: 'pointer',
  onHover: (p) => { g.alpha = p ? 1 : 0.7; }, // o ponteiro está em cima (ponto) ou saiu (null)
  onWheel: (e) => { g.scale.set(g.scale.x * (e.deltaY < 0 ? 1.1 : 0.9)); }, // a roda em cima; devolva false para deixá-la passar ao jogo
});
handle.destroy();
```

O clique que começa sobre o objeto não chega ao jogo; qualquer outro clique fica intacto. Depois de pressionar o objeto,
ele é o controle ativo e recebe as teclas por `onKey` até você pressionar em outro lugar ou apertar Escape. Em módulos,
`ctx.room.drag` é removido automaticamente quando o módulo é desativado. `handle.hits(clientX, clientY)` indica a outra
ferramenta se um clique pertence à alça, para que nenhuma das duas fique com o mesmo clique. `onDeactivate(reason)` avisa quando ela deixa de ser o controle ativo, para que um menu desenhado possa se fechar sozinho. `cursor` também aceita uma palavra de cursor CSS de `DRAG_CURSORS` (como `'pointer'` ou `'text'`) ou uma função `(ponto, pressed) => palavra`; `cursor: false` não mexe no cursor. Com `onWheel`, a roda sobre o objeto vai para o seu módulo e não para o jogo. Dentro de um módulo, use `ctx.ui.layer().container` em vez de `new PixiLayer(...)`: ele é removido com o módulo.

---

## Interface sobre qualquer app Pixi v8 (`habbui/overlay`)

Funciona com qualquer site feito com Pixi v8, não só o Habbo. Ele se conecta aos ganchos de inicialização do Pixi
(`__PIXI_APP_INIT__`), então precisa ser carregado **antes** do app (`document_start`), ou o app precisa ser
publicado em `window.__PIXI_APP__` / `__PIXI_DEVTOOLS__`, ou você pode passá-lo com `register(app)`.

```js
import { inject } from 'habbui/overlay';

const ui = await inject();
const panel = ui.panel({ title: 'Meu painel', persist: 'meu-painel' });  // arrastável, recolhível, lembra a posição
panel.body.append(ui.h('button', { class: 'pi-btn', onclick: () => ui.toast('olá') }, 'Testar'));

const player = ui.target.findByLabel('player');
ui.tag(player, 'Eu');                                                    // etiqueta que segue o objeto
ui.anchor(meuElemento, player, { bounds: [0.5, 1], align: [0.5, 0] });
ui.onFrame((t) => { /* depois de cada render */ });

const { graphics: Graphics } = ui.target.classes();                      // classes DO APP, não um pixi.js próprio
ui.pixi.add(new Graphics().circle(0, 0, 8).fill(0xffd23f));
```

- A camada DOM vive em um Shadow DOM, acompanha o canvas (scroll, resize, tela cheia) e não deixa os eventos da sua
  interface (teclas, roda, cliques) vazarem para a página.
- A camada Pixi é um `Container` do próprio app, sempre por cima. Use-a se o canvas já ocupa a tela inteira.

---

## Módulos (`habbui/modules`)

Três pontos de entrada: `habbui/modules` (o gerenciador completo, com instalação a partir de texto avaliado com
`new Function`, como sempre), `habbui/modules/core` (o mesmo gerenciador **sem** avaliar texto, para onde código remoto
não é permitido, como a versão da Chrome Web Store do Studio: os módulos de terceiros chegam pela fila
`globalThis.__habbuiQueue` e o armazenamento e as atualizações são delegados a um `ModuleHost` passado com
`modules.start({ host })`) e `habbui/modules/eval` (o único lugar com `new Function`; `habbui/modules` já o ativa).

Opcional. É o que o Habbui Studio usa: unidades que podem ser ativadas e desativadas e que limpam tudo ao serem
desativadas. Veja [docs/modules.pt.md](../../docs/modules.pt.md).

Módulos em vários arquivos ou TypeScript: o `habbui build` os compila no único `.js` legível que o Studio instala e o Market revisa, e o `habbui check` o verifica antes do envio (`npm i -D habbui esbuild`). Veja [Vários arquivos ou TypeScript](../../docs/modules.pt.md#vários-arquivos-ou-typescript-habbui-build).

## Apoie o projeto

Gratuito e de código aberto. Se for útil para você: [ko-fi.com/denio4321](https://ko-fi.com/denio4321).

## Licença

MIT
