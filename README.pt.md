# Habbui

[English](README.md) · [Español](README.es.md) · Português · [habbui.deniolabs.dev](https://habbui.deniolabs.dev)

SDK e ferramentas para criar extensões do **cliente HTML5 do Habbo** (o cliente "classic-js", renderizado com Pixi
v8). Roda dentro do próprio cliente, então não é preciso G-Earth nem proxy. Não tem dependências.

| Pacote | O que é |
| --- | --- |
| [`habbui`](packages/sdk) | O SDK, publicado no npm. Interface sobre o Pixi v8, pacotes com a API do G-Node, conexão com o cliente e overlays sobre o quarto. Pode ser usado sozinho, sem módulos. |
| [`habbui-studio`](packages/studio) | Extensão do Chrome no estilo do G-Earth: gerenciador de módulos, packet logger, injetor de pacotes e inspetor de quarto. Construída com o SDK. |

## O que faz

- Lê os pacotes descriptografados nos dois sentidos e os mostra no formato G-Earth (`{h:2103}{i:42}`), com a
  estrutura que o próprio cliente lê.
- Intercepta, bloqueia, modifica e injeta pacotes com a API do G-Node (`Extension`, `HPacket`, `HMessage`…). Para
  portar uma extensão do G-Node, normalmente basta trocar o `import`.
- Lista os furnis e avatares que estão sendo desenhados no quarto e permite desenhar por cima: gráficos do Pixi,
  imagens, HTML ou painéis que seguem o objeto e a câmera.
- Coloca interface sobre qualquer app Pixi v8, não só o Habbo.

```js
import { Extension, HDirection, HabboRoom } from 'habbui';

const ext = new Extension({ name: 'ola', description: '', version: '1.0.0', author: 'eu' });
ext.interceptAll(HDirection.TOCLIENT, (msg) => console.log(msg.getPacket().toString()));
await ext.run();

const room = await HabboRoom.attach();
room.overlay(room.objects()[0].id, { html: '<b>Olá!</b>' }, { anchor: [0.5, 0], pivot: [0.5, 1] });
```

Para empacotar seu código como extensão do Chrome, veja [docs/extensions.pt.md](docs/extensions.pt.md) e o modelo em
[`examples/extension-template`](examples/extension-template).

## Estrutura

```
packages/
  sdk/          habbui: o SDK (src/overlay, src/protocol, src/client, src/modules.ts), testes e playground
  studio/       habbui-studio: a extensão do Chrome e seus módulos integrados
examples/
  extension-template/   extensão mínima usando o SDK diretamente
docs/
  extensions.pt.md      criar extensões
  modules.pt.md         como escrever módulos para o Habbui Studio
  html5-client.pt.md    como o cliente funciona por dentro
site/                   habbui.deniolabs.dev
```

## Desenvolvimento

```bash
npm install
npm run build        # SDK + Studio
npm test             # testes do protocolo
npm run playground   # app Pixi de teste com overlays em http://localhost:5181/playground/
```

Para testar o Studio: `chrome://extensions` → Modo do desenvolvedor → Carregar sem compactação →
`packages/studio/dist`.

## Status

Versão 0.1, testada na build `114_classic-js` no Habbo.fi, onde o cliente HTML5 está em piloto.

- Os nomes internos do cliente são ofuscados e **mudam a cada build**. O Habbui não depende deles: localiza o que
  precisa por nomes públicos e pela forma do código. Veja [docs/html5-client.pt.md](docs/html5-client.pt.md).
- Os **headers** dos pacotes também mudam a cada build, e o cliente não traz os nomes deles. Interceptar por header
  sempre funciona; para interceptar por nome (`'Users'`, `'Chat'`…) é preciso fornecer uma tabela de nomes.

## Apoie o projeto

O Habbui é gratuito. Se ele te ajuda e você quer apoiar: [ko-fi.com/denio4321](https://ko-fi.com/denio4321).

## Aviso

Projeto independente, sem relação com a Sulake nem com o Habbo. Os termos de uso do Habbo não permitem ferramentas
que modificam o cliente: use por sua conta e risco.

## Licença

[MIT](LICENSE)
