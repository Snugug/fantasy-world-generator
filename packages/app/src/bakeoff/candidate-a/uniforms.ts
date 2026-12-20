import type { SdfGlyphAtlas } from '@fantasy-maps/tiles';
import type { BakeoffStyleId } from '../types.js';
import { computePxPerMeter, type CameraViewState, type TileKey } from './camera.js';
import { getThemeGlobals, getThemeModeU32, type LayerPassSpec } from './theme-plan.js';

export const FRAME_UNIFORM_BYTES = 128;
export const TILE_UNIFORM_BYTES = 192;
export const TERRAIN_TILE_SIZE = 260;
export const TERRAIN_WORKGROUP_SIZE = 8;
export const LINE_WORKGROUP_SIZE = 64;
export const CLIPPED_SEGMENT_FLOATS = 16;
export const BYTES_PER_ROW_ALIGN = 256;
export const MAX_WORKGROUPS_PER_DIM = 65535;

export interface DispatchGrid {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly strideX: number;
}

/** Computes 2D workgroup dispatch counts for `size x size` terrain compute (`33x33` for `260x260`). */
export function computeTerrainDispatch(size = TERRAIN_TILE_SIZE): DispatchGrid {
  const groups = Math.max(1, Math.ceil(size / TERRAIN_WORKGROUP_SIZE));
  return { x: groups, y: groups, z: 1, strideX: groups * TERRAIN_WORKGROUP_SIZE };
}

/** Computes 1D (or 2D overflow-safe) workgroup dispatch counts for `segmentCount` line segments. */
export function computeLineDispatch(
  segmentCount: number,
  maxPerDim = MAX_WORKGROUPS_PER_DIM,
): DispatchGrid {
  if (segmentCount <= 0) {
    return { x: 0, y: 0, z: 0, strideX: 0 };
  }
  const totalGroups = Math.ceil(segmentCount / LINE_WORKGROUP_SIZE);
  const x = Math.min(totalGroups, maxPerDim);
  const y = Math.ceil(totalGroups / x);
  return { x, y, z: 1, strideX: x * LINE_WORKGROUP_SIZE };
}

/** Aligns dynamic uniform buffer slot stride to `max(256, minUniformBufferOffsetAlignment)`. */
export function alignUniformStride(minUniformBufferOffsetAlignment = 256): number {
  const align = Math.max(256, minUniformBufferOffsetAlignment);
  return Math.ceil(TILE_UNIFORM_BYTES / align) * align;
}

/** Aligns WebGPU `copyTextureToBuffer` `bytesPerRow` to a multiple of 256 bytes. */
export function alignBytesPerRow(widthPx: number, bytesPerPixel = 4): number {
  const raw = Math.max(1, widthPx) * bytesPerPixel;
  return Math.ceil(raw / BYTES_PER_ROW_ALIGN) * BYTES_PER_ROW_ALIGN;
}

/**
 * Strips 256-byte row padding from a mapped `copyTextureToBuffer` staging buffer into tightly
 * packed top-down `RGBA8` (`width * height * 4` bytes), optionally swizzling `BGRA8 -> RGBA8`.
 */
export function stripRowPadding(
  padded: Uint8Array,
  width: number,
  height: number,
  bytesPerRow: number,
  swizzleBgra = false,
): Uint8Array {
  const rowBytes = width * 4;
  const out = new Uint8Array(rowBytes * height);
  for (let row = 0; row < height; row++) {
    const srcOff = row * bytesPerRow;
    const dstOff = row * rowBytes;
    if (!swizzleBgra) {
      out.set(padded.subarray(srcOff, srcOff + rowBytes), dstOff);
      continue;
    }
    for (let x = 0; x < rowBytes; x += 4) {
      out[dstOff + x] = padded[srcOff + x + 2]!;
      out[dstOff + x + 1] = padded[srcOff + x + 1]!;
      out[dstOff + x + 2] = padded[srcOff + x]!;
      out[dstOff + x + 3] = padded[srcOff + x + 3]!;
    }
  }
  return out;
}

/**
 * Packs `@group(0) @binding(0)` `FrameUniforms` (exact 128-byte WGSL layout per `bakeoff_wgsl/README.md`).
 * Byte offsets: viewport_size(0), zoom(8), pixel_ratio(12), sun_dir(16), px_per_meter(24), time(28),
 * theme_mode(32 u32), _pad0(36 u32), grain_strength(40), vignette_strength(44), ocean_bg_color(48),
 * ocean_color(64), lake_color(80), salt_lake_color(96), shallow_tint(112).
 */
export function packFrameUniforms(
  styleId: BakeoffStyleId,
  cam: CameraViewState,
  timeSec: number,
  outBuf: ArrayBuffer = new ArrayBuffer(FRAME_UNIFORM_BYTES),
): ArrayBuffer {
  const f32 = new Float32Array(outBuf, 0, 32);
  const u32 = new Uint32Array(outBuf, 0, 32);
  const g = getThemeGlobals(styleId);

  f32[0] = cam.widthCssPx;
  f32[1] = cam.heightCssPx;
  f32[2] = cam.zoom;
  f32[3] = Math.max(1.0, cam.dpr);
  f32[4] = g.sunDir[0];
  f32[5] = g.sunDir[1];
  f32[6] = computePxPerMeter(cam);
  f32[7] = timeSec;
  u32[8] = getThemeModeU32(styleId);
  u32[9] = 0;
  f32[10] = g.grainStrength;
  f32[11] = g.vignetteStrength;
  f32.set(g.oceanBgColor, 12);
  f32.set(g.oceanColor, 16);
  f32.set(g.lakeColor, 20);
  f32.set(g.saltLakeColor, 24);
  f32.set(g.shallowTint, 28);
  return outBuf;
}

/**
 * Packs `@group(1) @binding(0)` `TileDrawUniforms` (exact 192-byte WGSL layout per `bakeoff_wgsl/README.md`).
 * Byte offsets: tile_matrix(0..64), tile_coord(64..80 = [x, y, z, opacity]), params0(80..96),
 * params1(96..112), color_a(112..128), color_b(128..144), color_c(144..160), extra(160..176), _pad1(176..192).
 */
export function packTileDrawUniforms(
  tileMatrix: Float32Array,
  coord: TileKey,
  pass: LayerPassSpec,
  outF32: Float32Array = new Float32Array(TILE_UNIFORM_BYTES / 4),
  floatOffset = 0,
): Float32Array {
  outF32.set(tileMatrix, floatOffset);
  outF32[floatOffset + 16] = coord.x;
  outF32[floatOffset + 17] = coord.y;
  outF32[floatOffset + 18] = coord.z;
  outF32[floatOffset + 19] = pass.opacity;
  outF32.set(pass.params0, floatOffset + 20);
  outF32.set(pass.params1, floatOffset + 24);
  outF32.set(pass.colorA, floatOffset + 28);
  outF32.set(pass.colorB, floatOffset + 32);
  outF32.set(pass.colorC, floatOffset + 36);
  outF32.set(pass.extra, floatOffset + 40);
  outF32[floatOffset + 44] = 0;
  outF32[floatOffset + 45] = 0;
  outF32[floatOffset + 46] = 0;
  outF32[floatOffset + 47] = 0;
  return outF32;
}

/**
 * Packs an `SdfGlyphAtlas` into the flat `Float32Array` consumed by
 * `WorldHandle::bakeoff_init_slice_cache` (`GlyphMetricsTable::from_packed_f32`).
 */
export function packGlyphMetricsF32(atlas: SdfGlyphAtlas): Float32Array {
  const entries = Object.entries(atlas.glyphs);
  const out = new Float32Array(2 + entries.length * 10);
  out[0] = atlas.baseFontSize;
  out[1] = atlas.buffer ?? (atlas.baseFontSize >= 48 ? 12 : atlas.baseFontSize >= 36 ? 4 : 3);
  let off = 2;
  for (const [ch, g] of entries) {
    const cp = ch.codePointAt(0);
    if (cp === undefined) continue;
    out[off] = cp;
    out[off + 1] = g.u0;
    out[off + 2] = g.v0;
    out[off + 3] = g.u1;
    out[off + 4] = g.v1;
    out[off + 5] = g.width;
    out[off + 6] = g.height;
    out[off + 7] = g.glyphLeft;
    out[off + 8] = g.glyphTop;
    out[off + 9] = g.glyphAdvance;
    off += 10;
  }
  return out.subarray(0, off);
}
