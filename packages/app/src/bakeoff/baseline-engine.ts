import { clampLat, type TileCoord } from '@fantasy-maps/core';
import { MapRenderer } from '@fantasy-maps/renderer';
import { computeOverviewTiles, pickBestTileIndex, tileCoordKey } from '../lib/tile-scheduler.js';
import type { WorkerResponse } from '../worker/protocol.js';
import { estimateTilePayloadBytes } from '../worker/tile-cache-db.js';
import {
  buildSliceStyle,
  clearBakeoffCaches,
  collectBaselineStats,
  filterStyleToSlice,
  installDrawCallCounter,
  WebGl2GpuTimer,
} from './baseline-helpers.js';
import { BaselineWorkerClient } from './baseline-worker-client.js';
import { findLargestRailCapital } from './camera-script.js';
import { flipRgbaTopDown } from './pixel-diff.js';
import { computeBakeoffThreadBudget } from './telemetry.js';
import type {
  BakeoffCamera,
  BakeoffEngine,
  BakeoffFrameStats,
  BakeoffInitResult,
  BakeoffStepResult,
  BakeoffStyleId,
  BakeoffWorldConfig,
  TileTimingSample,
} from './types.js';

export { buildSliceStyle, filterStyleToSlice };

const MAX_CONCURRENT_TILES = 8;
const SETTLE_TIMEOUT_MS = 90_000;

interface QueuedTile {
  coord: TileCoord;
  enqueuedAt: number;
}

interface InFlightTile {
  key: string;
  coord: TileCoord;
  enqueuedAt: number;
  sentAt: number;
}

class BaselineEngine implements BakeoffEngine {
  readonly id = 'baseline' as const;

  private canvas: HTMLCanvasElement | null = null;
  private renderer: MapRenderer | null = null;
  private gpuTimer: WebGl2GpuTimer | null = null;
  private client: BaselineWorkerClient | null = null;
  private firstTilesNotified = false;
  private overviewKeys = new Set<string>();
  private queued: QueuedTile[] = [];
  private inFlightByReqId = new Map<number, InFlightTile>();
  private tileSamples: TileTimingSample[] = [];
  private tileGpuBytes = new Map<string, number>();
  private atlasGpuBytes = 0;
  private drawCalls = 0;
  private restoreDrawHooks: (() => void) | null = null;
  private onTileSettledHook: (() => void) | null = null;

  async init(
    canvas: HTMLCanvasElement,
    widthCssPx: number,
    heightCssPx: number,
    dpr: number,
    world: BakeoffWorldConfig,
    styleId: BakeoffStyleId,
  ): Promise<BakeoffInitResult> {
    await clearBakeoffCaches();
    const tBoot0 = performance.now();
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
    this.gpuTimer = new WebGl2GpuTimer(this.renderer.gl);
    this.restoreDrawHooks = installDrawCallCounter(this.renderer.gl, () => {
      this.drawCalls++;
    });

    this.client = new BaselineWorkerClient({
      onTile: (msg) => this.onTileReceived(msg),
      onTileError: (reqId) => this.onTileError(reqId),
    });

    const tSpawn = performance.now();
    const summary = await this.client.spawnAndGenerate(world);
    await this.client.prewarmTileCaches(computeBakeoffThreadBudget().baselineEffectiveTileWorkers);
    const tGenEnd = performance.now();
    const genStart = this.client.meshStartTimestamp ?? tSpawn;
    const bootMs = Math.max(0, genStart - tBoot0);
    const worldGenMs = Math.max(0, tGenEnd - genStart);

    this.renderer.setPlanetRadiusMeters(summary.meta.planetRadiusMeters);
    this.renderer.uploadGlyphAtlas(summary.glyphAtlas);
    this.atlasGpuBytes = summary.glyphAtlas.width * summary.glyphAtlas.height;
    this.overviewKeys = new Set(
      computeOverviewTiles(summary.meta.bounds, 4).tiles.map(tileCoordKey),
    );
    return { bootMs, worldGenMs, capital: findLargestRailCapital(summary.settlements) };
  }

  private onTileError(requestId: number): void {
    const failed = this.inFlightByReqId.get(requestId);
    if (!failed) return;
    this.inFlightByReqId.delete(requestId);
    this.renderer?.cancelTile(failed.coord);
    this.pumpTileQueue();
    this.onTileSettledHook?.();
  }

  private onTileReceived(msg: Extract<WorkerResponse, { type: 'tile' }>): void {
    const rec = this.inFlightByReqId.get(msg.requestId);
    this.inFlightByReqId.delete(msg.requestId);
    if (!this.renderer) return;

    const key = rec?.key ?? tileCoordKey(msg.payload.coord);
    const receivedAt = performance.now();
    this.pumpTileQueue();
    this.renderer.uploadTile(msg.payload, { pinned: this.overviewKeys.has(key) });
    const uploadedAt = performance.now();
    const uploadMs = uploadedAt - receivedAt;
    const queueWaitMs = rec ? Math.max(0, rec.sentAt - rec.enqueuedAt) : 0;
    const compileMs = rec ? Math.max(0, receivedAt - rec.sentAt) : 0;
    const totalMs = rec ? uploadedAt - rec.enqueuedAt : uploadMs;

    this.tileGpuBytes.set(key, estimateTilePayloadBytes(msg.payload));
    this.tileSamples.push({
      z: msg.payload.coord.z,
      x: msg.payload.coord.x,
      y: msg.payload.coord.y,
      totalMs,
      queueWaitMs,
      compileMs,
      uploadMs,
    });
    this.onTileSettledHook?.();
  }

  private enqueueTile(coord: TileCoord): void {
    const key = tileCoordKey(coord);
    for (const rec of this.inFlightByReqId.values()) {
      if (rec.key === key) return;
    }
    if (this.queued.some((q) => tileCoordKey(q.coord) === key)) return;
    this.queued.push({ coord, enqueuedAt: performance.now() });
    this.pumpTileQueue();
  }

  private pruneObsoleteZoomTiles(): void {
    if (!this.renderer) return;
    const targetZ = Math.min(20, Math.max(0, Math.floor(this.renderer.camera.zoom)));
    const cancelled: TileCoord[] = [];
    this.queued = this.queued.filter((item) => {
      if (item.coord.z === targetZ) return true;
      this.renderer!.cancelTile(item.coord);
      cancelled.push(item.coord);
      return false;
    });
    for (const [reqId, rec] of this.inFlightByReqId.entries()) {
      if (rec.coord.z === targetZ) continue;
      this.inFlightByReqId.delete(reqId);
      this.renderer.cancelTile(rec.coord);
      cancelled.push(rec.coord);
    }
    this.client?.cancelTiles(cancelled);
  }

  private pumpTileQueue(): void {
    if (!this.renderer || !this.client) return;
    this.pruneObsoleteZoomTiles();
    const cam = this.renderer.camera;
    const targetZ = Math.min(20, Math.max(0, Math.floor(cam.zoom)));

    while (this.inFlightByReqId.size < MAX_CONCURRENT_TILES && this.queued.length > 0) {
      const idx = pickBestTileIndex(
        this.queued.map((q) => q.coord),
        targetZ,
        cam.centerLon,
        cam.centerLat,
      );
      if (idx < 0) break;
      const [item] = this.queued.splice(idx, 1);
      if (!item) break;
      const requestId = this.client.allocRequestId();
      this.inFlightByReqId.set(requestId, {
        key: tileCoordKey(item.coord),
        coord: item.coord,
        enqueuedAt: item.enqueuedAt,
        sentAt: performance.now(),
      });
      this.client.requestTile(requestId, item.coord);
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
    this.gpuTimer?.clear();
    if (!this.firstTilesNotified) {
      this.firstTilesNotified = true;
      this.client?.notifyFirstTilesReady();
    }
    return { settleMs: performance.now() - t0, frameCount };
  }

  async stepFrame(cam: BakeoffCamera, waitGpuDone = true): Promise<BakeoffStepResult> {
    const renderer = this.renderer;
    if (!renderer) throw new Error('BaselineEngine.stepFrame called before init');
    await this.setCamera(cam);
    const t0 = performance.now();
    const query = this.gpuTimer?.begin() ?? null;
    this.renderAndCount();
    this.gpuTimer?.end(query);
    const cpuMs = performance.now() - t0;
    if (waitGpuDone) renderer.gl.finish();
    const gpuDoneMs = performance.now() - t0;
    const gpuTimestampMs = this.gpuTimer?.pollLatestMs() ?? null;
    return { cpuMs, gpuDoneMs, gpuTimestampMs };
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
    const wasmMemoryBytes = (await this.client?.getWasmMemoryBytes()) ?? 0;
    return collectBaselineStats(
      this.renderer,
      this.tileGpuBytes,
      this.atlasGpuBytes,
      this.queued.length + this.inFlightByReqId.size,
      this.drawCalls,
      this.tileSamples,
      wasmMemoryBytes,
    );
  }

  async dispose(): Promise<void> {
    this.onTileSettledHook = null;
    this.gpuTimer?.clear();
    this.gpuTimer = null;
    this.restoreDrawHooks?.();
    this.restoreDrawHooks = null;
    this.client?.dispose();
    this.client = null;
    this.renderer?.destroy();
    this.renderer = null;
    this.canvas = null;
    this.queued = [];
    this.inFlightByReqId.clear();
    await clearBakeoffCaches();
  }
}

/** Creates the Baseline `BakeoffEngine` wrapping production WebGL2 `MapRenderer` + `world.worker`. */
export function createBaselineEngine(): BakeoffEngine {
  return new BaselineEngine();
}
