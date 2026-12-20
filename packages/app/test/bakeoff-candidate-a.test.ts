import { describe, expect, it } from 'vitest';
import type { SdfGlyphAtlas } from '@fantasy-maps/tiles';
import {
  computeBundleCacheKey,
  computeScissorWebGpu,
  computeTileMatrixWebGpu,
  resolveRenderSlots,
  type CameraViewState,
  type TileKey,
} from '../src/bakeoff/candidate-a/camera.js';
import {
  buildSliceDrawPlan,
  getPostProcessKind,
  getThemeGlobals,
} from '../src/bakeoff/candidate-a/theme-plan.js';
import {
  BYTES_PER_ROW_ALIGN,
  FRAME_UNIFORM_BYTES,
  TILE_UNIFORM_BYTES,
  alignBytesPerRow,
  alignUniformStride,
  computeLineDispatch,
  computeTerrainDispatch,
  packFrameUniforms,
  packGlyphMetricsF32,
  packTileDrawUniforms,
  stripRowPadding,
} from '../src/bakeoff/candidate-a/uniforms.js';

function makeCam(overrides: Partial<CameraViewState> = {}): CameraViewState {
  return {
    centerLon: 0,
    centerLat: 10,
    zoom: 5.0,
    widthCssPx: 1280,
    heightCssPx: 720,
    dpr: 1,
    planetRadiusMeters: 6_371_000,
    ...overrides,
  };
}

describe('Candidate A WebGPU compute dispatch helpers', () => {
  it('computes 33x33x1 workgroups for 260x260 terrain compute', () => {
    expect(computeTerrainDispatch()).toEqual({ x: 33, y: 33, z: 1, strideX: 264 });
    expect(computeTerrainDispatch(260)).toEqual({ x: 33, y: 33, z: 1, strideX: 264 });
    expect(computeTerrainDispatch(256)).toEqual({ x: 32, y: 32, z: 1, strideX: 256 });
    expect(computeTerrainDispatch(8)).toEqual({ x: 1, y: 1, z: 1, strideX: 8 });
    expect(computeTerrainDispatch(9)).toEqual({ x: 2, y: 2, z: 1, strideX: 16 });
  });

  it('computes 1D and 2D-overflow workgroup counts for line extrusion compute', () => {
    expect(computeLineDispatch(0)).toEqual({ x: 0, y: 0, z: 0, strideX: 0 });
    expect(computeLineDispatch(1)).toEqual({ x: 1, y: 1, z: 1, strideX: 64 });
    expect(computeLineDispatch(64)).toEqual({ x: 1, y: 1, z: 1, strideX: 64 });
    expect(computeLineDispatch(65)).toEqual({ x: 2, y: 1, z: 1, strideX: 128 });
    expect(computeLineDispatch(1000)).toEqual({ x: 16, y: 1, z: 1, strideX: 1024 });

    // 2D overflow fallback when total workgroups exceed maxPerDim
    const overflow = computeLineDispatch(64 * 100, 64);
    expect(overflow).toEqual({ x: 64, y: 2, z: 1, strideX: 64 * 64 });
    expect(overflow.x * overflow.y * 64).toBeGreaterThanOrEqual(64 * 100);
  });
});

describe('Candidate A Render Bundle cache key and slot resolution', () => {
  it('stays stable across pan/zoom within the same tile set & pass visibility, and invalidates on changes', () => {
    const cleanPlan = buildSliceDrawPlan('clean-atlas');
    const parchPlan = buildSliceDrawPlan('fantasy-parchment');
    const tileA: TileKey = { z: 5, x: 15, y: 15 };
    const tileB: TileKey = { z: 5, x: 16, y: 15 };
    const cam1 = makeCam({ centerLon: 0, centerLat: 10, zoom: 5.0 });
    const cam2 = makeCam({ centerLon: 0.25, centerLat: 10.1, zoom: 5.2 });
    const slots1 = [
      { view: tileA, data: tileA, scissor: [0, 0, 640, 720] as const, matrix: computeTileMatrixWebGpu(cam1, tileA) },
      { view: tileB, data: tileB, scissor: [640, 0, 640, 720] as const, matrix: computeTileMatrixWebGpu(cam1, tileB) },
    ];
    const slots2 = [
      { view: tileA, data: tileA, scissor: [10, 0, 630, 720] as const, matrix: computeTileMatrixWebGpu(cam2, tileA) },
      { view: tileB, data: tileB, scissor: [640, 0, 640, 720] as const, matrix: computeTileMatrixWebGpu(cam2, tileB) },
    ];
    const revs = new Map<string, number>([
      ['5/15/15', 1],
      ['5/16/15', 2],
    ]);
    const revOf = (k: string) => revs.get(k) ?? 0;

    const k1 = computeBundleCacheKey('clean-atlas', cam1.zoom, cleanPlan, slots1, revOf);
    const k2 = computeBundleCacheKey('clean-atlas', cam2.zoom, cleanPlan, slots2, revOf);
    expect(k2).toBe(k1);

    // Style switch invalidates
    const kStyle = computeBundleCacheKey('fantasy-parchment', cam1.zoom, parchPlan, slots1, revOf);
    expect(kStyle).not.toBe(k1);

    // Zoom crossing river-bars (6.2) / city (7.0) / micro-labels (14.0) invalidates
    const kZoom65 = computeBundleCacheKey('clean-atlas', 6.5, cleanPlan, slots1, revOf);
    const kZoom70 = computeBundleCacheKey('clean-atlas', 7.0, cleanPlan, slots1, revOf);
    const kZoom14 = computeBundleCacheKey('clean-atlas', 14.0, cleanPlan, slots1, revOf);
    expect(kZoom65).not.toBe(k1);
    expect(kZoom70).not.toBe(kZoom65);
    expect(kZoom14).not.toBe(kZoom70);

    // Tile revision bump invalidates
    revs.set('5/15/15', 3);
    const kRev = computeBundleCacheKey('clean-atlas', cam1.zoom, cleanPlan, slots1, revOf);
    expect(kRev).not.toBe(k1);

    // Visible tile set change invalidates
    const kSubset = computeBundleCacheKey('clean-atlas', cam1.zoom, cleanPlan, [slots1[0]!], revOf);
    expect(kSubset).not.toBe(kRev);
  });

  it('resolves exact tiles, ancestor fallbacks, and WebGPU top-down scissors', () => {
    const cam = makeCam({ centerLon: 0, centerLat: 0, zoom: 5.0 });
    const cached = new Set<string>(['4/7/7', '4/8/7', '4/7/8', '4/8/8']);
    const { slots, missing } = resolveRenderSlots(cam, (k) => cached.has(k), 4);
    expect(missing.length).toBeGreaterThan(0);
    expect(slots.length).toBeGreaterThan(0);
    for (const s of slots) {
      expect(s.data.z).toBe(4);
      expect(s.scissor[2]).toBeGreaterThan(0);
      expect(s.scissor[3]).toBeGreaterThan(0);
    }
    const sc = computeScissorWebGpu(cam, { z: 5, x: 16, y: 16 });
    expect(sc[0]).toBeGreaterThanOrEqual(0);
    expect(sc[1]).toBeGreaterThanOrEqual(0);
    expect(sc[2]).toBeGreaterThan(0);
    expect(sc[3]).toBeGreaterThan(0);
  });
});

describe('Candidate A captureRgba 256-byte row alignment and padding strip', () => {
  it('aligns bytesPerRow to multiples of 256 bytes', () => {
    expect(alignBytesPerRow(1)).toBe(256);
    expect(alignBytesPerRow(64)).toBe(256);
    expect(alignBytesPerRow(65)).toBe(512);
    expect(alignBytesPerRow(1280)).toBe(5120);
    expect(alignBytesPerRow(1279)).toBe(5120);
    expect(alignBytesPerRow(1920)).toBe(7680);
    for (const w of [1, 17, 63, 64, 65, 300, 1280, 1366]) {
      const aligned = alignBytesPerRow(w);
      expect(aligned % BYTES_PER_ROW_ALIGN).toBe(0);
      expect(aligned).toBeGreaterThanOrEqual(w * 4);
      expect(aligned - w * 4).toBeLessThan(BYTES_PER_ROW_ALIGN);
    }
  });

  it('strips 256-byte row padding and optionally swizzles BGRA8 to RGBA8', () => {
    const width = 3;
    const height = 2;
    const bpr = alignBytesPerRow(width);
    expect(bpr).toBe(256);
    const padded = new Uint8Array(bpr * height).fill(0xee);
    // Row 0 pixels: (10,20,30,255), (40,50,60,255), (70,80,90,255)
    padded.set([10, 20, 30, 255, 40, 50, 60, 255, 70, 80, 90, 255], 0);
    // Row 1 pixels: (1,2,3,255), (4,5,6,255), (7,8,9,255)
    padded.set([1, 2, 3, 255, 4, 5, 6, 255, 7, 8, 9, 255], bpr);

    const rgba = stripRowPadding(padded, width, height, bpr, false);
    expect(rgba.byteLength).toBe(width * height * 4);
    expect(Array.from(rgba)).toEqual([
      10, 20, 30, 255, 40, 50, 60, 255, 70, 80, 90, 255,
      1, 2, 3, 255, 4, 5, 6, 255, 7, 8, 9, 255,
    ]);

    const swizzled = stripRowPadding(padded, width, height, bpr, true);
    expect(Array.from(swizzled)).toEqual([
      30, 20, 10, 255, 60, 50, 40, 255, 90, 80, 70, 255,
      3, 2, 1, 255, 6, 5, 4, 255, 9, 8, 7, 255,
    ]);
  });
});

describe('Candidate A uniform packing and 33-pass draw plan parity', () => {
  it('packs FrameUniforms (128 B) at exact byte offsets matching bakeoff_wgsl/README.md', () => {
    const cam = makeCam({ widthCssPx: 1280, heightCssPx: 720, zoom: 14.5, dpr: 2 });
    const buf = packFrameUniforms('fantasy-parchment', cam, 42.5);
    expect(buf.byteLength).toBe(FRAME_UNIFORM_BYTES);
    expect(FRAME_UNIFORM_BYTES).toBe(128);

    const dv = new DataView(buf);
    const g = getThemeGlobals('fantasy-parchment');
    expect(dv.getFloat32(0, true)).toBeCloseTo(1280, 5);
    expect(dv.getFloat32(4, true)).toBeCloseTo(720, 5);
    expect(dv.getFloat32(8, true)).toBeCloseTo(14.5, 5);
    expect(dv.getFloat32(12, true)).toBeCloseTo(2.0, 5);
    expect(dv.getFloat32(16, true)).toBeCloseTo(g.sunDir[0], 5);
    expect(dv.getFloat32(20, true)).toBeCloseTo(g.sunDir[1], 5);
    expect(dv.getFloat32(24, true)).toBeGreaterThan(0);
    expect(dv.getFloat32(28, true)).toBeCloseTo(42.5, 5);
    expect(dv.getUint32(32, true)).toBe(1); // Fantasy Parchment theme_mode == 1u
    expect(dv.getUint32(36, true)).toBe(0);
    expect(dv.getFloat32(40, true)).toBeCloseTo(0.022, 5);
    expect(dv.getFloat32(44, true)).toBeCloseTo(0.26, 5);
    expect(dv.getFloat32(48, true)).toBeCloseTo(g.oceanBgColor[0], 5);
    expect(dv.getFloat32(64, true)).toBeCloseTo(g.oceanColor[0], 5);
    expect(dv.getFloat32(80, true)).toBeCloseTo(g.lakeColor[0], 5);
    expect(dv.getFloat32(96, true)).toBeCloseTo(g.saltLakeColor[0], 5);
    expect(dv.getFloat32(112, true)).toBeCloseTo(g.shallowTint[0], 5);

    const cleanBuf = packFrameUniforms('clean-atlas', cam, 0);
    const cleanDv = new DataView(cleanBuf);
    expect(cleanDv.getUint32(32, true)).toBe(0);
    expect(cleanDv.getFloat32(40, true)).toBe(0);
    expect(cleanDv.getFloat32(44, true)).toBe(0);
  });

  it('packs TileDrawUniforms (192 B) at exact byte offsets and aligns dynamic stride', () => {
    expect(TILE_UNIFORM_BYTES).toBe(192);
    expect(alignUniformStride(256)).toBe(256);
    expect(alignUniformStride(64)).toBe(256);
    expect(alignUniformStride(512)).toBe(512);

    const cam = makeCam();
    const coord: TileKey = { z: 14, x: 8192, y: 5432 };
    const mat = computeTileMatrixWebGpu(cam, coord);
    const plan = buildSliceDrawPlan('clean-atlas');
    const railPass = plan.find((p) => p.id === 'rails' && p.roadPass === 5)!;
    const out = packTileDrawUniforms(mat, coord, railPass);
    expect(out.byteLength).toBe(192);

    const dv = new DataView(out.buffer);
    expect(dv.getFloat32(0, true)).toBeCloseTo(mat[0]!, 5);
    expect(dv.getFloat32(20, true)).toBeCloseTo(mat[5]!, 5);
    expect(dv.getFloat32(20, true)).toBeLessThan(0); // sy < 0 for top-down WebGPU NDC
    // tile_coord @ 64: (x, y, z, layer_opacity)
    expect(dv.getFloat32(64, true)).toBe(8192);
    expect(dv.getFloat32(68, true)).toBe(5432);
    expect(dv.getFloat32(72, true)).toBe(14);
    expect(dv.getFloat32(76, true)).toBeCloseTo(0.96, 5);
    // params0 @ 80: [3.8, 2.0, 5.0, 0.0]
    expect(dv.getFloat32(80, true)).toBeCloseTo(3.8, 5);
    expect(dv.getFloat32(84, true)).toBe(2);
    expect(dv.getFloat32(88, true)).toBe(5);
    // params1 @ 96: [0, 10.5, 0, 0]
    expect(dv.getFloat32(100, true)).toBeCloseTo(10.5, 5);
    // color_a @ 112, color_c @ 144
    expect(dv.getFloat32(112, true)).toBeCloseTo(0.07, 5);
    expect(dv.getFloat32(144, true)).toBeCloseTo(0.98, 5);
    // _pad1 @ 176..192
    expect(dv.getFloat32(176, true)).toBe(0);
    expect(dv.getFloat32(188, true)).toBe(0);
  });

  it('builds the exact 33-pass draw plan matching bakeoff_runtime/theme.rs and packs glyph metrics', () => {
    const clean = buildSliceDrawPlan('clean-atlas');
    const parch = buildSliceDrawPlan('fantasy-parchment');
    expect(clean).toHaveLength(33);
    expect(parch).toHaveLength(33);
    expect(clean[3]!.shader).toBe('terrain-hillshade');
    expect(parch[3]!.shader).toBe('terrain-parchment');
    expect(getPostProcessKind('clean-atlas')).toBe('coastal-shelf');
    expect(getPostProcessKind('fantasy-parchment')).toBe('parchment-grain');

    // Synchronized rail group: city-rail-tracks + rails interleaved for roadPass 4, 5, 6
    const railSlice = clean.filter((p) => p.id === 'city-rail-tracks' || p.id === 'rails');
    expect(railSlice.map((p) => `${p.id}:${p.roadPass}`)).toEqual([
      'city-rail-tracks:4', 'rails:4',
      'city-rail-tracks:5', 'rails:5',
      'city-rail-tracks:6', 'rails:6',
    ]);

    // 2-pass ocean/land symbols (6 passes total)
    const symPasses = clean.filter((p) => p.symbolOceanPass !== null);
    expect(symPasses).toHaveLength(6);
    expect(symPasses.map((p) => [p.id, p.symbolOceanPass, p.params1[3]])).toEqual([
      ['country-labels', true, 1],
      ['country-labels', false, 0],
      ['city-labels', true, 1],
      ['city-labels', false, 0],
      ['city-micro-labels', true, 1],
      ['city-micro-labels', false, 0],
    ]);

    // GlyphMetricsTable::from_packed_f32 layout
    const mockAtlas: SdfGlyphAtlas = {
      width: 128,
      height: 128,
      alphaTexels: new Uint8Array(128 * 128),
      baseFontSize: 48,
      buffer: 12,
      glyphs: {
        A: { u0: 0.1, v0: 0.2, u1: 0.3, v1: 0.4, width: 40, height: 42, glyphWidth: 28, glyphHeight: 30, glyphLeft: 3, glyphTop: 34, glyphAdvance: 30 },
      },
    };
    const packed = packGlyphMetricsF32(mockAtlas);
    expect(packed.length).toBe(12);
    expect(packed[0]).toBe(48);
    expect(packed[1]).toBe(12);
    expect(packed[2]).toBe(65); // 'A'
    expect(packed[3]).toBeCloseTo(0.1, 5);
    expect(packed[11]).toBe(30);
  });
});
