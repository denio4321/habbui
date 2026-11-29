// The room, drawn by braindance's engine (the AIR client's RoomEngine compiled to WebAssembly).
// Adapted from braindance/viewer/src/engine.ts and display.ts so the demo can embed it in a static
// page: the engine package lives in demo/engine/ and everything it would ask of www.habbo.* is
// frozen in demo/data/, served as if it were braindance's /habbo/ proxy.

type EngineModule = typeof import('../../../../braindance/viewer/public/braindance-engine/braindance_engine.js');
type BraindanceRoom = EngineModule['BraindanceRoom']['prototype'];

export interface RoomBitmap {
  readonly id: number;
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
}

interface RoomFrame {
  readonly x: number;
  readonly y: number;
  readonly scale: number;
  readonly added: RoomBitmap[];
  readonly removed: Uint32Array;
  readonly sprites: Float64Array;
  readonly chat: Float64Array;
}

export const CATEGORY = { unit: 100, furni: 10, wall: 20 } as const;

// Flash's blend modes as canvas compositing (display.ts)
const BLEND: GlobalCompositeOperation[] = [
  'source-over', 'source-over', 'multiply', 'screen', 'lighten', 'darken', 'difference', 'lighter',
  'source-over', 'difference', 'destination-in', 'destination-out', 'overlay', 'hard-light',
];
const STRIDE = 6;

export interface EngineOptions {
  /** Base URL of the engine package (braindance_engine.js and its .wasm). */
  engineUrl: string;
  /** The .wasm, if the caller already downloaded it (to show progress). */
  wasm?: ArrayBuffer;
  /** Base that stands in for braindance's /habbo/ proxy: <base><host>/<path>. */
  gamedataUrl: string;
  /** The AIR client's local_include/ files. */
  localIncludeUrl: string;
  hotel: string;
  /** Keep downloaded libraries in IndexedDB (default true). */
  cache?: boolean;
}

export class Engine {
  private room: BraindanceRoom | null = null;
  private bitmaps = new Map<number, HTMLCanvasElement>();
  private frame: RoomFrame | null = null;
  private width = 1;
  private height = 1;

  private opening = 0;

  async open(opts: EngineOptions) {
    const id = ++this.opening;
    const module: EngineModule = await import(/* @vite-ignore */ new URL('braindance_engine.js', opts.engineUrl).href);
    await module.default({ module_or_path: opts.wasm ?? new URL('braindance_engine_bg.wasm', opts.engineUrl).href });
    const renderer = await module.HabboRenderer.create({
      hotel: opts.hotel,
      textsHotel: opts.hotel,
      dbName: opts.cache === false ? null : `habbui-demo-${opts.hotel}`,
      proxies: { gamedata: opts.gamedataUrl },
      localIncludeUrl: opts.localIncludeUrl,
    });
    // A later open() (retry without cache) wins over one that finishes late
    if (id !== this.opening || this.room) return;
    this.room = module.BraindanceRoom.create(renderer, this.width, this.height);
    this.room.setZoom(1, this.width / 2, this.height / 2);
  }

  close() {
    this.room?.free();
    this.room = null;
    this.bitmaps.clear();
    this.frame = null;
  }

  get ready() {
    return this.room?.isReady() ?? false;
  }

  addLines(text: string) {
    this.room?.addLines(text);
  }

  resize(width: number, height: number) {
    if (width === this.width && height === this.height) return;
    this.width = width;
    this.height = height;
    this.room?.resize(width, height);
  }

  get size(): [number, number] {
    return [this.width, this.height];
  }

  update(t: number): boolean {
    const frame = this.room?.update(t) as RoomFrame | undefined;
    if (!frame) return false;
    for (const id of frame.removed) { this.bitmaps.delete(id); this.trims.delete(id); }
    for (const b of frame.added) {
      const c = document.createElement('canvas');
      c.width = b.width;
      c.height = b.height;
      c.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(b.data), b.width, b.height), 0, 0);
      this.bitmaps.set(b.id, c);
      this.trims.set(b.id, trim(b.data, b.width, b.height));
    }
    this.frame = frame;
    return true;
  }

  /** New bitmaps in the last frame: while the engine is still loading libraries they keep coming. */
  get added() {
    return this.frame?.added.length ?? 0;
  }

  mouse(type: 'mouseDown' | 'mouseMove' | 'mouseUp' | 'click', x: number, y: number, down: boolean) {
    this.room?.mouse(type, x, y, false, false, false, down);
  }

  screenOffset(): [number, number] | null {
    const o = this.room?.screenOffset();
    return o ? [o[0], o[1]] : null;
  }

  setScreenOffset(x: number, y: number) {
    this.room?.setScreenOffset(x, y);
  }

  roomBounds(): [number, number, number, number] | null {
    const b = this.room?.roomBounds();
    return b && b[2] > 0 && b[3] > 0 ? [b[0], b[1], b[2], b[3]] : null;
  }

  objectBounds(id: number, category: number): [number, number, number, number] | null {
    const b = this.room?.objectBounds(id, category);
    return b ? [b[0], b[1], b[2], b[3]] : null;
  }

  /**
   * What an object visibly occupies, [x0, y0, x1, y1] in engine px: its sprites as drawn, trimmed to
   * their opaque pixels, without shadows (faint or multiplied sprites). Like the room inspector's box,
   * which hugs the avatar instead of its shadow. Falls back to the engine's own bounds.
   */
  solidBox(id: number, category: number): [number, number, number, number] | null {
    const b = this.objectBounds(id, category);
    const frame = this.frame;
    if (!b || !frame) return b ? [b[0], b[1], b[0] + b[2], b[1] + b[3]] : null;
    const s = frame.sprites;
    const groups = new Map<number, { full: number[]; solid: number[] | null }>();
    for (let i = 0; i < s.length; i += STRIDE) {
      const bitmap = this.bitmaps.get(s[i]);
      if (!bitmap || s[i + 3] <= 0) continue;
      const x = frame.x + s[i + 1] * frame.scale, y = frame.y + s[i + 2] * frame.scale;
      const g = groups.get(s[i + 5]) ?? { full: [Infinity, Infinity, -Infinity, -Infinity], solid: null };
      g.full = [Math.min(g.full[0], x), Math.min(g.full[1], y), Math.max(g.full[2], x + bitmap.width), Math.max(g.full[3], y + bitmap.height)];
      const trim = s[i + 3] > 0.5 && s[i + 4] <= 1 ? this.opaque(s[i], bitmap) : null;
      if (trim) {
        const box = [x + trim[0], y + trim[1], x + trim[2], y + trim[3]];
        g.solid = g.solid ? [Math.min(g.solid[0], box[0]), Math.min(g.solid[1], box[1]), Math.max(g.solid[2], box[2]), Math.max(g.solid[3], box[3])] : box;
      }
      groups.set(s[i + 5], g);
    }
    let best: number[] | null = null;
    let bestD = 4;
    for (const g of groups.values()) {
      const d = Math.abs(g.full[0] - b[0]) + Math.abs(g.full[1] - b[1]) + Math.abs(g.full[2] - (b[0] + b[2])) + Math.abs(g.full[3] - (b[1] + b[3]));
      if (d < bestD && g.solid) { bestD = d; best = g.solid; }
    }
    return best ? [best[0], best[1], best[2], best[3]] : [b[0], b[1], b[0] + b[2], b[1] + b[3]];
  }

  // The opaque part of each bitmap, measured once on upload from its RGBA (bitmaps never change)
  private trims = new Map<number, [number, number, number, number] | null>();
  private opaque(id: number, _c: HTMLCanvasElement) {
    return this.trims.get(id) ?? null;
  }

  /** Room index, feet x and top of the figure, per user. */
  unitTops(): Float64Array {
    return this.room?.unitTops() ?? new Float64Array();
  }

  takeEvents(): { type: string; id?: number; category?: number }[] {
    return (this.room?.takeEvents() ?? []) as { type: string; id?: number; category?: number }[];
  }

  /**
   * The last frame on `ctx`, each engine pixel `k` canvas pixels (k a whole number, so the room's
   * pixels stay square), over `bg`. Same order and blending as the viewer's RoomDisplay.
   */
  draw(ctx: CanvasRenderingContext2D, k: number, bg: string | null) {
    const frame = this.frame;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    if (bg === null) ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    else {
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    }
    if (!frame) return ctx.restore();
    const background = this.room?.roomBackgroundColor() ?? 0;
    if (background !== 0) {
      ctx.fillStyle = `#${background.toString(16).padStart(6, '0')}`;
      ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    }
    ctx.imageSmoothingEnabled = false;
    const scale = frame.scale * k;
    const s = frame.sprites;
    for (let i = 0; i < s.length; i += STRIDE) {
      const bitmap = this.bitmaps.get(s[i]);
      if (!bitmap) continue;
      ctx.globalAlpha = s[i + 3];
      ctx.globalCompositeOperation = BLEND[s[i + 4]] ?? 'source-over';
      const x = Math.round(frame.x * k + s[i + 1] * scale);
      const y = Math.round(frame.y * k + s[i + 2] * scale);
      if (scale < 0) {
        ctx.save();
        ctx.translate(x, y);
        ctx.scale(-1, 1);
        ctx.drawImage(bitmap, 0, 0, bitmap.width * -scale, bitmap.height * -scale);
        ctx.restore();
      } else {
        ctx.drawImage(bitmap, x, y, bitmap.width * scale, bitmap.height * scale);
      }
    }
    ctx.globalAlpha = 1;
    const color = this.room?.roomColor() ?? 0xffffff;
    if (color !== 0xffffff) {
      ctx.globalCompositeOperation = 'multiply';
      ctx.fillStyle = `#${color.toString(16).padStart(6, '0')}`;
      ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    }
    ctx.globalCompositeOperation = 'source-over';
    // Chat bubbles, if any, over the room (canvas pixels, unscaled by the room's scale)
    const chat = frame.chat;
    for (let i = 0; i < chat.length; i += 4) {
      const bitmap = this.bitmaps.get(chat[i]);
      if (!bitmap) continue;
      ctx.globalAlpha = chat[i + 3];
      ctx.drawImage(bitmap, Math.round(chat[i + 1] * k), Math.round(chat[i + 2] * k), bitmap.width * k, bitmap.height * k);
    }
    ctx.restore();
  }
}

function trim(data: Uint8ClampedArray, width: number, height: number): [number, number, number, number] | null {
  let [x0, y0, x1, y1] = [width, height, -1, -1];
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      if (data[(y * width + x) * 4 + 3] > 8) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
  return x1 < 0 ? null : [x0, y0, x1 + 1, y1 + 1];
}
