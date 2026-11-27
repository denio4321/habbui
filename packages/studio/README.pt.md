# Habbui Studio

[English](README.md) · [Español](README.es.md) · Português

Extensão do Chrome no estilo do G-Earth para o cliente HTML5 do Habbo, construída com o SDK [`habbui`](../sdk). Não
precisa de G-Earth nem de proxy: funciona dentro do próprio cliente.

Observação: a interface do Studio está em espanhol. Onde é preciso encontrar um controle, o rótulo literal aparece
entre parênteses.

## Instalar

```bash
npm install
npm run build
```

No Chrome: `chrome://extensions` → **Modo do desenvolvedor** ("Modo de desarrollador") → **Carregar sem compactação**
("Cargar descomprimida") → `packages/studio/dist`. Entre no hotel com **Play in browser**. Depois de mudar o código:
`npm run build`, ↻ no cartão da extensão e recarregue o jogo.

## Módulos integrados

O **botão com o ícone** na borda esquerda (ou **Alt+H**) abre o menu do Studio: um interruptor por módulo, outro para
mostrar ou ocultar todos os painéis e a seção **Instalar módulo** ("Instalar módulo"; arquivo `.js`, código colado ou
URL). Cada painel de módulo tem um **alfinete** (continua visível mesmo que você oculte os demais) e um **✕** (desliga
o módulo). O estado é salvo entre sessões; os overlays do quarto continuam visíveis ao ocultar os painéis.

| Módulo | |
| --- | --- |
| **Packet logger** | Pacotes descriptografados nos dois sentidos, com bytes e a expressão G-Earth exata. Filtro, pausa, copiar. |
| **Packet injector** | Envia expressões G-Earth (`{h:2103}{i:1}`, `{out:Nome}{s:"x"}` ou bytes) ao servidor ou ao cliente. Com histórico. |
| **Room inspector** | Id sobre cada objeto desenhado no quarto e um retângulo nos avatares. |

O SDK fica disponível no console do frame do cliente como `window.Habbui`.

## Desenvolver com recarga automática

```bash
npm run dev
```

Carregue a extensão de desenvolvimento **uma única vez**: `chrome://extensions` → Carregar sem compactação →
`packages/studio/dist-dev` (remova a versão normal enquanto usar esta). A partir daí, ao salvar:

- **Um módulo do Studio** (`src/`): é substituído a quente. O jogo não recarrega; você continua no quarto.
- **O SDK** (`packages/sdk/src/`): a extensão e a aba do jogo recarregam sozinhas.

A extensão de desenvolvimento também tem um service worker que escuta em `localhost:5199`. A versão normal não inclui
nada disso.

## Adicionar um módulo

Crie `src/modules/meu-modulo.ts` (veja [docs/modules.pt.md](../../docs/modules.pt.md)), registre-o em
`src/content.ts` e compile de novo.

## Nomes de pacotes

`src/packet-names.ts` tem os headers identificados na build atual. Eles mudam a cada versão do cliente.
