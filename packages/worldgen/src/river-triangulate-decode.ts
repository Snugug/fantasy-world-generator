interface WasmRiverWaterTileBuffers {
  riverWater: { vertices: Float32Array; indices: Uint32Array };
  riverBars: { vertices: Float32Array; indices: Uint32Array };
}

export interface WasmLineGpuBuffers {
  vertices: Float32Array;
  indices: Uint32Array;
}

export interface WasmStaticVectorTileBuffers {
  polygons: Record<'map-ocean' | 'landmass' | 'lakes' | 'biomes' | 'polities', { vertices: Float32Array; indices: Uint32Array }>;
  lines: Record<'coastlines' | 'borders' | 'map-frame', WasmLineGpuBuffers>;
}

export interface WasmTileBundleBuffers {
  terrainField: Float32Array;
  staticVectors: WasmStaticVectorTileBuffers;
  riverWater: WasmRiverWaterTileBuffers['riverWater'];
  riverBars: WasmRiverWaterTileBuffers['riverBars'];
  riverLines: WasmLineGpuBuffers;
}

const EMPTY_F32 = new Float32Array(0);
const EMPTY_U32 = new Uint32Array(0);

/** Decodes the fused LE binary buffer emitted by `WorldHandle::compile_tile_bundle()`. */
export function decodeCompiledTileBundle(bytes: Uint8Array): WasmTileBundleBuffers {
  const aligned = bytes.byteOffset % 4 === 0 ? bytes : bytes.slice();
  const dv = new DataView(aligned.buffer, aligned.byteOffset, aligned.byteLength);
  const terrainF32Len = dv.getUint32(0, true);
  const staticBytesLen = dv.getUint32(4, true);
  const rwBytesLen = dv.getUint32(8, true);
  const rlBytesLen = dv.getUint32(12, true);
  let off = 16;
  const terrainField =
    terrainF32Len > 0
      ? new Float32Array(aligned.buffer, aligned.byteOffset + off, terrainF32Len).slice()
      : EMPTY_F32;
  off += terrainF32Len * 4;
  const staticVectors = decodeCompiledStaticVectorTile(aligned.subarray(off, off + staticBytesLen));
  off += staticBytesLen;
  const { riverWater, riverBars } = decodeCompiledRiverWaterTile(aligned.subarray(off, off + rwBytesLen));
  off += rwBytesLen;
  const riverLines = decodeCompiledRiverLinesTile(aligned.subarray(off, off + rlBytesLen));
  return { terrainField, staticVectors, riverWater, riverBars, riverLines };
}

/** Decodes the river-lines section of a tile bundle (4-byte-aligned LE). */
function decodeCompiledRiverLinesTile(bytes: Uint8Array): WasmLineGpuBuffers {
  if (bytes.byteLength < 8) return { vertices: EMPTY_F32, indices: EMPTY_U32 };
  const aligned = bytes.byteOffset % 4 === 0 ? bytes : bytes.slice();
  const dv = new DataView(aligned.buffer, aligned.byteOffset, aligned.byteLength);
  const vLen = dv.getUint32(0, true);
  const iLen = dv.getUint32(4, true);
  const vertices =
    vLen > 0 ? new Float32Array(aligned.buffer, aligned.byteOffset + 8, vLen).slice() : EMPTY_F32;
  const indices =
    iLen > 0 ? new Uint32Array(aligned.buffer, aligned.byteOffset + 8 + vLen * 4, iLen).slice() : EMPTY_U32;
  return { vertices, indices };
}

/** Decodes the 8-layer static-vector section of a tile bundle (LE). */
function decodeCompiledStaticVectorTile(bytes: Uint8Array): WasmStaticVectorTileBuffers {
  const empty = () => ({ vertices: EMPTY_F32, indices: EMPTY_U32 });
  if (bytes.byteLength < 64) {
    return {
      polygons: { 'map-ocean': empty(), landmass: empty(), lakes: empty(), biomes: empty(), polities: empty() },
      lines: { coastlines: empty(), borders: empty(), 'map-frame': empty() },
    };
  }
  const aligned = bytes.byteOffset % 4 === 0 ? bytes : bytes.slice();
  const dv = new DataView(aligned.buffer, aligned.byteOffset, aligned.byteLength);
  const vLens = new Uint32Array(8);
  const iLens = new Uint32Array(8);
  for (let i = 0; i < 8; i++) {
    vLens[i] = dv.getUint32(i * 8, true);
    iLens[i] = dv.getUint32(i * 8 + 4, true);
  }
  let off = 64;
  const bufs: Array<{ vertices: Float32Array; indices: Uint32Array }> = new Array(8);
  for (let i = 0; i < 8; i++) {
    const vl = vLens[i]!;
    const il = iLens[i]!;
    const vertices =
      vl > 0 ? new Float32Array(aligned.buffer, aligned.byteOffset + off, vl).slice() : EMPTY_F32;
    off += vl * 4;
    const indices =
      il > 0 ? new Uint32Array(aligned.buffer, aligned.byteOffset + off, il).slice() : EMPTY_U32;
    off += il * 4;
    bufs[i] = { vertices, indices };
  }
  return {
    polygons: {
      'map-ocean': bufs[0]!,
      landmass: bufs[1]!,
      lakes: bufs[2]!,
      biomes: bufs[3]!,
      polities: bufs[4]!,
    },
    lines: {
      coastlines: bufs[5]!,
      borders: bufs[6]!,
      'map-frame': bufs[7]!,
    },
  };
}

/** Decodes the river water & gravel-bar section of a tile bundle (4-byte-aligned LE). */
function decodeCompiledRiverWaterTile(bytes: Uint8Array): WasmRiverWaterTileBuffers {
  if (bytes.byteLength < 16) {
    return {
      riverWater: { vertices: EMPTY_F32, indices: EMPTY_U32 },
      riverBars: { vertices: EMPTY_F32, indices: EMPTY_U32 },
    };
  }
  const aligned = bytes.byteOffset % 4 === 0 ? bytes : bytes.slice();
  const dv = new DataView(aligned.buffer, aligned.byteOffset, aligned.byteLength);
  const wVlen = dv.getUint32(0, true);
  const wIlen = dv.getUint32(4, true);
  const bVlen = dv.getUint32(8, true);
  const bIlen = dv.getUint32(12, true);
  let off = 16;
  const wVerts =
    wVlen > 0 ? new Float32Array(aligned.buffer, aligned.byteOffset + off, wVlen).slice() : EMPTY_F32;
  off += wVlen * 4;
  const wIdx =
    wIlen > 0 ? new Uint32Array(aligned.buffer, aligned.byteOffset + off, wIlen).slice() : EMPTY_U32;
  off += wIlen * 4;
  const bVerts =
    bVlen > 0 ? new Float32Array(aligned.buffer, aligned.byteOffset + off, bVlen).slice() : EMPTY_F32;
  off += bVlen * 4;
  const bIdx =
    bIlen > 0 ? new Uint32Array(aligned.buffer, aligned.byteOffset + off, bIlen).slice() : EMPTY_U32;
  return {
    riverWater: { vertices: wVerts, indices: wIdx },
    riverBars: { vertices: bVerts, indices: bIdx },
  };
}
