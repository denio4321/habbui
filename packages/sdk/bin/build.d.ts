export interface Finding { code: string; severity: 'block' | 'warn'; line: number; detail: string }
export interface BuildResult { code: string; id: string; name: string; version: string; bytes: number; findings: Finding[] }
export class BuildError extends Error {}
/** Carga esbuild desde el proyecto del autor y, si no, desde el SDK. Lanza BuildError si falta. */
export function loadEsbuild(cwd?: string): any;
export function esbuildParser(esbuild: any): (source: string) => string | undefined;
/** Compila el proyecto de módulo con entrada `entry` en un solo archivo JavaScript. Solo Node. */
export function buildModule(opts: { entry: string; cwd?: string; esbuild?: any }): Promise<BuildResult>;
