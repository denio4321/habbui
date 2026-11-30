# Habbui Studio

[English](README.md) · [Español](README.es.md) · Português

Extensão do Chrome no estilo do G-Earth para o cliente HTML5 do Habbo, construída com o SDK [`habbui`](../sdk). Não
precisa de G-Earth nem de proxy: funciona dentro do próprio cliente.

Observação: a interface do Studio está em espanhol. Onde é preciso encontrar um controle, o rótulo literal aparece
entre parênteses.

## Instalar

**Pela Chrome Web Store** (recomendado): instale o *Habbui Studio* e entre no hotel com **Play in browser**. A página da
loja ainda não foi publicada; até lá, use o ZIP do GitHub.

**Os módulos de terceiros precisam de uma chave.** Os módulos que você mesmo instala (arquivo, URL, código colado ou
catálogo) rodam como *scripts de usuário* do Chrome, e o Chrome pede permissão: `chrome://extensions` → Habbui Studio →
**Detalhes** → ative **Permitir scripts de usuário** (assim o Chrome chama em português do Brasil). Ao instalar o Studio
pela primeira vez abre-se um guia ilustrado curto (`welcome.html`) que leva você a essa página e percebe sozinho que
foi ativado. Depois, se você tentar instalar um módulo de terceiros com a chave desligada, o menu do Studio mostra um
aviso com um botão **Activar** que abre a mesma página, espera e termina a instalação por você (**¿No lo encuentras?**
reabre o guia). Se o Chrome não perceber, o guia oferece **Recargar Studio**, que reinicia apenas a extensão. Os módulos integrados (packet logger
e injetor) funcionam com a chave desligada. Requer Chrome 138 ou superior.

Ao instalar um módulo, o Studio abre uma janela de revisão com o código completo, a origem e o aviso, e não registra
nada até você aceitar ali.

**Pelo GitHub (canal para desenvolvedores):** baixe `habbui-studio-X.Y.Z.zip` nas
[releases](https://github.com/denio4321/habbui/releases) (tags `studio-vX.Y.Z`), descompacte e carregue em
`chrome://extensions` → **Modo do desenvolvedor** ("Modo de desarrollador") → **Carregar sem compactação** ("Cargar
descomprimida"). Tem um id de extensão diferente do da loja e não se atualiza sozinho. Ou compile a partir do código:

```bash
npm install
npm run build
```

e carregue `packages/studio/dist`. Depois de mudar o código: `npm run build`, ↻ no cartão da extensão e recarregue o
jogo. O build falha se algum arquivo de `dist` contiver `new Function`, `eval(` ou o código de recarga a quente.

### Vindo da versão anterior (módulos na página do jogo)

As versões antigas guardavam o código dos módulos instalados no armazenamento da página do jogo. Se o Studio os
encontrar ali, o menu mostra **"Tienes N módulos de la versión anterior"** com um botão **Migrar**: abre a janela de
revisão em modo lote e, ao terminar, apaga a cópia antiga. Para passar da cópia descompactada para a da loja: remova a
descompactada, instale a da loja e clique em **Migrar**.

## Módulos integrados

O **botão com o ícone** na borda esquerda (ou **Alt+H**) abre o menu do Studio: um interruptor por módulo, outro para
mostrar ou ocultar todos os painéis e a seção **Instalar módulo** ("Instalar módulo"; arquivo `.js`, código colado ou
URL). Cada painel de módulo tem um **alfinete** (continua visível mesmo que você oculte os demais) e um **✕** (desliga
o módulo). O estado é salvo entre sessões; os overlays do quarto continuam visíveis ao ocultar os painéis.

| Módulo | |
| --- | --- |
| **Packet logger** | Pacotes descriptografados nos dois sentidos, com bytes e a expressão G-Earth exata. Filtro, pausa, copiar. |
| **Packet injector** | Envia expressões G-Earth (`{h:2103}{i:1}`, `{out:Nome}{s:"x"}` ou bytes) ao servidor ou ao cliente. Com histórico. |

Estes dois são os únicos módulos integrados. Todo o resto são demos que você instala pelo catálogo (marcadas **Demo**), por exemplo **Fluidos** e **Room inspector** (id sobre cada objeto desenhado no quarto e um retângulo nos avatares). Se você usava o inspetor integrado antigo, o menu oferece uma vez instalá-lo pelo catálogo.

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
