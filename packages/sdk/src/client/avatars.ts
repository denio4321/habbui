/**
 * Quién es cada avatar de la sala: id de la vista (instancia del sprite) -> índice en la sala, nombre y figura.
 *
 * La cadena, toda por la forma de los objetos y nunca por nombres (están ofuscados y cambian en cada build):
 *   1. Motor de sala: el objeto con `selectAvatar()`, `sessionDataManager`, `roomSessionManager` y `events.addEventListener`
 *      (o uno cuyo `roomEngine` es ese; el que tiene `roomEngine` no se toma por motor). Se busca desde la raíz del cliente.
 *   2. Dibujante de la sala: desde el motor, un objeto con `createCanvas()` que guarda en alguna colección un lienzo cuya
 *      `scene` es la sala principal (o el propio lienzo, y se toma su `container`). Va primero porque está mucho más cerca
 *      del motor que el lienzo (build 128, sala de 60 personas: ~60 000 nodos contra ~310 000).
 *   3. El HabboMap del dibujante con valores `getType`/`getModelController` es el mapa de objetos de sala, por id de
 *      instancia (el id de la vista); `ro._id` de cada uno es el índice del usuario en la sala.
 *   4. Nombre y figura: el gestor de sesiones tiene un HabboMap de sesiones; cada sesión guarda un gestor de datos de
 *      usuario con `updateFigure()`, y el HabboMap de usuarios sale de leer el código de ese método. Si no se alcanza,
 *      se devuelven solo id e índice.
 *
 * Solo lectura: no parchea nada ni toca paquetes. La búsqueda es en anchura, cede el hilo cada ~6 ms y es única.
 */
type Any = any;

export type AvatarState = 'pending' | 'ok' | 'missing';

/** Un avatar de la sala. `name` y `figure` solo si los datos de usuario de la sesión son alcanzables. */
export interface RoomAvatar {
  /** Id de la vista del avatar (el de `room.objects()`). */
  id: string;
  /** Índice del usuario en la sala. */
  roomIndex: number;
  name?: string;
  figure?: string;
}

/** Estado de la localización, para paneles de diagnóstico. */
export interface AvatarsStatus {
  engine: AvatarState;
  renderer: AvatarState;
  session: AvatarState;
  /** Nodos recorridos y milisegundos de la última búsqueda. */
  nodes: number;
  ms: number;
}

export interface AvatarLocatorDeps {
  win: Any;
  /** Raíz del cliente (clientRootOf); null mientras no exista. */
  root: () => Any | null;
  /** La sala principal. */
  scene: () => Any | undefined;
  /** Vistas de la sala; solo importan las de tipo avatar. */
  objects: () => Array<{ id: string; kind: string }>;
}

const ENGINE_BUDGET = 300000, MAP_BUDGET = 400000, RETRY_MS = 10000, SLOW_RETRY_MS = 60000, FAST_TRIES = 6, PICK_MS = 500;

const fnSrc = (f: Any): string => { try { return Function.prototype.toString.call(f); } catch { return ''; } };
const lower = (s: unknown): string => String(s == null ? '' : s).toLowerCase();

// updateFigure(e,r,…){let o=this.X(e);o!=null&&(o.figure=r…  -> 'X'
const pickCallee = (src: string): string | null => /\{\s*let\s+([\w$]+)\s*=\s*this\.([\w$]+)\(\s*[\w$]+\s*\)/.exec(String(src))?.[2] ?? null;
// …{return this.X.getValue(…)…} -> 'X'
const pickDictField = (src: string): string | null => /this\.([\w$]+)\.getValue\(/.exec(String(src))?.[1] ?? null;

export class AvatarLocator {
  readonly #d: AvatarLocatorDeps;
  #dead = false;
  #engine: Any = null;
  #sdm: Any = null;
  #rsm: Any = null;
  #scene: Any = null;
  #renderer: Any = null;
  #objDict: Any = null;
  #busy: Promise<void> | null = null;
  #engineTries = 0;
  #engineFailed = false;
  #mapFailed = false;
  #nextEngine = 0;
  #nextMap = 0;
  #nodes = 0;
  #ms = 0;
  #session: AvatarState = 'pending';
  #pick: { dict: Any; at: number } | null = null;
  readonly #dicts = new WeakMap<object, Any>();

  constructor(deps: AvatarLocatorDeps) { this.#d = deps; }

  /** Lo que se sabe ahora mismo; si falta algo, lanza (o mantiene) una única búsqueda en segundo plano. Nunca lanza. */
  avatars(): RoomAvatar[] {
    try {
      if (this.#dead) return [];
      const scene = this.#d.scene();
      this.#sync(scene);
      if (!scene || !this.#d.root()) return [];
      if (!this.#engineOk() || !this.#objDict) { this.#start(scene); if (!this.#objDict || !this.#engineOk()) return []; }
      const c = this.#current();
      this.#session = c ? 'ok' : 'missing';
      const out: RoomAvatar[] = [];
      for (const v of this.#d.objects()) {
        if (v.kind !== 'avatar') continue;
        const ro = this.#get(this.#objDict, v.id);
        const idx = ro && ro._id;
        if (!Number.isInteger(idx)) continue;
        if (!c) { out.push({ id: v.id, roomIndex: idx }); continue; }
        const u = this.#get(c.dict, idx);
        if (!u || u.type !== 1) continue; // mascotas y bots fuera
        out.push({ id: v.id, roomIndex: idx, name: u.name, figure: u.figure });
      }
      return out;
    } catch { return []; }
  }

  avatar(id: string): RoomAvatar | null {
    try { const s = String(id); return this.avatars().find((a) => a.id === s) ?? null; } catch { return null; }
  }

  avatarsStatus(): AvatarsStatus {
    let session = this.#session;
    try {
      if (this.#engineOk() && this.#objDict) session = this.#current() ? 'ok' : 'missing';
      else if (!this.#engineOk()) session = 'pending';
    } catch { /* se queda con el último */ }
    const engine: AvatarState = this.#engineOk() ? 'ok' : this.#engineFailed ? 'missing' : 'pending';
    const renderer: AvatarState = this.#objDict ? 'ok' : this.#mapFailed ? 'missing' : 'pending';
    return { engine, renderer, session, nodes: this.#nodes, ms: this.#ms };
  }

  /** Suelta todo; las búsquedas en curso terminan solas. */
  dispose(): void { this.#dead = true; this.#reset(true); }

  // ---------- estado ----------

  #engineOk(): boolean { return !!this.#engine && this.#engine.disposed !== true; }

  #reset(engine: boolean): void {
    this.#objDict = this.#renderer = null; this.#pick = null; this.#mapFailed = false; this.#nextMap = 0;
    if (engine) { this.#engine = this.#sdm = this.#rsm = null; this.#session = 'pending'; }
  }

  /** Motor destruido o sala distinta: se descarta lo que dependía de ello. */
  #sync(scene: Any): void {
    if (this.#engine && this.#engine.disposed === true) { this.#reset(true); this.#engineFailed = false; this.#engineTries = 0; this.#nextEngine = 0; }
    if (scene !== this.#scene) { this.#scene = scene; this.#reset(false); }
  }

  // ---------- búsqueda ----------

  #start(scene: Any): void {
    if (this.#busy || this.#dead) return;
    const now = Date.now();
    if (!this.#engineOk() ? now < this.#nextEngine : now < this.#nextMap) return;
    this.#busy = this.#run(scene).catch(() => { /* nunca al llamador ni al cliente */ }).finally(() => { this.#busy = null; });
  }

  async #run(scene: Any): Promise<void> {
    const stats = { nodes: 0 }, t0 = performance.now();
    try {
      const fresh = () => !this.#dead && scene === this.#d.scene();
      if (!this.#engineOk()) {
        const root = this.#d.root();
        if (!root) return;
        const hit = await this.#find(root, (o) => this.#isEngineOrHolder(o), { budget: ENGINE_BUDGET, isAlive: () => !this.#dead, stats });
        if (this.#dead) return;
        const engine = hit && (this.#isEngine(hit) ? hit : hit.roomEngine);
        if (!engine) {
          this.#engineFailed = ++this.#engineTries >= FAST_TRIES || this.#engineFailed;
          this.#nextEngine = Date.now() + (this.#engineTries < FAST_TRIES ? RETRY_MS : SLOW_RETRY_MS);
          return;
        }
        this.#engineFailed = false; this.#engineTries = 0;
        this.#engine = engine;
        const sdm = engine.sessionDataManager, rsm = engine.roomSessionManager;
        this.#sdm = sdm && typeof sdm.userName === 'string' ? sdm : null;
        this.#rsm = rsm && typeof rsm.getSession === 'function' ? rsm : null;
      }
      if (!fresh()) return; // la sala cambió mientras se buscaba el motor: la siguiente llamada busca la nueva
      if (this.#objDict) return;
      const map = await this.#locateMap(scene, fresh, stats);
      if (!fresh()) return;
      if (map) { this.#renderer = map.renderer; this.#objDict = map.dict; this.#mapFailed = false; }
      else { this.#mapFailed = true; this.#nextMap = Date.now() + RETRY_MS; }
    } finally { this.#nodes = stats.nodes; this.#ms = Math.round(performance.now() - t0); }
  }

  async #locateMap(scene: Any, isAlive: () => boolean, stats: { nodes: number }): Promise<{ renderer: Any; dict: Any } | null> {
    // Primero el dibujante (createCanvas) que guarda el lienzo de esta sala; el lienzo mismo también vale.
    const ownsScene = (o: Any) => typeof o.createCanvas === 'function'
      && Object.values(o).some((v) => { const it = this.#values(v); return !!it && it.some((c: Any) => c && c.scene === scene); });
    const isCanvas = (o: Any) => o.scene === scene && o.container && typeof o.container.createCanvas === 'function';
    const s = { nodes: 0 };
    const hit = await this.#find(this.#engine, (o) => ownsScene(o) || isCanvas(o), { budget: MAP_BUDGET, isAlive, stats: s });
    stats.nodes += s.nodes;
    if (!hit) return null;
    const renderer = typeof hit.createCanvas === 'function' ? hit : hit.container;
    const dict = Object.values(renderer).find((v) => this.#isHabboMap(v)
      && this.#entries(v).some(([, ro]) => ro && typeof ro.getType === 'function' && typeof ro.getModelController === 'function'));
    return dict ? { renderer, dict } : null;
  }

  #isEngine(o: Any): boolean {
    return typeof o.selectAvatar === 'function' && 'sessionDataManager' in o && 'roomSessionManager' in o && !('roomEngine' in o)
      && !!o.events && typeof o.events.addEventListener === 'function';
  }
  #isEngineOrHolder(o: Any): boolean {
    return this.#isEngine(o) || !!(o.roomEngine && typeof o.roomEngine === 'object' && this.#isEngine(o.roomEngine));
  }

  // Anchura por valores propios enumerables, Maps, Sets y arrays. Cede el hilo cada ~6 ms. Los nodos de Pixi, los DOM, los
  // buffers y la ventana nunca son lo buscado y son enormes: no se entra.
  async #find(start: Any, pred: (o: Any) => boolean, { budget, isAlive, stats }: { budget: number; isAlive: () => boolean; stats: { nodes: number } }): Promise<Any | null> {
    const win = this.#d.win, ctor = (n: string): Any => win?.[n] ?? (globalThis as Any)[n];
    const MapC = ctor('Map'), SetC = ctor('Set'), BufC = ctor('ArrayBuffer'), NodeC = ctor('Node');
    const inst = (o: Any, C: Any) => typeof C === 'function' && o instanceof C;
    const seen = new WeakSet<object>(), q: Any[] = [start];
    let n = 0, t0 = performance.now();
    try {
      for (let i = 0; i < q.length && n < budget; i++) {
        const o = q[i];
        if (!o || typeof o !== 'object' || seen.has(o)) continue;
        seen.add(o); n++;
        if (ArrayBuffer.isView(o) || inst(o, BufC) || inst(o, NodeC) || o === win) continue;
        if ('worldTransform' in o) continue;
        try { if (pred(o)) return o; } catch { /* getter que lanza */ }
        try {
          if (inst(o, MapC)) { for (const [k, v] of o) q.push(k, v); }
          else if (inst(o, SetC) || Array.isArray(o)) { for (const v of o) q.push(v); }
          else for (const k of Object.keys(o)) { let v: Any; try { v = o[k]; } catch { continue; } if (v && typeof v === 'object') q.push(v); }
        } catch { /* proxy raro */ }
        if (performance.now() - t0 > 6) { await new Promise((r) => setTimeout(r, 0)); if (!isAlive()) return null; t0 = performance.now(); }
      }
      return null;
    } finally { stats.nodes = n; }
  }

  // ---------- colecciones del cliente ----------

  #isMap(v: Any): boolean {
    try { const M = this.#d.win?.Map ?? Map; return v instanceof M || Object.prototype.toString.call(v) === '[object Map]'; } catch { return false; }
  }
  #isHabboMap(o: Any): boolean {
    try { return !!o && this.#isMap(o._dictionary) && typeof o.getValue === 'function'; } catch { return false; }
  }
  #entries(m: Any): Array<[Any, Any]> {
    try { if (m && m._dictionary && typeof m._dictionary.entries === 'function') return [...m._dictionary.entries()]; } catch { /* sigue */ }
    const out: Array<[Any, Any]> = [];
    try { for (let i = 0; i < m.length; i++) out.push([m.getKey(i), m.getWithIndex(i)]); } catch { /* sigue */ }
    return out;
  }
  /** Valores de una colección (HabboMap, Map, Set o array); null si no lo es. */
  #values(v: Any): Any[] | null {
    if (!v || typeof v !== 'object') return null;
    if (this.#isHabboMap(v)) return this.#entries(v).map(([, x]) => x);
    if (this.#isMap(v)) return [...v.values()];
    const S = this.#d.win?.Set ?? Set;
    if (v instanceof S || Array.isArray(v)) return [...v];
    return null;
  }
  #get(m: Any, k: Any): Any {
    try { return m.getValue(k) ?? (typeof k === 'number' ? m.getValue(String(k)) : null) ?? null; } catch { /* sigue */ }
    try { return m._dictionary.get(k) ?? null; } catch { return null; }
  }

  // ---------- sesión y datos de usuario ----------

  #sessions(): Any[] {
    const rsm = this.#rsm;
    if (!rsm) return [];
    let d: Any = null;
    try {
      const f = pickDictField(fnSrc(rsm.getSession));
      if (f) d = rsm[f];
      if (!this.#isHabboMap(d)) d = Object.values(rsm).find((v) => this.#isHabboMap(v) && this.#entries(v).some(([, s]) => s && typeof s === 'object' && 'roomId' in s));
    } catch { /* sin sesiones */ }
    return this.#isHabboMap(d) ? this.#entries(d).map((e) => e[1]).filter(Boolean) : [];
  }

  #udmOf(s: Any): Any { try { return Object.values(s).find((v: Any) => v && typeof v.updateFigure === 'function') ?? null; } catch { return null; } }

  #userDict(udm: Any): Any {
    if (!udm) return null;
    if (this.#dicts.has(udm)) return this.#dicts.get(udm);
    let d: Any = null;
    try {
      const callee = pickCallee(fnSrc(udm.updateFigure));
      const f = callee && typeof udm[callee] === 'function' ? pickDictField(fnSrc(udm[callee])) : null;
      if (f) d = udm[f];
      if (!this.#isHabboMap(d)) {
        d = Object.values(udm).find((v) => {
          if (!this.#isHabboMap(v)) return false;
          const es = this.#entries(v);
          return es.length > 0 && es.every(([k, u]) => Number.isInteger(Number(k)) && u && typeof u.name === 'string' && typeof u.figure === 'string');
        }) ?? null;
      }
    } catch { d = null; }
    if (d) this.#dicts.set(udm, d);
    return d;
  }

  /** Usuarios de la sala actual: la sesión que contiene tu nombre; si no, la última con lista de usuarios. */
  #current(): { dict: Any } | null {
    const now = Date.now();
    if (this.#pick && now - this.#pick.at < PICK_MS) return this.#pick;
    const me = lower(this.#sdm && this.#sdm.userName);
    let pick: { dict: Any; at: number } | null = null;
    for (const s of this.#sessions()) {
      const dict = this.#userDict(this.#udmOf(s));
      if (!dict) continue;
      pick = { dict, at: now };
      if (me && this.#entries(dict).some(([, u]) => u && lower(u.name) === me)) break;
    }
    return (this.#pick = pick);
  }
}
