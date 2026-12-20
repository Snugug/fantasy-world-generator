import type { SdfGlyphAtlas } from '@fantasy-maps/tiles';
import type {
  BakeoffCamera,
  BakeoffEngine,
  BakeoffFrameStats,
  BakeoffInitResult,
  BakeoffStyleId,
  BakeoffWorldConfig,
} from '../types.js';

/** Packs `SdfGlyphAtlas` into the flat `Float32Array` expected by `GlyphMetricsTable::from_packed_f32`. */
export function packGlyphMetrics(atlas: SdfGlyphAtlas): Float32Array {
  const entries = Object.entries(atlas.glyphs);
  const out = new Float32Array(2 + entries.length * 10);
  out[0] = atlas.baseFontSize;
  out[1] = atlas.buffer ?? (atlas.baseFontSize >= 48 ? 12 : atlas.baseFontSize >= 36 ? 4 : 3);
  for (let i = 0; i < entries.length; i++) {
    const [ch, g] = entries[i]!;
    out.set(
      [ch.codePointAt(0) ?? 0, g.u0, g.v0, g.u1, g.v1, g.width, g.height, g.glyphLeft, g.glyphTop, g.glyphAdvance],
      2 + i * 10,
    );
  }
  return out;
}

export type CandidateCPayload =
  | {
      type: 'init';
      canvas: OffscreenCanvas;
      widthCssPx: number;
      heightCssPx: number;
      dpr: number;
      world: BakeoffWorldConfig;
      styleId: BakeoffStyleId;
    }
  | { type: 'setStyle'; styleId: BakeoffStyleId }
  | { type: 'setCamera'; cam: BakeoffCamera }
  | { type: 'waitForSettled' }
  | { type: 'stepFrame'; cam: BakeoffCamera; waitGpuDone: boolean }
  | { type: 'captureRgba' }
  | { type: 'getStats' }
  | { type: 'dispose' };

export type CandidateCRequest = CandidateCPayload & { id: number };

export type CandidateCResponse =
  | { id: number; ok: true; result: unknown }
  | { id: number; ok: false; error: string };

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
}

class CandidateCEngine implements BakeoffEngine {
  readonly id = 'c' as const;

  private worker: Worker | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingRpc>();

  private call<T>(msg: CandidateCPayload, transfer: Transferable[] = []): Promise<T> {
    const worker = this.worker;
    if (!worker) {
      return Promise.reject(new Error('CandidateCEngine called before init or after dispose'));
    }
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      worker.postMessage({ ...msg, id }, transfer);
    });
  }

  private rejectAll(err: Error): void {
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
  }

  async init(
    canvas: HTMLCanvasElement,
    widthCssPx: number,
    heightCssPx: number,
    dpr: number,
    world: BakeoffWorldConfig,
    styleId: BakeoffStyleId,
  ): Promise<BakeoffInitResult> {
    canvas.style.width = `${widthCssPx}px`;
    canvas.style.height = `${heightCssPx}px`;
    canvas.width = Math.max(1, Math.round(widthCssPx * dpr));
    canvas.height = Math.max(1, Math.round(heightCssPx * dpr));
    const offscreen = canvas.transferControlToOffscreen();

    const worker = new Worker(new URL('./worker.ts', import.meta.url), {
      type: 'module',
      name: 'bakeoff-c-webgl2',
    });
    worker.onmessage = (ev: MessageEvent<CandidateCResponse>) => {
      const data = ev.data;
      const entry = this.pending.get(data.id);
      if (!entry) return;
      this.pending.delete(data.id);
      if (data.ok) entry.resolve(data.result);
      else entry.reject(new Error(data.error));
    };
    worker.onerror = (ev: ErrorEvent) => {
      this.rejectAll(new Error(ev.message || 'Candidate C WebGL2 worker crashed'));
    };
    this.worker = worker;

    return this.call<BakeoffInitResult>(
      {
        type: 'init',
        canvas: offscreen,
        widthCssPx,
        heightCssPx,
        dpr,
        world,
        styleId,
      },
      [offscreen],
    );
  }

  setStyle(styleId: BakeoffStyleId): Promise<void> {
    return this.call<void>({ type: 'setStyle', styleId });
  }

  setCamera(cam: BakeoffCamera): Promise<void> {
    return this.call<void>({ type: 'setCamera', cam });
  }

  waitForSettled(): Promise<{ settleMs: number; frameCount: number }> {
    return this.call<{ settleMs: number; frameCount: number }>({ type: 'waitForSettled' });
  }

  stepFrame(
    cam: BakeoffCamera,
    waitGpuDone = false,
  ): Promise<{ cpuMs: number; gpuDoneMs: number }> {
    return this.call<{ cpuMs: number; gpuDoneMs: number }>({
      type: 'stepFrame',
      cam,
      waitGpuDone,
    });
  }

  captureRgba(): Promise<{ width: number; height: number; rgba: Uint8Array }> {
    return this.call<{ width: number; height: number; rgba: Uint8Array }>({ type: 'captureRgba' });
  }

  getStats(): Promise<BakeoffFrameStats> {
    return this.call<BakeoffFrameStats>({ type: 'getStats' });
  }

  async dispose(): Promise<void> {
    const worker = this.worker;
    if (!worker) return;
    try {
      await this.call<void>({ type: 'dispose' });
    } catch {
      // Ignore errors during teardown.
    }
    this.worker = null;
    worker.terminate();
    this.rejectAll(new Error('CandidateCEngine disposed'));
  }
}

/** Creates Candidate C (`BakeoffWebGl2Engine` in Rust/WASM + OffscreenCanvas worker). */
export function createCandidateCEngine(): BakeoffEngine {
  return new CandidateCEngine();
}
