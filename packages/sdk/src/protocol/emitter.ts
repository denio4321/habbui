/** EventEmitter mínimo con la forma del de Node (on/once/off/emit/eventNames), sin dependencias. */
export class Emitter {
  #l = new Map<string | symbol, Array<(...a: any[]) => void>>();
  on(ev: string | symbol, fn: (...a: any[]) => void): this { (this.#l.get(ev) ?? this.#l.set(ev, []).get(ev)!).push(fn); return this; }
  addListener(ev: string | symbol, fn: (...a: any[]) => void): this { return this.on(ev, fn); }
  once(ev: string | symbol, fn: (...a: any[]) => void): this {
    const w = (...a: any[]) => { this.off(ev, w); fn(...a); };
    return this.on(ev, w);
  }
  off(ev: string | symbol, fn: (...a: any[]) => void): this {
    const a = this.#l.get(ev); if (a) { const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1); }
    return this;
  }
  removeListener(ev: string | symbol, fn: (...a: any[]) => void): this { return this.off(ev, fn); }
  removeAllListeners(ev?: string | symbol): this { ev === undefined ? this.#l.clear() : this.#l.delete(ev); return this; }
  emit(ev: string | symbol, ...args: any[]): boolean {
    const a = this.#l.get(ev); if (!a?.length) return false;
    for (const fn of [...a]) { try { fn(...args); } catch (e) { console.error('[habbui]', e); } }
    return true;
  }
  eventNames(): Array<string | symbol> { return [...this.#l.keys()].filter((k) => this.#l.get(k)!.length > 0); }
  listenerCount(ev: string | symbol): number { return this.#l.get(ev)?.length ?? 0; }
}
