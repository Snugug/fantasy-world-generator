import type {
  BakeoffCamera,
  BakeoffEngine,
  BakeoffFrameStats,
  BakeoffInitResult,
  BakeoffStepResult,
  BakeoffStyleId,
  BakeoffWorldConfig,
} from '../types.js';
import type { CandidateBRequest, CandidateBResponse, CandidateBResultMap } from './protocol.js';

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
}

class CandidateBEngine implements BakeoffEngine {
  readonly id = 'b' as const;

  private worker: Worker | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingRpc>();

  private call<T extends CandidateBRequest['type']>(
    payload: Omit<Extract<CandidateBRequest, { type: T }>, 'id'>,
    transfer: Transferable[] = [],
  ): Promise<CandidateBResultMap[T]> {
    const worker = this.worker;
    if (!worker) return Promise.reject(new Error('CandidateBEngine worker is not active'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      worker.postMessage({ ...payload, id } as CandidateBRequest, transfer);
    });
  }

  private rejectAll(err: Error): void {
    for (const entry of this.pending.values()) entry.reject(err);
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
      name: 'bakeoff-candidate-b',
    });
    this.worker = worker;
    worker.onmessage = (ev: MessageEvent<CandidateBResponse>) => {
      const msg = ev.data;
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      if (msg.ok) entry.resolve(msg.data);
      else entry.reject(new Error(msg.error));
    };
    worker.onerror = (ev: ErrorEvent) => {
      this.rejectAll(new Error(ev.message || 'Candidate B worker crashed'));
    };

    return this.call<'init'>(
      { type: 'init', canvas: offscreen, widthCssPx, heightCssPx, dpr, world, styleId },
      [offscreen],
    );
  }

  setStyle(styleId: BakeoffStyleId): Promise<void> {
    return this.call<'setStyle'>({ type: 'setStyle', styleId });
  }

  setCamera(cam: BakeoffCamera): Promise<void> {
    return this.call<'setCamera'>({ type: 'setCamera', cam });
  }

  waitForSettled(): Promise<{ settleMs: number; frameCount: number }> {
    return this.call<'waitForSettled'>({ type: 'waitForSettled' });
  }

  stepFrame(cam: BakeoffCamera, waitGpuDone = false): Promise<BakeoffStepResult> {
    return this.call<'stepFrame'>({ type: 'stepFrame', cam, waitGpuDone });
  }

  captureRgba(): Promise<{ width: number; height: number; rgba: Uint8Array }> {
    return this.call<'captureRgba'>({ type: 'captureRgba' });
  }

  getStats(): Promise<BakeoffFrameStats> {
    return this.call<'getStats'>({ type: 'getStats' });
  }

  async dispose(): Promise<void> {
    const worker = this.worker;
    if (!worker) return;
    try {
      await this.call<'dispose'>({ type: 'dispose' });
    } catch {
      // Worker may already have errored or terminated.
    } finally {
      this.worker = null;
      this.rejectAll(new Error('CandidateBEngine disposed'));
      worker.terminate();
    }
  }
}

/** Creates the Candidate B `BakeoffEngine` (Rust/WASM + `web-sys` WebGPU `GPURenderBundle`). */
export function createCandidateBEngine(): BakeoffEngine {
  return new CandidateBEngine();
}
