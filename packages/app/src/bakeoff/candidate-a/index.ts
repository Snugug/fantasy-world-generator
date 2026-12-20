import type {
  BakeoffCamera,
  BakeoffEngine,
  BakeoffFrameStats,
  BakeoffInitResult,
  BakeoffStyleId,
  BakeoffWorldConfig,
} from '../types.js';
import type { CandidateAWorkerRequest, CandidateAWorkerResponse } from './protocol.js';

interface PendingCall {
  readonly resolve: (resp: CandidateAWorkerResponse) => void;
  readonly reject: (err: Error) => void;
}

class CandidateAEngine implements BakeoffEngine {
  readonly id = 'a' as const;

  private worker: Worker | null = null;
  private nextRequestId = 1;
  private pending = new Map<number, PendingCall>();

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(new URL('./worker.ts', import.meta.url), {
      type: 'module',
      name: 'candidate-a-webgpu',
    });
    worker.onmessage = (ev: MessageEvent<CandidateAWorkerResponse>) => {
      const msg = ev.data;
      const call = this.pending.get(msg.requestId);
      if (!call) return;
      this.pending.delete(msg.requestId);
      if (msg.type === 'error') {
        call.reject(new Error(msg.message));
      } else {
        call.resolve(msg);
      }
    };
    worker.onerror = (ev: ErrorEvent) => {
      const err = new Error(ev.message || 'Candidate A WebGPU worker crashed');
      for (const call of this.pending.values()) call.reject(err);
      this.pending.clear();
    };
    this.worker = worker;
    return worker;
  }

  private call(req: CandidateAWorkerRequest, transfer?: Transferable[]): Promise<CandidateAWorkerResponse> {
    const worker = this.ensureWorker();
    return new Promise<CandidateAWorkerResponse>((resolve, reject) => {
      this.pending.set(req.requestId, { resolve, reject });
      if (transfer && transfer.length > 0) {
        worker.postMessage(req, transfer);
      } else {
        worker.postMessage(req);
      }
    });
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
    const offscreen = canvas.transferControlToOffscreen();
    const requestId = this.nextRequestId++;
    const resp = await this.call(
      {
        type: 'init',
        requestId,
        canvas: offscreen,
        widthCssPx,
        heightCssPx,
        dpr,
        world,
        styleId,
      },
      [offscreen],
    );
    if (resp.type !== 'initOk') {
      throw new Error(`Unexpected Candidate A init response: ${resp.type}`);
    }
    return resp.result;
  }

  async setStyle(styleId: BakeoffStyleId): Promise<void> {
    await this.call({ type: 'setStyle', requestId: this.nextRequestId++, styleId });
  }

  async setCamera(cam: BakeoffCamera): Promise<void> {
    await this.call({ type: 'setCamera', requestId: this.nextRequestId++, cam });
  }

  async waitForSettled(): Promise<{ settleMs: number; frameCount: number }> {
    const resp = await this.call({ type: 'waitForSettled', requestId: this.nextRequestId++ });
    if (resp.type !== 'settled') {
      throw new Error(`Unexpected Candidate A settled response: ${resp.type}`);
    }
    return { settleMs: resp.settleMs, frameCount: resp.frameCount };
  }

  async stepFrame(
    cam: BakeoffCamera,
    waitGpuDone = false,
  ): Promise<{ cpuMs: number; gpuDoneMs: number }> {
    const resp = await this.call({
      type: 'stepFrame',
      requestId: this.nextRequestId++,
      cam,
      waitGpuDone,
    });
    if (resp.type !== 'frame') {
      throw new Error(`Unexpected Candidate A frame response: ${resp.type}`);
    }
    return { cpuMs: resp.cpuMs, gpuDoneMs: resp.gpuDoneMs };
  }

  async captureRgba(): Promise<{ width: number; height: number; rgba: Uint8Array }> {
    const resp = await this.call({ type: 'captureRgba', requestId: this.nextRequestId++ });
    if (resp.type !== 'rgba') {
      throw new Error(`Unexpected Candidate A capture response: ${resp.type}`);
    }
    return { width: resp.width, height: resp.height, rgba: resp.rgba };
  }

  async getStats(): Promise<BakeoffFrameStats> {
    const resp = await this.call({ type: 'getStats', requestId: this.nextRequestId++ });
    if (resp.type !== 'stats') {
      throw new Error(`Unexpected Candidate A stats response: ${resp.type}`);
    }
    return resp.stats;
  }

  async dispose(): Promise<void> {
    if (!this.worker) return;
    try {
      await this.call({ type: 'dispose', requestId: this.nextRequestId++ });
    } catch {
      // Ignore worker errors during teardown.
    } finally {
      this.worker.terminate();
      this.worker = null;
      this.pending.clear();
    }
  }
}

/** Creates the Candidate A `BakeoffEngine` (WebGPU Compute + Worker OffscreenCanvas Render Bundles). */
export function createCandidateAEngine(): BakeoffEngine {
  return new CandidateAEngine();
}
