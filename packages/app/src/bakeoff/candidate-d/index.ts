import type {
  BakeoffCamera,
  BakeoffEngine,
  BakeoffFrameStats,
  BakeoffInitResult,
  BakeoffStepResult,
  BakeoffStyleId,
  BakeoffWorldConfig,
} from '../types.js';
import type { CandidateDPayload, CandidateDResponse } from './protocol.js';

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
}

class CandidateDEngine implements BakeoffEngine {
  readonly id = 'd' as const;

  private worker: Worker | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingRpc>();

  private call<T>(msg: CandidateDPayload, transfer: Transferable[] = []): Promise<T> {
    const worker = this.worker;
    if (!worker) {
      return Promise.reject(new Error('CandidateDEngine called before init or after dispose'));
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
      name: 'bakeoff-d-webgl2-gpu',
    });
    worker.onmessage = (ev: MessageEvent<CandidateDResponse>) => {
      const data = ev.data;
      const entry = this.pending.get(data.id);
      if (!entry) return;
      this.pending.delete(data.id);
      if (data.ok) entry.resolve(data.result);
      else entry.reject(new Error(data.error));
    };
    worker.onerror = (ev: ErrorEvent) => {
      this.rejectAll(new Error(ev.message || 'Candidate D GPU-First WebGL2 worker crashed'));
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

  stepFrame(cam: BakeoffCamera, waitGpuDone = false): Promise<BakeoffStepResult> {
    return this.call<BakeoffStepResult>({ type: 'stepFrame', cam, waitGpuDone });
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
    this.rejectAll(new Error('CandidateDEngine disposed'));
  }
}

/** Creates Candidate D (`BakeoffWebGl2GpuEngine` — pure Rust/WASM GPU-First WebGL2 engine). */
export function createCandidateDEngine(): BakeoffEngine {
  return new CandidateDEngine();
}
