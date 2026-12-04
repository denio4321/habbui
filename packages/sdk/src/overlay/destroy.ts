/**
 * Destruye un nodo y sus hijos. destroy() sin argumentos libera el contexto PROPIO de un Graphics y deja en paz
 * el compartido y las texturas; `{ children: true }` no liberaba ninguno y `context: true` destruiría también el compartido.
 */
export function destroyTree(node: any): void {
  if (Array.isArray(node.children)) for (const k of [...node.children]) destroyTree(k);
  if (!node.destroyed) node.destroy();
}
