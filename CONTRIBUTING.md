# Contributing

Thanks for helping with Habbui. Bug reports, packet names, modules and fixes are all welcome.

## Setup

```bash
npm install
npm run build        # SDK + Studio
npm test             # SDK tests
npm run typecheck
npm run dev          # Studio with hot reload (load packages/studio/dist-dev once in chrome://extensions)
npm run site -- --serve   # the website, as published, on http://localhost:5182
```

Node 20 or newer. No runtime dependencies: please don't add any to `packages/sdk`.

## What goes where

| Path | |
| --- | --- |
| `packages/sdk` | The `habbui` npm package. Public API changes need docs (README in en/es/pt) and a CHANGELOG entry. |
| `packages/studio` | The Chrome extension and its built-in modules. |
| `examples/modules` | Installable modules (one `.js` file each) and their tests. |
| `docs` | Guides, in English with `.es.md` and `.pt.md` versions. |
| `site` | habbui.deniolabs.dev. |

## Rules of thumb

- **Never rely on obfuscated client names** (`_r…`, `_i…`). They change with every client build. Find things through
  public names or the shape of the code, as `packages/sdk/src/client/bridge.ts` does.
- **Packet headers change with every build.** New packet names go in `packages/studio/src/packet-names.ts`, only after
  confirming them live (action in the client → packet observed), with the build they were seen on.
- **Don't write to the client's sprites** unless you restore them the same frame: Habbo recycles sprite instances
  between objects.
- **Nothing that sends packets on behalf of the user without them asking.** Modules are local by default.
- **No credentials, tokens or personal data** in code, tests, logs or issues.

## Commits and pull requests

- Commit messages in English, [Conventional Commits](https://www.conventionalcommits.org/): `feat(sdk): …`,
  `fix(studio): …`, `docs: …`, `perf(examples): …`.
- Keep pull requests focused. Run `npm run build`, `npm test` and `npm run typecheck` before opening one.
- For anything visible in the game, include a screenshot or a short clip, and the client build you tested on
  (for example `114_classic-js-a1a5852f502f`).

## Licence

By contributing you agree that your contributions are licensed under the [MIT licence](LICENSE).
