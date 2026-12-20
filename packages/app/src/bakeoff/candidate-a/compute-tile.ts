import type { TileTimingSample } from '../types.js';
import { tileKeyStr, type TileKey } from './camera.js';
import type { CandidateAPipelineBank } from './pipelines.js';
import {
  CLIPPED_SEGMENT_FLOATS,
  TERRAIN_TILE_SIZE,
  computeLineDispatch,
  computeTerrainDispatch,
} from './uniforms.js';
import {
  LINE_PARAMS_STRIDE,
  MAX_LINE_LAYERS,
  createStorageBuffer,
  packTerrainTileParams,
  uploadWorldTerrainTables,
  type TerrainGpuTablesJs,
  type WorldTerrainGpuResources,
} from './world-terrain-gpu.js';

export { uploadWorldTerrainTables, type TerrainGpuTablesJs, type WorldTerrainGpuResources };

export interface RawMeshJs {
  vertices: Float32Array;
  indices: Uint32Array;
}

export interface ClippedSegmentsBundleJs {
  polygons: Record<string, RawMeshJs>;
  symbols: Record<string, RawMeshJs>;
  lineSegments: Record<string, Float32Array>;
}

export interface GpuMeshHandle {
  readonly vertexBuffer: GPUBuffer;
  readonly indexBuffer: GPUBuffer;
  readonly indexCount: number;
  readonly gpuBytes: number;
}

export interface GpuTileEntry {
  readonly key: string;
  readonly coord: TileKey;
  readonly revision: number;
  readonly terrainTex: GPUTexture;
  readonly terrainView: GPUTextureView;
  terrainBindGroup: GPUBindGroup;
  readonly meshes: Map<string, GpuMeshHandle>;
  readonly gpuBytes: number;
  lastUsedFrame: number;
}

const TERRAIN_TEX_BYTES = TERRAIN_TILE_SIZE * TERRAIN_TILE_SIZE * 16;

function createVertexIndexPair(
  device: GPUDevice,
  label: string,
  mesh: RawMeshJs,
): GpuMeshHandle | null {
  if (mesh.vertices.length === 0 || mesh.indices.length === 0) return null;
  const vbBytes = mesh.vertices.byteLength;
  const ibBytes = mesh.indices.byteLength;
  const vertexBuffer = device.createBuffer({
    label: `vb-${label}`,
    size: vbBytes,
    usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
  });
  const indexBuffer = device.createBuffer({
    label: `ib-${label}`,
    size: ibBytes,
    usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
  });
  device.queue.writeBuffer(vertexBuffer, 0, mesh.vertices.buffer, mesh.vertices.byteOffset, vbBytes);
  device.queue.writeBuffer(indexBuffer, 0, mesh.indices.buffer, mesh.indices.byteOffset, ibBytes);
  return { vertexBuffer, indexBuffer, indexCount: mesh.indices.length, gpuBytes: vbBytes + ibBytes };
}

interface PendingLineDispatch {
  readonly bindGroup: GPUBindGroup;
  readonly dispatchX: number;
  readonly dispatchY: number;
  readonly tempSegBuf: GPUBuffer;
}

function prepareLineDispatches(
  device: GPUDevice,
  pipelines: CandidateAPipelineBank,
  world: WorldTerrainGpuResources,
  lineSegments: Record<string, Float32Array>,
  meshes: Map<string, GpuMeshHandle>,
  key: string,
): { dispatches: PendingLineDispatch[]; gpuBytes: number } {
  const dispatches: PendingLineDispatch[] = [];
  let gpuBytes = 0;
  let slotIdx = 0;

  for (const [layerId, segData] of Object.entries(lineSegments)) {
    const segCount = Math.floor(segData.length / CLIPPED_SEGMENT_FLOATS);
    if (segCount <= 0 || slotIdx >= MAX_LINE_LAYERS) continue;

    const grid = computeLineDispatch(segCount);
    const paramOffset = slotIdx * LINE_PARAMS_STRIDE;
    slotIdx++;
    const paramData = new Uint32Array([segCount, grid.strideX, 0, 0]);
    device.queue.writeBuffer(world.lineParamsBuf, paramOffset, paramData);

    const segBuf = createStorageBuffer(device, `sb-seg-${key}-${layerId}`, segData, 64);
    const vbBytes = segCount * 4 * 10 * 4;
    const ibBytes = segCount * 6 * 4;
    const vertexBuffer = device.createBuffer({
      label: `vb-cs-${key}-${layerId}`,
      size: vbBytes,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.STORAGE,
    });
    const indexBuffer = device.createBuffer({
      label: `ib-cs-${key}-${layerId}`,
      size: ibBytes,
      usage: GPUBufferUsage.INDEX | GPUBufferUsage.STORAGE,
    });

    const bindGroup = device.createBindGroup({
      label: `bg-line-cs-${key}-${layerId}`,
      layout: pipelines.layouts.lineExtrudeBgl,
      entries: [
        { binding: 0, resource: { buffer: world.lineParamsBuf, offset: paramOffset, size: 16 } },
        { binding: 1, resource: { buffer: segBuf.buffer } },
        { binding: 2, resource: { buffer: vertexBuffer } },
        { binding: 3, resource: { buffer: indexBuffer } },
      ],
    });
    meshes.set(layerId, { vertexBuffer, indexBuffer, indexCount: segCount * 6, gpuBytes: vbBytes + ibBytes });
    gpuBytes += vbBytes + ibBytes;
    dispatches.push({ bindGroup, dispatchX: grid.x, dispatchY: grid.y, tempSegBuf: segBuf.buffer });
  }
  return { dispatches, gpuBytes };
}

function uploadCpuMeshes(
  device: GPUDevice,
  bundle: ClippedSegmentsBundleJs,
  meshes: Map<string, GpuMeshHandle>,
  key: string,
): number {
  let gpuBytes = 0;
  for (const group of [bundle.polygons, bundle.symbols]) {
    for (const [layerId, raw] of Object.entries(group)) {
      const handle = createVertexIndexPair(device, `${key}-${layerId}`, raw);
      if (handle) {
        meshes.set(layerId, handle);
        gpuBytes += handle.gpuBytes;
      }
    }
  }
  return gpuBytes;
}

function dispatchTileCompute(
  device: GPUDevice,
  pipelines: CandidateAPipelineBank,
  world: WorldTerrainGpuResources,
  terrainOutBg: GPUBindGroup,
  dispatches: ReadonlyArray<PendingLineDispatch>,
  coord: TileKey,
  key: string,
): void {
  device.queue.writeBuffer(world.paramsBuf, 0, packTerrainTileParams(world, coord));
  const encoder = device.createCommandEncoder({ label: `enc-tile-cs-${key}` });
  const pass = encoder.beginComputePass({ label: `cs-tile-${key}` });
  const terrainGrid = computeTerrainDispatch(TERRAIN_TILE_SIZE);
  pass.setPipeline(pipelines.terrainCompute);
  pass.setBindGroup(0, world.worldBindGroup);
  pass.setBindGroup(1, terrainOutBg);
  pass.dispatchWorkgroups(terrainGrid.x, terrainGrid.y, terrainGrid.z);

  if (dispatches.length > 0) {
    pass.setPipeline(pipelines.lineExtrudeCompute);
    for (const d of dispatches) {
      pass.setBindGroup(0, d.bindGroup);
      pass.dispatchWorkgroups(d.dispatchX, d.dispatchY, 1);
    }
  }
  pass.end();
  device.queue.submit([encoder.finish()]);

  if (dispatches.length > 0) {
    const temps = dispatches.map((d) => d.tempSegBuf);
    void device.queue.onSubmittedWorkDone().then(() => {
      for (const b of temps) b.destroy();
    });
  }
}

/**
 * Compiles one tile's CPU meshes + compact line segments, uploads CPU buffers, and dispatches
 * `terrain-compute.wgsl` + `line-extrude-compute.wgsl` in ONE WebGPU compute pass (zero CPU readback).
 */
export function buildGpuTile(
  device: GPUDevice,
  pipelines: CandidateAPipelineBank,
  world: WorldTerrainGpuResources,
  compileClippedSegments: (z: number, x: number, y: number) => ClippedSegmentsBundleJs,
  createTerrainBindGroup: (view: GPUTextureView) => GPUBindGroup,
  coord: TileKey,
  revision: number,
  frameIndex: number,
): { entry: GpuTileEntry; sample: TileTimingSample } {
  const key = tileKeyStr(coord);
  const tTotal0 = performance.now();

  const tCpu0 = performance.now();
  const bundle = compileClippedSegments(coord.z, coord.x, coord.y);
  const cpuPrepMs = performance.now() - tCpu0;

  const tUpload0 = performance.now();
  const meshes = new Map<string, GpuMeshHandle>();
  let gpuBytes = TERRAIN_TEX_BYTES + uploadCpuMeshes(device, bundle, meshes, key);

  const terrainTex = device.createTexture({
    label: `tex-terrain-${key}`,
    size: [TERRAIN_TILE_SIZE, TERRAIN_TILE_SIZE],
    format: 'rgba32float',
    usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
  });
  const terrainView = terrainTex.createView({ label: `view-terrain-${key}` });
  const terrainOutBg = device.createBindGroup({
    label: `bg-terrain-out-${key}`,
    layout: pipelines.layouts.terrainComputeOutBgl,
    entries: [{ binding: 0, resource: terrainView }],
  });
  const linePrep = prepareLineDispatches(device, pipelines, world, bundle.lineSegments, meshes, key);
  gpuBytes += linePrep.gpuBytes;
  const uploadMs = performance.now() - tUpload0;

  const tGpu0 = performance.now();
  dispatchTileCompute(device, pipelines, world, terrainOutBg, linePrep.dispatches, coord, key);
  const gpuComputeMs = performance.now() - tGpu0;

  const entry: GpuTileEntry = {
    key,
    coord,
    revision,
    terrainTex,
    terrainView,
    terrainBindGroup: createTerrainBindGroup(terrainView),
    meshes,
    gpuBytes,
    lastUsedFrame: frameIndex,
  };
  const totalMs = performance.now() - tTotal0;
  return {
    entry,
    sample: { z: coord.z, x: coord.x, y: coord.y, totalMs, gpuComputeMs, cpuPrepMs, uploadMs },
  };
}

export function destroyGpuTile(entry: GpuTileEntry): void {
  entry.terrainTex.destroy();
  for (const m of entry.meshes.values()) {
    m.vertexBuffer.destroy();
    m.indexBuffer.destroy();
  }
  entry.meshes.clear();
}
