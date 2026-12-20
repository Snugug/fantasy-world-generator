import { lonLatToMercatorNormalized } from '@fantasy-maps/core';
import type { TileKey } from './camera.js';
import { withGpuErrorScopes, type CandidateAPipelineBank } from './pipelines.js';

export interface TerrainGpuTablesJs {
  bounds: Float32Array;
  cellCount: number;
  realCellCount: number;
  decayScale: number;
  avgSpacing: number;
  planetRadiusMeters: number;
  cellData: Float32Array;
  triIndices: Uint32Array;
  gridOffsets: Uint32Array;
  gridTris: Uint32Array;
  volcanoSpecs: Float32Array;
  escarpments: Float32Array;
}

export interface WorldTerrainGpuResources {
  readonly paramsBuf: GPUBuffer;
  readonly lineParamsBuf: GPUBuffer;
  readonly worldBindGroup: GPUBindGroup;
  readonly tables: TerrainGpuTablesJs;
  readonly volcanoProj: readonly [number, number, number, number];
  readonly volcanoCount: number;
  readonly escarpmentCount: number;
  readonly gpuBytes: number;
  destroy(): void;
}

export const TERRAIN_PARAMS_BYTES = 96;
export const LINE_PARAMS_STRIDE = 256;
export const MAX_LINE_LAYERS = 16;

export function createStorageBuffer(
  device: GPUDevice,
  label: string,
  data: Float32Array | Uint32Array,
  minBytes = 64,
): { buffer: GPUBuffer; bytes: number } {
  const byteLen = Math.max(minBytes, Math.ceil(data.byteLength / 4) * 4);
  const buffer = device.createBuffer({
    label,
    size: byteLen,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  if (data.byteLength > 0) {
    device.queue.writeBuffer(buffer, 0, data.buffer, data.byteOffset, data.byteLength);
  }
  return { buffer, bytes: byteLen };
}

/** Uploads immutable world-level `TerrainGpuTables` once into GPU read-only storage buffers. */
export async function uploadWorldTerrainTables(
  device: GPUDevice,
  pipelines: CandidateAPipelineBank,
  tables: TerrainGpuTablesJs,
): Promise<WorldTerrainGpuResources> {
  return withGpuErrorScopes(device, 'upload-world-terrain', () => {
    const paramsBuf = device.createBuffer({
      label: 'ub-terrain-cs-params',
      size: TERRAIN_PARAMS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const lineParamsBuf = device.createBuffer({
      label: 'ub-line-cs-params',
      size: LINE_PARAMS_STRIDE * MAX_LINE_LAYERS,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const cellBuf = createStorageBuffer(device, 'sb-cells', tables.cellData, 32);
    const triBuf = createStorageBuffer(device, 'sb-tris', tables.triIndices, 12);
    const offBuf = createStorageBuffer(device, 'sb-grid-off', tables.gridOffsets, 16);
    const gTriBuf = createStorageBuffer(device, 'sb-grid-tris', tables.gridTris, 16);
    const volcBuf = createStorageBuffer(device, 'sb-volcanoes', tables.volcanoSpecs, 64);
    const escBuf = createStorageBuffer(device, 'sb-escarpments', tables.escarpments, 64);

    const worldBindGroup = device.createBindGroup({
      label: 'bg-terrain-cs-world',
      layout: pipelines.layouts.terrainComputeWorldBgl,
      entries: [
        { binding: 0, resource: { buffer: paramsBuf } },
        { binding: 1, resource: { buffer: cellBuf.buffer } },
        { binding: 2, resource: { buffer: triBuf.buffer } },
        { binding: 3, resource: { buffer: offBuf.buffer } },
        { binding: 4, resource: { buffer: gTriBuf.buffer } },
        { binding: 5, resource: { buffer: volcBuf.buffer } },
        { binding: 6, resource: { buffer: escBuf.buffer } },
      ],
    });

    const b = tables.bounds;
    const [nxMin, nySouth] = lonLatToMercatorNormalized(b[0]!, b[1]!);
    const [nxMax, nyNorth] = lonLatToMercatorNormalized(b[2]!, b[3]!);
    const invSpanNx = Math.abs(nxMax - nxMin) > 1e-12 ? 1 / (nxMax - nxMin) : 0;
    const invSpanNy = Math.abs(nyNorth - nySouth) > 1e-12 ? 1 / (nyNorth - nySouth) : 0;
    const gpuBytes =
      TERRAIN_PARAMS_BYTES +
      LINE_PARAMS_STRIDE * MAX_LINE_LAYERS +
      cellBuf.bytes + triBuf.bytes + offBuf.bytes + gTriBuf.bytes + volcBuf.bytes + escBuf.bytes;

    return {
      paramsBuf,
      lineParamsBuf,
      worldBindGroup,
      tables,
      volcanoProj: [nxMin, nySouth, invSpanNx, invSpanNy],
      volcanoCount: Math.floor(tables.volcanoSpecs.length / 16),
      escarpmentCount: Math.floor(tables.escarpments.length / 16),
      gpuBytes,
      destroy(): void {
        paramsBuf.destroy();
        lineParamsBuf.destroy();
        cellBuf.buffer.destroy();
        triBuf.buffer.destroy();
        offBuf.buffer.destroy();
        gTriBuf.buffer.destroy();
        volcBuf.buffer.destroy();
        escBuf.buffer.destroy();
      },
    };
  });
}

/** Packs the 96-byte `TerrainTileParams` uniform struct for `terrain-compute.wgsl`. */
export function packTerrainTileParams(world: WorldTerrainGpuResources, coord: TileKey): ArrayBuffer {
  const buf = new ArrayBuffer(TERRAIN_PARAMS_BYTES);
  const f32 = new Float32Array(buf);
  const u32 = new Uint32Array(buf);
  const b = world.tables.bounds;
  const invSpanLon = 1 / Math.max(1e-6, b[2]! - b[0]!);
  const invSpanLat = 1 / Math.max(1e-6, b[3]! - b[1]!);

  f32[0] = b[0]!;
  f32[1] = b[1]!;
  f32[2] = b[2]!;
  f32[3] = b[3]!;
  u32[4] = coord.z >>> 0;
  u32[5] = coord.x >>> 0;
  u32[6] = coord.y >>> 0;
  u32[7] = 0;
  f32[8] = world.tables.decayScale;
  f32[9] = world.tables.avgSpacing;
  f32[10] = invSpanLon;
  f32[11] = invSpanLat;
  u32[12] = world.tables.cellCount >>> 0;
  u32[13] = world.tables.realCellCount >>> 0;
  u32[14] = world.volcanoCount >>> 0;
  u32[15] = world.escarpmentCount >>> 0;
  f32[16] = world.volcanoProj[0];
  f32[17] = world.volcanoProj[1];
  f32[18] = world.volcanoProj[2];
  f32[19] = world.volcanoProj[3];
  f32[20] = 16 / 9;
  return buf;
}
