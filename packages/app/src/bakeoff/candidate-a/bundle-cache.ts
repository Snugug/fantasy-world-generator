import type { BakeoffStyleId } from '../types.js';
import {
  computeBundleCacheKey,
  computeTileMatrixWebGpu,
  tileKeyStr,
  type CameraViewState,
  type RenderSlot,
  type TileKey,
} from './camera.js';
import type { GpuTileEntry } from './compute-tile.js';
import { MSAA_SAMPLE_COUNT, type CandidateAPipelineBank } from './pipelines.js';
import { isPassVisibleAtZoom, type LayerPassSpec } from './theme-plan.js';
import { TILE_UNIFORM_BYTES, alignUniformStride, packTileDrawUniforms } from './uniforms.js';

export interface UniformSlotBinding {
  readonly slotIdx: number;
  readonly dataCoord: TileKey;
  readonly pass: LayerPassSpec;
}

export interface CachedRenderBundles {
  key: string;
  slotBundles: GPURenderBundle[];
  symbolBundle: GPURenderBundle | null;
  drawCalls: number;
  bindings: UniformSlotBinding[];
}

export function createEmptyBundleCache(): CachedRenderBundles {
  return { key: '', slotBundles: [], symbolBundle: null, drawCalls: 0, bindings: [] };
}

/** Growable 256-byte-aligned dynamic uniform ring holding per-tile/pass `TileDrawUniforms`. */
export class TileUniformRing {
  readonly stride: number;
  private buffer: GPUBuffer;
  private cpuF32: Float32Array;
  private capSlots: number;
  private bindGroup: GPUBindGroup;

  constructor(
    private readonly device: GPUDevice,
    private readonly pipelines: CandidateAPipelineBank,
    private readonly terrainSampler: GPUSampler,
    initialSlots = 512,
  ) {
    this.stride = alignUniformStride(device.limits.minUniformBufferOffsetAlignment);
    this.capSlots = initialSlots;
    const bytes = this.capSlots * this.stride;
    this.buffer = device.createBuffer({
      label: 'ub-tile-ring',
      size: bytes,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.cpuF32 = new Float32Array(bytes / 4);
    this.bindGroup = this.buildTileBindGroup();
  }

  get tileBindGroup(): GPUBindGroup {
    return this.bindGroup;
  }

  get byteLength(): number {
    return this.capSlots * this.stride;
  }

  private buildTileBindGroup(): GPUBindGroup {
    return this.device.createBindGroup({
      label: 'bg-tile-ring',
      layout: this.pipelines.layouts.tileBgl,
      entries: [{ binding: 0, resource: { buffer: this.buffer, offset: 0, size: TILE_UNIFORM_BYTES } }],
    });
  }

  createTerrainBindGroup(view: GPUTextureView): GPUBindGroup {
    return this.device.createBindGroup({
      label: 'bg-terrain-tile',
      layout: this.pipelines.layouts.terrainTileBgl,
      entries: [
        { binding: 0, resource: { buffer: this.buffer, offset: 0, size: TILE_UNIFORM_BYTES } },
        { binding: 1, resource: view },
        { binding: 2, resource: this.terrainSampler },
      ],
    });
  }

  ensureCapacity(neededSlots: number, tileCache: ReadonlyMap<string, GpuTileEntry>): boolean {
    if (neededSlots <= this.capSlots) return false;
    let nextCap = this.capSlots;
    while (nextCap < neededSlots) nextCap *= 2;
    this.buffer.destroy();
    const bytes = nextCap * this.stride;
    this.buffer = this.device.createBuffer({
      label: 'ub-tile-ring',
      size: bytes,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.cpuF32 = new Float32Array(bytes / 4);
    this.capSlots = nextCap;
    this.bindGroup = this.buildTileBindGroup();
    for (const tile of tileCache.values()) {
      tile.terrainBindGroup = this.createTerrainBindGroup(tile.terrainView);
    }
    return true;
  }

  upload(cam: CameraViewState, bindings: ReadonlyArray<UniformSlotBinding>): void {
    if (bindings.length === 0) return;
    const matrixCache = new Map<string, Float32Array>();
    const strideFloats = this.stride / 4;
    for (const b of bindings) {
      const k = tileKeyStr(b.dataCoord);
      let mat = matrixCache.get(k);
      if (!mat) {
        mat = computeTileMatrixWebGpu(cam, b.dataCoord);
        matrixCache.set(k, mat);
      }
      packTileDrawUniforms(mat, b.dataCoord, b.pass, this.cpuF32, b.slotIdx * strideFloats);
    }
    this.device.queue.writeBuffer(this.buffer, 0, this.cpuF32.buffer, 0, bindings.length * this.stride);
  }

  destroy(): void {
    this.buffer.destroy();
  }
}

function recordTileSlotBundle(
  device: GPUDevice,
  pipelines: CandidateAPipelineBank,
  frameBindGroup: GPUBindGroup,
  ring: TileUniformRing,
  tileCache: ReadonlyMap<string, GpuTileEntry>,
  slot: RenderSlot,
  tilePasses: ReadonlyArray<LayerPassSpec>,
  bindings: UniformSlotBinding[],
): { bundle: GPURenderBundle; draws: number } {
  const encoder = device.createRenderBundleEncoder({
    label: `rb-slot-${tileKeyStr(slot.view)}`,
    colorFormats: ['rgba8unorm', 'rgba8unorm'],
    depthStencilFormat: 'depth24plus-stencil8',
    sampleCount: MSAA_SAMPLE_COUNT,
  });
  encoder.setBindGroup(0, frameBindGroup);
  const tile = tileCache.get(tileKeyStr(slot.data));
  let draws = 0;

  if (tile) {
    for (const pass of tilePasses) {
      if (pass.isTerrain) {
        const slotIdx = bindings.length;
        bindings.push({ slotIdx, dataCoord: slot.data, pass });
        encoder.setPipeline(pipelines.getScenePipeline(pass));
        encoder.setBindGroup(1, tile.terrainBindGroup, [slotIdx * ring.stride]);
        encoder.draw(6, 1, 0, 0);
        draws++;
        continue;
      }
      const mesh = tile.meshes.get(pass.id);
      if (!mesh) continue;
      const slotIdx = bindings.length;
      bindings.push({ slotIdx, dataCoord: slot.data, pass });
      encoder.setPipeline(pipelines.getScenePipeline(pass));
      encoder.setBindGroup(1, ring.tileBindGroup, [slotIdx * ring.stride]);
      encoder.setVertexBuffer(0, mesh.vertexBuffer);
      encoder.setIndexBuffer(mesh.indexBuffer, 'uint32');
      encoder.drawIndexed(mesh.indexCount, 1, 0, 0, 0);
      draws++;
    }
  }
  return { bundle: encoder.finish({ label: `rb-slot-${tileKeyStr(slot.view)}` }), draws };
}

function recordSymbolBundle(
  device: GPUDevice,
  pipelines: CandidateAPipelineBank,
  frameBindGroup: GPUBindGroup,
  ring: TileUniformRing,
  atlasBindGroup: GPUBindGroup | null,
  tileCache: ReadonlyMap<string, GpuTileEntry>,
  slots: ReadonlyArray<RenderSlot>,
  symbolPasses: ReadonlyArray<LayerPassSpec>,
  bindings: UniformSlotBinding[],
): { bundle: GPURenderBundle | null; draws: number } {
  if (!atlasBindGroup || symbolPasses.length === 0) return { bundle: null, draws: 0 };
  const uniqueData: TileKey[] = [];
  const seen = new Set<string>();
  for (const s of slots) {
    const k = tileKeyStr(s.data);
    if (seen.has(k)) continue;
    seen.add(k);
    uniqueData.push(s.data);
  }

  const encoder = device.createRenderBundleEncoder({
    label: 'rb-symbols',
    colorFormats: ['rgba8unorm', 'rgba8unorm'],
    depthStencilFormat: 'depth24plus-stencil8',
    sampleCount: MSAA_SAMPLE_COUNT,
  });
  encoder.setBindGroup(0, frameBindGroup);
  encoder.setBindGroup(2, atlasBindGroup);
  let draws = 0;

  for (const pass of symbolPasses) {
    for (const dataCoord of uniqueData) {
      const mesh = tileCache.get(tileKeyStr(dataCoord))?.meshes.get(pass.id);
      if (!mesh) continue;
      const slotIdx = bindings.length;
      bindings.push({ slotIdx, dataCoord, pass });
      encoder.setPipeline(pipelines.getScenePipeline(pass));
      encoder.setBindGroup(1, ring.tileBindGroup, [slotIdx * ring.stride]);
      encoder.setVertexBuffer(0, mesh.vertexBuffer);
      encoder.setIndexBuffer(mesh.indexBuffer, 'uint32');
      encoder.drawIndexed(mesh.indexCount, 1, 0, 0, 0);
      draws++;
    }
  }
  return { bundle: draws > 0 ? encoder.finish({ label: 'rb-symbols' }) : null, draws };
}

export interface BundleRebuildContext {
  readonly device: GPUDevice;
  readonly pipelines: CandidateAPipelineBank;
  readonly frameBindGroup: GPUBindGroup;
  readonly ring: TileUniformRing;
  readonly atlasBindGroup: GPUBindGroup | null;
  readonly tileCache: ReadonlyMap<string, GpuTileEntry>;
}

/** Reuses cached `GPURenderBundle`s across pan/zoom frames; re-records only when key changes. */
export function ensureRenderBundles(
  cache: CachedRenderBundles,
  ctx: BundleRebuildContext,
  styleId: BakeoffStyleId,
  cam: CameraViewState,
  drawPlan: ReadonlyArray<LayerPassSpec>,
  slots: ReadonlyArray<RenderSlot>,
): CachedRenderBundles {
  const key = computeBundleCacheKey(
    styleId, cam.zoom, drawPlan, slots, (dk) => ctx.tileCache.get(dk)?.revision ?? 0,
  );
  if (key === cache.key) return cache;

  const tilePasses = drawPlan.filter((p) => p.symbolOceanPass === null && isPassVisibleAtZoom(p, cam.zoom));
  const symbolPasses = drawPlan.filter((p) => p.symbolOceanPass !== null && isPassVisibleAtZoom(p, cam.zoom));
  ctx.ring.ensureCapacity(slots.length * (tilePasses.length + symbolPasses.length) + 16, ctx.tileCache);

  const bindings: UniformSlotBinding[] = [];
  const slotBundles: GPURenderBundle[] = [];
  let drawCalls = 0;

  for (const slot of slots) {
    const res = recordTileSlotBundle(
      ctx.device, ctx.pipelines, ctx.frameBindGroup, ctx.ring, ctx.tileCache, slot, tilePasses, bindings,
    );
    slotBundles.push(res.bundle);
    drawCalls += res.draws;
  }
  const sym = recordSymbolBundle(
    ctx.device, ctx.pipelines, ctx.frameBindGroup, ctx.ring,
    ctx.atlasBindGroup, ctx.tileCache, slots, symbolPasses, bindings,
  );
  drawCalls += sym.draws;

  return { key, slotBundles, symbolBundle: sym.bundle, drawCalls: drawCalls + 1, bindings };
}
