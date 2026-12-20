import type { TileCoord } from '@fantasy-maps/core';
import type { WorkerRequest, WorkerResponse, WorldSummary } from '../worker/protocol.js';
import type { BakeoffWorldConfig } from './types.js';

export interface BaselineWorkerCallbacks {
  onTile: (msg: Extract<WorkerResponse, { type: 'tile' }>) => void;
  onTileError: (requestId: number) => void;
}

/** Manages the Baseline `world.worker` lifecycle, generation boot/gen timestamps, and bakeoff RPCs. */
export class BaselineWorkerClient {
  private worker: Worker | null = null;
  private nextRequestId = 1;
  private genReqId = -1;
  private genStartAt: number | null = null;
  private onGenDone: ((err: Error | null, summary?: WorldSummary) => void) | null = null;
  private pendingRpc = new Map<number, (msg: WorkerResponse) => void>();

  constructor(private readonly callbacks: BaselineWorkerCallbacks) {}

  get meshStartTimestamp(): number | null {
    return this.genStartAt;
  }

  allocRequestId(): number {
    return this.nextRequestId++;
  }

  spawnAndGenerate(world: BakeoffWorldConfig): Promise<WorldSummary> {
    const worker = new Worker(new URL('../worker/world.worker.ts', import.meta.url), {
      type: 'module',
      name: 'world',
    });
    this.worker = worker;
    this.genReqId = this.nextRequestId++;
    this.genStartAt = null;

    return new Promise<WorldSummary>((resolve, reject) => {
      this.onGenDone = (err, summary) => {
        this.onGenDone = null;
        if (err || !summary) reject(err ?? new Error('Missing world summary'));
        else resolve(summary);
      };
      worker.onmessage = (ev: MessageEvent<WorkerResponse>) => this.onMessage(ev.data);
      worker.onerror = (ev: ErrorEvent) =>
        this.onGenDone?.(new Error(ev.message || 'Baseline world worker crashed'));
      worker.postMessage({
        type: 'generate',
        requestId: this.genReqId,
        worldSeed: world.seed,
        params: { template: world.templateId, targetCellCount: world.targetCellCount },
      } satisfies WorkerRequest);
    });
  }

  prewarmTileCaches(maxTileWorkers: number): Promise<void> {
    const requestId = this.nextRequestId++;
    return this.callRpc({ type: 'prewarmTileCaches', requestId, maxTileWorkers }).then(() => undefined);
  }

  async getWasmMemoryBytes(): Promise<number> {
    const requestId = this.nextRequestId++;
    const resp = await this.callRpc({ type: 'getWasmMemory', requestId });
    return resp && resp.type === 'wasmMemory' ? resp.totalBytes : 0;
  }

  requestTile(requestId: number, coord: TileCoord): void {
    this.worker?.postMessage({
      type: 'requestTile',
      requestId,
      epoch: 1,
      coord,
      priority: 'visible',
    } satisfies WorkerRequest);
  }

  cancelTiles(coords: TileCoord[]): void {
    if (coords.length === 0) return;
    this.worker?.postMessage({ type: 'cancelTiles', epoch: 1, coords } satisfies WorkerRequest);
  }

  notifyFirstTilesReady(): void {
    this.worker?.postMessage({ type: 'firstTilesReady' } satisfies WorkerRequest);
  }

  dispose(): void {
    this.onGenDone = null;
    this.pendingRpc.clear();
    this.worker?.terminate();
    this.worker = null;
  }

  private callRpc(
    req: Extract<WorkerRequest, { type: 'getWasmMemory' | 'prewarmTileCaches' }>,
  ): Promise<WorkerResponse | null> {
    const worker = this.worker;
    if (!worker) return Promise.resolve(null);
    return new Promise<WorkerResponse | null>((resolve) => {
      const timer = setTimeout(() => {
        this.pendingRpc.delete(req.requestId);
        resolve(null);
      }, 15_000);
      this.pendingRpc.set(req.requestId, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      worker.postMessage(req);
    });
  }

  private onMessage(msg: WorkerResponse): void {
    if (msg.type === 'progress' && msg.requestId === this.genReqId && msg.stage === 'mesh' && msg.phase === 'start') {
      this.genStartAt ??= performance.now();
      return;
    }
    if (msg.type === 'wasmMemory' || msg.type === 'tileCachesPrewarmed') {
      const cb = this.pendingRpc.get(msg.requestId);
      if (cb) {
        this.pendingRpc.delete(msg.requestId);
        cb(msg);
      }
      return;
    }
    if (msg.type === 'generated' && msg.requestId === this.genReqId) {
      this.onGenDone?.(null, msg.summary);
      return;
    }
    if (msg.type === 'error') {
      if (msg.requestId === this.genReqId) {
        this.onGenDone?.(new Error(msg.message));
        return;
      }
      const rpc = this.pendingRpc.get(msg.requestId);
      if (rpc) {
        this.pendingRpc.delete(msg.requestId);
        rpc(msg);
        return;
      }
      this.callbacks.onTileError(msg.requestId);
      return;
    }
    if (msg.type === 'tile') {
      this.callbacks.onTile(msg);
    }
  }
}
