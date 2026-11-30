// Carga un módulo TypeScript de src/ en las pruebas: lo empaqueta con esbuild en memoria y lo importa.
// Cada carga es una instancia nueva (el comentario final evita que Node reutilice el módulo ya importado).
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

export async function loadTs(rel) {
  const entry = fileURLToPath(new URL(`../src/${rel}`, import.meta.url));
  const { outputFiles } = await build({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'neutral', mainFields: ['module', 'main'], conditions: ['import'], write: false, logLevel: 'silent' });
  const text = `${outputFiles[0].text}\n//${Math.random()}`;
  return import(`data:text/javascript;base64,${Buffer.from(text).toString('base64')}`);
}
