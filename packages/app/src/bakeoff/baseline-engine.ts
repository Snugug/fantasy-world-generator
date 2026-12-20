import { clampLat, type TileCoord } from '@fantasy-maps/core';
import { MapRenderer } from '@fantasy-maps/renderer';
import { computeOverviewTiles, pickBestTileIndex, tileCoordKey } from '../lib/tile-scheduler.js';
import type { WorkerRequest, WorkerResponse, WorldSummary } from '../worker/protocol.js';
import { estimateTilePayloadBytes } from '../worker/tile-cache-db.js';
import {
  buildSliceStyle,
  clearTileCacheDb,
  collectBaselineStats,
  filterStyleToSlice,
  installDrawCallCounter,
} from './baseline-helpers.js';
import { findLargestRailCapital } from './camera-script.js';
import { flipRgbaTopDown } from './pixel-diff.js';
import type {
  BakeoffCamera,
  BakeoffEngine,
  BakeoffFrameStats,
  BakeoffInitResult,
  BakeoffStyleId,
  BakeoffWorldConfig,
  TileTimingSample,
} from './types.js';

export { buildSliceStyle, filterStyleToSlice };

const MAX_CONCURRENT_TILES = 8;
const SETTLE_TIMEOUT_MS = 90_000;

interface InFlightTile {
  key: string;
  coord: TileCoord;
  sentAt: number;
}

class BaselineEngine implements BakeoffEngine {
  readonly id = 'baseline' as const;

  private canvas: HTMLCanvasElement | null = null;
  private renderer: MapRenderer | null = null;
  private worker: Worker | null = null;
  private nextRequestId = 1;
  private firstTilesNotified = false;
  private overviewKeys = new Set<string>();
  private queued: TileCoord[] = [];
  private inFlightByReqId = new Map<number, InFlightTile>();
  private tileSamples: TileTimingSample[] = [];
  private tileGpuBytes = new Map<string, number>();
  private atlasGpuBytes = 0;
  private drawCalls = 0;
  private restoreDrawHooks: (() => void) | null = null;
  private onTileSettledHook: (() => void) | null = null;
  private genReqId = -1;
  private onGenDone: ((err: Error | null, summary?: WorldSummary) => void) | null = null;

  async init(
    canvas: HTMLCanvasElement,
    widthCssPx: number,
    heightCssPx: number,
    dpr: number,
    world: BakeoffWorldConfig,
    styleId: BakeoffStyleId,
  ): Promise<BakeoffInitResult> {
    await clearTileCacheDb();
    this.canvas = canvas;
    canvas.style.width = `${widthCssPx}px`;
    canvas.style.height = `${heightCssPx}px`;
    canvas.width = Math.max(1, Math.round(widthCssPx * dpr));
    canvas.height = Math.max(1, Math.round(heightCssPx * dpr));

    this.renderer = new MapRenderer(canvas, {
      initialStyle: buildSliceStyle(styleId),
      onRequestTile: (coord) => this.enqueueTile(coord),
    });
    this.renderer.camera.resize(widthCssPx, heightCssPx);
    this.restoreDrawHooks = installDrawCallCounter(this.renderer.gl, () => {
      this.drawCalls++;
    });

    const t0 = performance.now();
    const summary = await this.spawnAndGenerateWorld(world);
    const worldGenMs = performance.now() - t0;

    this.renderer.setPlanetRadiusMeters(summary.meta.planetRadiusMeters);
    this.renderer.uploadGlyphAtlas(summary.glyphAtlas);
    this.atlasGpuBytes = summary.glyphAtlas.width * summary.glyphAtlas.height;
    this.overviewKeys = new Set(
      computeOverviewTiles(summary.meta.bounds, 4).tiles.map(tileCoordKey),
    );
    return { worldGenMs, capital: findLargestRailCapital(summary.settlements) };
  }

  private spawnAndGenerateWorld(world: BakeoffWorldConfig): Promise<WorldSummary> {
    const worker = new Worker(new URL('../worker/world.worker.ts', import.meta.url), {
      type: 'module',
      name: 'world',
    });
    this.worker = worker;
    this.genReqId = this.nextRequestId++;

    return new Promise<WorldSummary>((resolve, reject) => {
      this.onGenDone = (err, summary) => {
        this.onGenDone = null;
        if (err || !summary) reject(err ?? new Error('Missing world summary'));
        else resolve(summary);
      };
      worker.onmessage = (ev: MessageEvent<WorkerResponse>) => this.onWorkerMessage(ev.data);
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

  private onWorkerMessage(msg: WorkerResponse): void {
    if (msg.type === 'generated' && msg.requestId === this.genReqId) {
      this.onGenDone?.(null, msg.summary);
      return;
    }
    if (msg.type === 'error') {
      if (msg.requestId === this.genReqId) {
        this.onGenDone?.(new Error(msg.message));
        return;
      }
      const failed = this.inFlightByReqId.get(msg.requestId);
      if (failed) {
        this.inFlightByReqId.delete(msg.requestId);
        this.renderer?.cancelTile(failed.coord);
        this.pumpTileQueue();
        this.onTileSettledHook?.();
      }
      return;
    }
    if (msg.type === 'tile') {
      this.onTileReceived(msg);
    }
  }

  private onTileReceived(msg: Extract<WorkerResponse, { type: 'tile' }>): void {
    const rec = this.inFlightByReqId.get(msg.requestId);
    this.inFlightByReqId.delete(msg.requestId);
    if (!this.renderer) return;

    const key = rec?.key ?? tileCoordKey(msg.payload.coord);
    this.pumpTileQueue();
    const tUpload0 = performance.now();
    this.renderer.uploadTile(msg.payload, { pinned: this.overviewKeys.has(key) });
    const uploadMs = performance.now() - tUpload0;
    const totalMs = rec ? performance.now() - rec.sentAt : uploadMs;

    this.tileGpuBytes.set(key, estimateTilePayloadBytes(msg.payload));
    this.tileSamples.push({
      z: msg.payload.coord.z,
      x: msg.payload.coord.x,
      y: msg.payload.coord.y,
      totalMs,
      uploadMs,
    });
    this.onTileSettledHook?.();
  }

  private enqueueTile(coord: TileCoord): void {
    const key = tileCoordKey(coord);
    for (const rec of this.inFlightByReqId.values()) {
      if (rec.key === key) return;
    }
    if (this.queued.some((c) => tileCoordKey(c) === key)) return;
    this.queued.push(coord);
    this.pumpTileQueue();
  }

  private pruneObsoleteZoomTiles(): void {
    if (!this.renderer) return;
    const targetZ = Math.min(20, Math.max(0, Math.floor(this.renderer.camera.zoom)));
    const cancelled: TileCoord[] = [];
    this.queued = this.queued.filter((c) => {
      if (c.z === targetZ) return true;
      this.renderer!.cancelTile(c);
      cancelled.push(c);
      return false;
    });
    for (const [reqId, rec] of this.inFlightByReqId.entries()) {
      if (rec.coord.z === targetZ) continue;
      this.inFlightByReqId.delete(reqId);
      this.renderer.cancelTile(rec.coord);
      cancelled.push(rec.coord);
    }
    if (cancelled.length > 0) {
      this.worker?.postMessage({ type: 'cancelTiles', epoch: 1, coords: cancelled } satisfies WorkerRequest);
    }
  }

  private pumpTileQueue(): void {
    if (!this.renderer || !this.worker) return;
    this.pruneObsoleteZoomTiles();
    const cam = this.renderer.camera;
    const targetZ = Math.min(20, Math.max(0, Math.floor(cam.zoom)));

    while (this.inFlightByReqId.size < MAX_CONCURRENT_TILES && this.queued.length > 0) {
      const idx = pickBestTileIndex(this.queued, targetZ, cam.centerLon, cam.centerLat);
      if (idx < 0) break;
      const [coord] = this.queued.splice(idx, 1);
      if (!coord) break;
      const requestId = this.nextRequestId++;
      this.inFlightByReqId.set(requestId, {
        key: tileCoordKey(coord),
        coord,
        sentAt: performance.now(),
      });
      this.worker.postMessage({
        type: 'requestTile',
        requestId,
        epoch: 1,
        coord,
        priority: 'visible',
      } satisfies WorkerRequest);
    }
  }

  private renderAndCount(): void {
    if (!this.renderer) return;
    this.drawCalls = 0;
    this.renderer.renderFrame(0);
  }

  async setStyle(styleId: BakeoffStyleId): Promise<void> {
    this.renderer?.setStyle(buildSliceStyle(styleId));
  }

  async setCamera(cam: BakeoffCamera): Promise<void> {
    if (!this.renderer) return;
    this.renderer.camera.centerLon = cam.centerLon;
    this.renderer.camera.centerLat = clampLat(cam.centerLat);
    this.renderer.camera.zoom = cam.zoom;
    this.pruneObsoleteZoomTiles();
  }

  private areVisibleTilesReady(): boolean {
    if (!this.renderer) return true;
    for (const c of this.renderer.camera.visibleTiles(20)) {
      if (!this.renderer.hasFreshTile(c)) return false;
    }
    return this.queued.length === 0 && this.inFlightByReqId.size === 0;
  }

  async waitForSettled(): Promise<{ settleMs: number; frameCount: number }> {
    const renderer = this.renderer;
    if (!renderer) throw new Error('BaselineEngine.waitForSettled called before init');
    const t0 = performance.now();
    let frameCount = 0;

    this.renderAndCount();
    frameCount++;
    if (!this.areVisibleTilesReady()) {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          this.onTileSettledHook = null;
          reject(new Error(`BaselineEngine.waitForSettled timed out after ${SETTLE_TIMEOUT_MS}ms`));
        }, SETTLE_TIMEOUT_MS);
        this.onTileSettledHook = () => {
          this.renderAndCount();
          frameCount++;
          if (this.areVisibleTilesReady()) {
            clearTimeout(timer);
            this.onTileSettledHook = null;
            resolve();
          }
        };
      });
    }

    this.renderAndCount();
    frameCount++;
    renderer.gl.finish();
    if (!this.firstTilesNotified) {
      this.firstTilesNotified = true;
      this.worker?.postMessage({ type: 'firstTilesReady' } satisfies WorkerRequest);
    }
    return { settleMs: performance.now() - t0, frameCount };
  }

  async stepFrame(cam: BakeoffCamera, waitGpuDone = false): Promise<{ cpuMs: number; gpuDoneMs: number }> {
    const renderer = this.renderer;
    if (!renderer) throw new Error('BaselineEngine.stepFrame called before init');
    await this.setCamera(cam);
    const t0 = performance.now();
    this.renderAndCount();
    const cpuMs = performance.now() - t0;
    if (waitGpuDone) renderer.gl.finish();
    return { cpuMs, gpuDoneMs: performance.now() - t0 };
  }

  async captureRgba(): Promise<{ width: number; height: number; rgba: Uint8Array }> {
    const renderer = this.renderer;
    const canvas = this.canvas;
    if (!renderer || !canvas) throw new Error('BaselineEngine.captureRgba called before init');
    this.renderAndCount();
    const gl = renderer.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    const raw = new Uint8Array(canvas.width * canvas.height * 4);
    gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, raw);
    return {
      width: canvas.width,
      height: canvas.height,
      rgba: flipRgbaTopDown(raw, canvas.width, canvas.height),
    };
  }

  async getStats(): Promise<BakeoffFrameStats> {
    return collectBaselineStats(
      this.renderer,
      this.tileGpuBytes,
      this.atlasGpuBytes,
      this.queued.length + this.inFlightByReqId.size,
      this.drawCalls,
      this.tileSamples,
    );
  }

  async dispose(): Promise<void> {
    this.onTileSettledHook = null;
    this.onGenDone = null;
    this.restoreDrawHooks?.();
    this.restoreDrawHooks = null;
    this.worker?.terminate();
    this.worker = null;
    this.renderer?.destroy();
    this.renderer = null;
    this.canvas = null;
    this.queued = [];
    this.inFlightByReqId.clear();
    await clearTileCacheDb();
  }
}

/** Creates the Baseline `BakeoffEngine` wrapping production WebGL2 `MapRenderer` + `world.worker`. */
export function createBaselineEngine(): BakeoffEngine {
  return new BaselineEngine();
}
