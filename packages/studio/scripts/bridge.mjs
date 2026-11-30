// Genera el puente (mundo aislado) a partir de src/fetch-bridge.js: le inyecta el canal de esta build y la lista de
// operaciones del RPC, que sale de `RPC_OPS` en src/lib/policy.ts (una sola fuente, solo lectura).
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));

export async function rpcOps() {
  const { outputFiles } = await build({ entryPoints: [here('../src/lib/policy.ts')], bundle: true, format: 'esm', platform: 'neutral', mainFields: ['module', 'main'], conditions: ['import'], write: false, logLevel: 'silent' });
  const mod = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`);
  return [...mod.RPC_OPS];
}

/** Código del puente para una build: `channel` identifica la build; los mensajes de otro canal se ignoran. */
export async function makeBridge(channel, ops) {
  const src = readFileSync(here('../src/fetch-bridge.js'), 'utf8');
  const out = src.replaceAll('__HABBUI_CHANNEL__', channel).replaceAll('__HABBUI_OPS__', JSON.stringify(ops ?? await rpcOps()));
  if (/__HABBUI_(CHANNEL|OPS)__/.test(out)) throw new Error('fetch-bridge.js: faltan marcadores por sustituir');
  return out;
}
