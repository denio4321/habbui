// Cliente falso con las formas que busca AvatarLocator. Los nombres de campo ofuscados son aleatorios en cada ejecución
// para demostrar que nada depende de ellos. Los métodos cuyo código fuente importa se construyen con new Function.
const rn = () => '_r' + Math.random().toString(16).slice(2, 16).padEnd(14, '0');
const cls = (src) => new Function(`return (${src})`)();
export const CLIENT = Symbol.for('habbui.client');

class HabboMap {
  constructor(entries = []) { this._dictionary = new Map(entries); }
  getValue(k) { return this._dictionary.get(k) ?? null; }
  get length() { return this._dictionary.size; }
}
class UserData {
  constructor(name, figure, type = 1) { this._n = name; this._f = figure; this._t = type; }
  get name() { return this._n; }
  get figure() { return this._f; }
  get type() { return this._t; }
}

/** opts: stepping (motor solo vía roomEngine), noUsers (sin datos de usuario), far (lienzo fuera de presupuesto), noRoot. */
export function makeClient(opts = {}) {
  const N = { dict: rn(), key: rn(), byIdx: rn(), getBy: rn(), udm: rn() };
  const users = new HabboMap([
    [3, new UserData('Ana', 'hr-1-1.hd-180-1')],
    [5, new UserData('Beto', 'hr-2-2.hd-180-2')],
    [7, new UserData('Mascota', 'pet-0', 2)],
    [9, new UserData('Denio', 'hr-3-3.hd-190-1')],
  ]);
  const UDM = cls(`class UDM {
    constructor(m){ this.${N.byIdx}=m; }
    updateFigure(e,r,t,i,s){let o=this.${N.getBy}(e);o!=null&&(o.figure=r,o.sex=t)}
    ${N.getBy}(e){return this.${N.byIdx}.getValue(e)??null}
  }`);
  class Session { constructor(roomId, u) { this.roomId = roomId; this[N.udm] = u; } }
  const sessions = new HabboMap([
    ['r5', new Session(5, new UDM(new HabboMap([[1, new UserData('Otro', 'x')]])))],
    ['r8', new Session(8, new UDM(users))],
  ]);
  const RSM = cls(`class RSM {
    constructor(d){ this.${N.dict}=d; }
    getSession(e){return this.${N.dict}.getValue(this.${N.key}(e))??null}
    ${N.key}(e){return 'r'+e}
  }`);
  const rsm = opts.noUsers ? { getSession() { return null; } } : new RSM(sessions);
  const sdm = { userName: 'Denio', roomSessionManager: rsm };
  const engine = {
    disposed: false, selectAvatar() {}, sessionDataManager: sdm, roomSessionManager: rsm,
    events: { addEventListener() {}, removeEventListener() {} },
  };
  const RoomUI = cls('class RoomUI { constructor(e){ this.e=e; } selectAvatar(){} get roomEngine(){ return this.e; } }');

  // RoomObjects: _id es el índice en la sala; la clave del mapa es el id de instancia (el de la vista).
  const RO = cls('class RO { constructor(id){ this._id=id; } getType(){return "user"} getModelController(){return {}} }');
  const mkObjs = (base) => {
    const m = new HabboMap();
    for (const idx of [3, 5, 7, 9]) m._dictionary.set(String(base + idx * 3), new RO(idx));
    m._dictionary.set('9999', { _id: 41, getType() { return 'furni'; } }); // sin getModelController: no es un usuario
    return m;
  };
  const mkScene = (name) => ({ name, children: [] });
  const mkRenderer = (scene, base) => {
    const canvas = { scene, [rn()]: null };
    const r = { createCanvas() {}, [rn()]: mkObjs(base), [rn()]: new HabboMap([['x', { getType() {} }]]) };
    r[rn()] = opts.far ? new Map([[1, canvas]]) : new HabboMap([['1', canvas]]);
    return r;
  };
  const scene1 = mkScene('canvas_scene'), scene2 = mkScene('canvas_scene');
  const renderer1 = mkRenderer(scene1, 1000), renderer2 = mkRenderer(scene2, 2000);

  // El motor lleva primero los dibujantes y luego, en el mismo nivel, un relleno mayor que el presupuesto del lienzo:
  // los lienzos (hijos de los dibujantes) quedarían detrás de más de 400 000 nodos.
  const engineBag = { renderers: [renderer1, renderer2] };
  if (opts.far) engineBag.filler = Array.from({ length: 450000 }, (_, i) => ({ i }));
  engine[rn()] = engineBag;

  const holderTarget = { deep: { deeper: opts.stepping ? { ui: new RoomUI(engine) } : { eng: engine } } };
  const habboAir = { noise: Array.from({ length: 50 }, (_, i) => ({ i, k: { j: i } })) };
  // Parecido a un motor pero con roomEngine: no debe tomarse por motor.
  habboAir.decoy = { selectAvatar() {}, sessionDataManager: {}, roomSessionManager: {}, roomEngine: null, events: { addEventListener() {} } };
  // Cada lectura de `holder` es una búsqueda de motor: así se cuentan.
  const state = { scene: scene1, engineSearches: 0 };
  Object.defineProperty(habboAir, 'holder', { enumerable: true, get() { state.engineSearches++; return holderTarget; } });

  const win = { Map, Set, ArrayBuffer, Node: class FakeNode {}, ...(opts.noRoot ? {} : { [CLIENT]: { root: habboAir } }) };
  const views = () => {
    const base = state.scene === scene1 ? 1000 : 2000;
    return [
      ...[3, 5, 7, 9].map((idx) => ({ id: String(base + idx * 3), kind: 'avatar' })),
      { id: '555', kind: 'avatar' }, // sin RoomObject
      { id: '9999', kind: 'object' },
      { id: '1', kind: 'room' },
    ];
  };
  return { win, engine, state, scene1, scene2, views, habboAir };
}

export const wait = async (ms = 50) => { await new Promise((r) => setTimeout(r, ms)); };
/** Espera (sondeando) a que la búsqueda en segundo plano termine. */
export async function settle(loc, until, max = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < max) { loc.avatars(); if (until()) return; await wait(20); }
}
