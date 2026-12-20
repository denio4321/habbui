# Escrever módulos

[English](modules.md) · [Español](modules.es.md) · Português

Um módulo é uma unidade que o usuário ativa e desativa no Habbui Studio. Tudo o que ele cria através do seu contexto
(interceptadores, painéis, overlays, loops por quadro) **é desfeito automaticamente ao desativá-lo**: você não precisa
escrever a limpeza à mão.

Se você só quer uma extensão própria, não precisa de módulos: use o SDK diretamente (veja
`examples/extension-template` e [Criar extensões](extensions.pt.md)).

```ts
import { HDirection } from 'habbui';
import type { ModuleDefinition } from 'habbui/modules';

export const latencia: ModuleDefinition = {
  id: 'latencia',                 // estável: usado para lembrar se está ativo
  name: 'Latência',
  description: 'Mostra o ping com o servidor.',
  version: '1.0.0',
  author: 'eu',
  enabledByDefault: false,

  setup(ctx) {
    const label = ctx.ui.h('div', null, '…');
    ctx.ui.panel({ title: 'Latência', width: 160 }).body.append(label);

    const sent = new Map<number, number>();
    ctx.ext.interceptByHeaderId(HDirection.TOSERVER, 2103, (m) => { sent.set(m.getPacket().readInteger(), performance.now()); });
    ctx.ext.interceptByHeaderId(HDirection.TOCLIENT, 636, (m) => {
      const t = sent.get(m.getPacket().readInteger());
      if (t) label.textContent = `${Math.round(performance.now() - t)} ms`;
    });

    // Se precisar limpar algo próprio:
    const timer = setInterval(() => {}, 1000);
    ctx.onCleanup(() => clearInterval(timer));   // ou `return () => clearInterval(timer)`
  },
};
```

> O Studio instala **um único arquivo `.js` de script clássico** (abaixo): um `import`/`export` de nível superior é um
> erro de sintaxe. A forma com `import`/`export` acima é a que você escreve em um projeto e a entrada do
> `habbui build`, ou a que você registra com `modules.register` (veja [Registrar](#registrar)).

## O contexto

| | |
| --- | --- |
| `ctx.ext` | Uma `Extension` já conectada (API do G-Node), com a tabela de nomes do Studio. |
| `ctx.room` | `objects()`, `object(id)`, `overlay()`, `renderOnObject()`, `renderOnSprite()`, `onFrame()`, `drag()`. `ctx.room.raw` é o `HabboRoom` completo. |
| `ctx.ui` | `panel()` (lembra a posição por módulo), `toast()`, `h()`, `layer()` (uma camada Pixi sobre o jogo, removida ao desativar; `raise()` a traz para a frente). `ctx.ui.raw` é a injeção completa. |
| `ctx.storage` | `get(chave, padrão)` / `set(chave, valor)`, separado por módulo; com o Studio vive na extensão e sem o Studio não é privado (veja abaixo). |
| `ctx.log(...)` | Console com o nome do módulo. |
| `ctx.onCleanup(fn)` | Chamado ao desativar. |

Se `setup` lançar um erro, o módulo fica desativado e o erro aparece no painel do Studio.

## Isolamento e segredos

Os módulos **não são isolados** entre si. O Studio executa-os no mesmo contexto JavaScript da página do Habbo, porque
precisam de acesso direto ao cliente.

- Com o Studio, `ctx.storage` vive no armazenamento da extensão, separado por módulo e com uma capacidade que só o script
  desse módulo leva: ler o `localStorage` da página já não o revela à página, a um XSS, a outras extensões nem a outros
  módulos, e é apagado ao desinstalar o módulo. Sem o Studio (o SDK num userscript ou noutra extensão) os dados continuam
  no `localStorage` da página com o prefixo `habbui:<id>:`, que não protege nada.
- Um módulo pode substituir funções globais ou do SDK e interceptar o que os outros fazem.
- Não guarde em `ctx.storage` senhas, tokens de APIs nem nada que outro módulo instalado não deva ler.

O que continua sem proteção, mesmo sob o Studio: o código do mesmo contexto da página (um módulo malicioso, um XSS ou uma
extensão no mundo MAIN) que intercete ativamente o SDK, `chrome.runtime.sendMessage` ou o próprio módulo pode captar os
dados quando o módulo os usa. As definições dos módulos integrados (packet-logger, packet-injector) e a posição dos
painéis continuam no `localStorage`. A proteção real é instalar apenas módulos revistos ou de confiança.

## Instalar um módulo no Studio sem compilar nada

> [!WARNING]
> **O código de um módulo é perigoso se você não sabe de onde ele vem.** Ele roda dentro do jogo com a sua sessão
> aberta: pode ler suas mensagens privadas, falar, negociar ou gastar créditos em seu nome e enviar seus dados para
> outro site. Ninguém revisa os módulos. Instale só código que você leu ou de alguém em quem confia, e nunca cole código
> porque alguém pediu no jogo. O Studio mostra este aviso e pede confirmação antes de instalar.

Um módulo pode ser um único arquivo `.js` que chame `Habbui.modules.register(...)`:

```js
// latencia.js
Habbui.modules.register({
  id: 'latencia',
  name: 'Latência',
  description: 'Mostra o ping com o servidor.',
  version: '1.0.0',
  setup(ctx) {
    const label = ctx.ui.h('div', null, '…');
    ctx.ui.panel({ title: 'Latência', width: 160 }).body.append(label);
    // …
  },
});
```

**Versão da Chrome Web Store.** Lá os módulos de terceiros rodam como scripts de usuário do Chrome: ative **Permitir
scripts de usuário** nos detalhes da extensão (o menu mostra um botão **Activar** que abre essa página). A revisão é uma
janela separada da extensão com o código **completo**, a origem, o aviso e a caixa, e nada é registrado até você aceitar
ali; o módulo deve declarar um `id: '…'` literal, que o Studio lê antes de executar qualquer coisa. No ZIP do GitHub
(descompactada) e no playground a revisão continua dentro do jogo e o código é avaliado, como antes. Os módulos da
versão anterior (guardados na página do jogo) são oferecidos para migração ("Tienes N módulos de la versión anterior").

No menu do Studio (botão na borda esquerda ou Alt+H) → **Instalar módulo** (a interface do Studio está em espanhol,
e o rótulo é o mesmo): a partir de um arquivo `.js`, colando o código ou a partir de uma URL `https://`. Antes de executá-lo, o
Studio mostra de onde ele vem, o tamanho e as primeiras linhas, e pede confirmação: o código roda dentro do jogo com
acesso à conta. Os módulos instalados são salvos e carregados automaticamente; cada um tem seu interruptor e um botão
**Remover** ("Quitar").

Entradas mais rápidas: solte um `.js` em qualquer lugar do menu para ir direto à revisão, ou use os três botões
(arquivo, URL, colar). Atualizar um módulo já instalado a partir da mesma origem é um clique, sem caixa de seleção. Os
módulos instalados por URL são verificados ao abrir o menu (no máximo a cada 10 minutos) e mostram uma pílula
**Actualizar**. Em um instalado a partir de arquivo, **Vigilar archivo** (Chromium, File System Access API) o recarrega
toda vez que você salva: o ciclo de desenvolvimento. Depois de recarregar a página, use **Reanudar vigilancia** para
conceder o acesso de novo. A lista **Catálogo**, no fim, instala as demos do catálogo do Habbui com um só botão.

`module.exports = { id, name, setup }` também funciona.

## Vários arquivos ou TypeScript: `habbui build`

Se o seu módulo não cabe mais em um arquivo, ou você prefere TypeScript, escreva-o como um projeto normal e deixe o
`habbui build` compilá-lo em **um único arquivo `.js` legível**: o que o Studio instala e o Market do Habbui revisa.

```sh
npm i -D habbui esbuild
```

```ts
// src/index.ts
import type { ModuleDefinition } from 'habbui/modules';
import { HDirection, HPacket } from 'habbui';
import { distancia } from './util';

export default {
  id: 'mi-modulo',
  name: 'Mi módulo',
  version: '1.0.0',
  network: ['api.example.com'],
  setup(ctx) { /* ctx is typed through `satisfies` */ },
} satisfies ModuleDefinition;
```

```sh
npx habbui build src/index.ts            # grava dist/mi-modulo.js (ou escolha com -o arquivo.js)
npx habbui check dist/mi-modulo.js       # verifica qualquer módulo de um só arquivo (também os escritos à mão)
```

**Recomendamos compilar com `habbui build` (ou pelo menos rodar `habbui check`) antes de enviar ao Market**, porque ele gera
o único arquivo legível de que a revisão precisa e detecta os problemas que bloqueiam um envio.

Dois estilos de entrada são aceitos: um **`export default`** com o objeto da definição (preferido; a ferramenta adiciona
`Habbui.modules.register(…)`), ou nenhum `export default` e a própria entrada chamando `Habbui.modules.register({ … })`.
A definição tem que ser um literal de objeto (sem wrappers do tipo `defineModule()`) e `id`, `name` e `version`
strings literais: o Studio e o Market as leem sem executar código.

A saída é JavaScript normal, sem minificar: um cabeçalho com `id`, `name` e `version` (assim um arquivo auxiliar com seu
próprio `id:` não é lido por engano), cada arquivo-fonte sob um marcador `// caminho/do/arquivo.ts`, os imports de
`habbui` convertidos em `const { HPacket } = Habbui;` e `Habbui.modules.register(…)` no final. Os demais pacotes são
empacotados junto; o `habbui build` para com um erro se algum não puder ser (e com `pixi.js` ou módulos do Node). O
`habbui check` informa o que o Market bloqueia (linhas com mais de 1000 caracteres, código minificado ou ofuscado,
`eval`/`new Function`, um `import`/`export` sobrando, um segundo `network:`, mais de 512 KiB…) e avisa sobre caracteres
invisíveis; o `habbui build` já o executa (`--no-check` o ignora). Os comentários normais, inclusive JSDoc, não vão para o arquivo compilado (o esbuild só mantém `/*! … */`, `@license` e `@preserve`): escreva como `/*! … */` os que o revisor deve ver. A revisão do Market tem a última palavra. O esbuild é
uma dependência opcional (peer): o SDK não tem dependências em tempo de execução.

## Sessões (`ctx.net.authorize`)

Quando um módulo entra em um site com `ctx.net.authorize`, o Studio guarda o token no seu cofre. Se o login falhar, o `NetError` (`net-auth-failed`) traz um `detail` curto com o motivo; use-o para diagnosticar, nunca para ramificar.

Para donos de sites: alguns builds do Chromium (Ungoogled Chromium) voltam para `https://<id-da-extensão>.ch40m1umapp.qjz9zk/…` em vez de `https://<id-da-extensão>.chromiumapp.org/…`, então um site que valida `redirect_uri` deve aceitar os dois para os ids de extensão em que confia.

## Verificar o que o SDK suporta

As funções são detectadas com `typeof` (`ctx.room.drag`, `ctx.ui.layer`). As opções novas de funções que já existiam (palavras de `cursor` do arrasto, `onHover`, `onWheel`, `onDeactivate`, `gameHover`, `redraw: 'manual'` dos overlays) são ignoradas por versões antigas, então compare `Habbui.VERSION` (0.4.3 ou posterior; as anteriores a 0.4.3 informam `'0.1.0'`). Compare numericamente, não como texto (`'0.10.0' < '0.4.3'` como texto):

```js
const [maj, min, pat] = Habbui.VERSION.split('.').map(Number);
const hasHover = maj > 0 || min > 4 || (min === 4 && pat >= 3);
```

## Painéis de módulo

Os painéis criados com `ctx.ui.panel()` vêm com:

- **Alfinete**: um painel fixado continua visível mesmo quando os demais são ocultados pelo menu.
- **✕**: desliga o módulo inteiro (o mesmo que o seu interruptor no menu).
- O último painel que você toca passa para a frente dos demais. Eles podem ser arrastados, recolhidos e
  redimensionados, e lembram posição, tamanho, estado recolhido e se estão fixados.

## Registrar

No Studio, adicione o módulo à lista em `packages/studio/src/content.ts`. Fora do Studio:

```ts
import { modules } from 'habbui/modules';
modules.register(latencia);
await modules.start({ title: 'Meus módulos' });   // abre o gerenciador e inicia os ativos
```
