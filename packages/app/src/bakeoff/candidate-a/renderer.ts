import type { SdfGlyphAtlas } from '@fantasy-maps/tiles';
import type { BakeoffStyleId, TileTimingSample } from '../types.js';
import {
  TileUniformRing,
  createEmptyBundleCache,
  ensureRenderBundles,
  type CachedRenderBundles,
} from './bundle-cache.js';
import {
  framebufferSize,
  resolveRenderSlots,
  tileKeyStr,
  type CameraViewState,
  type RenderSlot,
  type TileKey,
} from './camera.js';
import {
  buildGpuTile,
  destroyGpuTile,
  uploadWorldTerrainTables,
  type ClippedSegmentsBundleJs,
  type GpuTileEntry,
  type TerrainGpuTablesJs,
  type WorldTerrainGpuResources,
} from './compute-tile.js';
import { acquireWebGpuContext, encodeFramePasses } from './frame-passes.js';
import {
  createPipelineBank,
  withGpuErrorScopes,
  type CandidateAPipelineBank,
} from './pipelines.js';
import {
  createSceneRenderTargets,
  encodeTextureReadback,
  finishTextureReadback,
  uploadGlyphAtlasTexture,
  type GlyphAtlasGpu,
  type SceneRenderTargets,
} from './render-targets.js';
import { buildSliceDrawPlan, type LayerPassSpec } from './theme-plan.js';
import { FRAME_UNIFORM_BYTES, packFrameUniforms } from './uniforms.js';

const MAX_CACHED_TILES = 160;

/** Idiomatic WebGPU Render Bundle + Compute renderer owned by Candidate A's worker. */
export class CandidateAGpuRenderer {
  private readonly device: GPUDevice;
  private readonly context: GPUCanvasContext;
  private readonly swapFormat: GPUTextureFormat;
  private readonly pipelines: CandidateAPipelineBank;
  private readonly linearSampler: GPUSampler;
  private readonly frameUniformBuf: GPUBuffer;
  private readonly frameUniformCpu = new ArrayBuffer(FRAME_UNIFORM_BYTES);
  private readonly frameBindGroup: GPUBindGroup;
  private readonly emptyBindGroup: GPUBindGroup;
  private readonly uniformRing: TileUniformRing;
  private readonly targets: SceneRenderTargets;

  private atlasGpu: GlyphAtlasGpu | null = null;
  private worldTerrain: WorldTerrainGpuResources | null = null;
  private styleId: BakeoffStyleId;
  private drawPlan: LayerPassSpec[];
  private tileCache = new Map<string, GpuTileEntry>();
  private tileSamples: TileTimingSample[] = [];
  private bundles: CachedRenderBundles = createEmptyBundleCache();
  private nextTileRevision = 1;
  private frameIndex = 0;
  private lastDrawCalls = 0;
  private deviceLostMessage: string | null = null;

  private constructor(
    device: GPUDevice,
    context: GPUCanvasContext,
    swapFormat: GPUTextureFormat,
    float32Filterable: boolean,
    fbWidth: number,
    fbHeight: number,
    styleId: BakeoffStyleId,
  ) {
    this.device = device;
    this.context = context;
    this.swapFormat = swapFormat;
    this.styleId = styleId;
    this.drawPlan = buildSliceDrawPlan(styleId);
    this.pipelines = createPipelineBank(device, swapFormat, float32Filterable);

    this.linearSampler = device.createSampler({
      label: 'samp-linear-clamp',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
      magFilter: 'linear',
      minFilter: 'linear',
    });
    const tFilter = float32Filterable ? 'linear' : 'nearest';
    const terrainSampler = device.createSampler({
      label: 'samp-terrain',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
      magFilter: tFilter,
      minFilter: tFilter,
    });
    this.frameUniformBuf = device.createBuffer({
      label: 'ub-frame',
      size: FRAME_UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.frameBindGroup = device.createBindGroup({
      label: 'bg-frame',
      layout: this.pipelines.layouts.frameBgl,
      entries: [{ binding: 0, resource: { buffer: this.frameUniformBuf, size: FRAME_UNIFORM_BYTES } }],
    });
    this.emptyBindGroup = device.createBindGroup({
      label: 'bg-empty',
      layout: this.pipelines.layouts.emptyBgl,
      entries: [],
    });
    this.uniformRing = new TileUniformRing(device, this.pipelines, terrainSampler);
    this.targets = createSceneRenderTargets(device, this.pipelines.layouts, this.linearSampler, fbWidth, fbHeight);
  }

  static async create(
    canvas: OffscreenCanvas,
    fbWidth: number,
    fbHeight: number,
    styleId: BakeoffStyleId,
  ): Promise<CandidateAGpuRenderer> {
    const { device, context, swapFormat, float32Filterable } = await acquireWebGpuContext(canvas);
    return withGpuErrorScopes(device, 'init-renderer', () => {
      const renderer = new CandidateAGpuRenderer(
        device, context, swapFormat, float32Filterable, fbWidth, fbHeight, styleId,
      );
      device.addEventListener('uncapturederror', (ev) => {
        const msg = (ev as GPUUncapturedErrorEvent).error?.message ?? 'unknown error';
        console.error(`[candidate-a][uncapturederror] ${msg}`);
      });
      void device.lost.then((info) => {
        renderer.deviceLostMessage = `${info.reason ?? 'lost'}: ${info.message}`;
      });
      return renderer;
    });
  }

  async uploadWorldResources(tables: TerrainGpuTablesJs, atlas: SdfGlyphAtlas): Promise<void> {
    this.worldTerrain?.destroy();
    this.atlasGpu?.destroy();
    this.worldTerrain = await uploadWorldTerrainTables(this.device, this.pipelines, tables);
    this.atlasGpu = await withGpuErrorScopes(this.device, 'upload-glyph-atlas', () =>
      uploadGlyphAtlasTexture(this.device, this.pipelines.layouts, this.linearSampler, atlas),
    );
    this.bundles = createEmptyBundleCache();
  }

  setStyle(styleId: BakeoffStyleId): void {
    if (this.styleId === styleId) return;
    this.styleId = styleId;
    this.drawPlan = buildSliceDrawPlan(styleId);
    this.bundles = createEmptyBundleCache();
  }

  hasTile(coord: TileKey): boolean {
    return this.tileCache.has(tileKeyStr(coord));
  }

  compileAndCacheTile(
    coord: TileKey,
    compileClippedSegments: (z: number, x: number, y: number) => ClippedSegmentsBundleJs,
  ): TileTimingSample {
    if (!this.worldTerrain) throw new Error('World terrain GPU tables not uploaded');
    const key = tileKeyStr(coord);
    const existing = this.tileCache.get(key);
    if (existing) destroyGpuTile(existing);

    const { entry, sample } = buildGpuTile(
      this.device,
      this.pipelines,
      this.worldTerrain,
      compileClippedSegments,
      (view) => this.uniformRing.createTerrainBindGroup(view),
      coord,
      this.nextTileRevision++,
      this.frameIndex,
    );
    this.tileCache.set(key, entry);
    this.tileSamples.push(sample);
    this.evictLruTiles();
    this.bundles = createEmptyBundleCache();
    return sample;
  }

  private evictLruTiles(): void {
    if (this.tileCache.size <= MAX_CACHED_TILES) return;
    const entries = Array.from(this.tileCache.values()).sort((a, b) => a.lastUsedFrame - b.lastUsedFrame);
    for (let i = 0; i < entries.length - MAX_CACHED_TILES; i++) {
      const victim = entries[i]!;
      this.tileCache.delete(victim.key);
      destroyGpuTile(victim);
    }
  }

  private syncBundlesAndUniforms(cam: CameraViewState, slots: ReadonlyArray<RenderSlot>, nowMs: number): void {
    this.bundles = ensureRenderBundles(
      this.bundles,
      {
        device: this.device,
        pipelines: this.pipelines,
        frameBindGroup: this.frameBindGroup,
        ring: this.uniformRing,
        atlasBindGroup: this.atlasGpu?.bindGroup ?? null,
        tileCache: this.tileCache,
      },
      this.styleId,
      cam,
      this.drawPlan,
      slots,
    );
    packFrameUniforms(this.styleId, cam, nowMs * 0.001, this.frameUniformCpu);
    this.device.queue.writeBuffer(this.frameUniformBuf, 0, this.frameUniformCpu);
    this.uniformRing.upload(cam, this.bundles.bindings);
  }

  private submitFrame(cam: CameraViewState, slots: ReadonlyArray<RenderSlot>, encoder: GPUCommandEncoder, swapTex: GPUTexture): void {
    encodeFramePasses({
      styleId: this.styleId,
      cam,
      slots,
      bundles: this.bundles,
      targets: this.targets,
      pipelines: this.pipelines,
      frameBindGroup: this.frameBindGroup,
      emptyBindGroup: this.emptyBindGroup,
      encoder,
      swapTex,
    });
  }

  /** Renders one frame by replaying cached `GPURenderBundle`s and returns missing visible tiles. */
  renderFrame(cam: CameraViewState, nowMs: number): { missing: TileKey[] } {
    if (this.deviceLostMessage) throw new Error(`WebGPU device lost: ${this.deviceLostMessage}`);
    this.frameIndex++;
    const { slots, missing } = resolveRenderSlots(cam, (k) => this.tileCache.has(k), 4);
    for (const s of slots) {
      const entry = this.tileCache.get(tileKeyStr(s.data));
      if (entry) entry.lastUsedFrame = this.frameIndex;
    }
    this.syncBundlesAndUniforms(cam, slots, nowMs);

    const swapTex = this.context.getCurrentTexture();
    const encoder = this.device.createCommandEncoder({ label: 'enc-frame' });
    this.submitFrame(cam, slots, encoder, swapTex);
    this.device.queue.submit([encoder.finish()]);
    this.lastDrawCalls = this.bundles.drawCalls;
    return { missing };
  }

  async waitGpuDone(): Promise<void> {
    await this.device.queue.onSubmittedWorkDone();
  }

  /** Renders the current frame and reads back tightly packed top-down RGBA8 via 256-byte-aligned staging buffer. */
  async captureRgba(cam: CameraViewState): Promise<{ width: number; height: number; rgba: Uint8Array }> {
    const { width: fbW, height: fbH } = framebufferSize(cam);
    const { slots } = resolveRenderSlots(cam, (k) => this.tileCache.has(k), 4);
    this.syncBundlesAndUniforms(cam, slots, 0);

    const swapTex = this.context.getCurrentTexture();
    const encoder = this.device.createCommandEncoder({ label: 'enc-capture' });
    this.submitFrame(cam, slots, encoder, swapTex);
    const { stagingBuffer, bytesPerRow } = encodeTextureReadback(this.device, encoder, swapTex, fbW, fbH);
    this.device.queue.submit([encoder.finish()]);
    return finishTextureReadback(stagingBuffer, fbW, fbH, bytesPerRow, this.swapFormat);
  }

  getStatsSummary(): {
    cachedTiles: number;
    drawCalls: number;
    trackedGpuBytes: number;
    tileSamples: TileTimingSample[];
  } {
    let tileBytes = 0;
    for (const tile of this.tileCache.values()) tileBytes += tile.gpuBytes;
    const trackedGpuBytes =
      tileBytes +
      this.targets.gpuBytes +
      (this.atlasGpu?.gpuBytes ?? 0) +
      (this.worldTerrain?.gpuBytes ?? 0) +
      FRAME_UNIFORM_BYTES +
      this.uniformRing.byteLength;
    return {
      cachedTiles: this.tileCache.size,
      drawCalls: this.lastDrawCalls,
      trackedGpuBytes,
      tileSamples: [...this.tileSamples],
    };
  }

  dispose(): void {
    this.bundles = createEmptyBundleCache();
    for (const tile of this.tileCache.values()) destroyGpuTile(tile);
    this.tileCache.clear();
    this.worldTerrain?.destroy();
    this.worldTerrain = null;
    this.atlasGpu?.destroy();
    this.atlasGpu = null;
    this.targets.destroy();
    this.frameUniformBuf.destroy();
    this.uniformRing.destroy();
    this.context.unconfigure();
    this.device.destroy();
  }
}
