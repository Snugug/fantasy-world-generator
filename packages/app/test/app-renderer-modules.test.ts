import { describe, expect, it, vi } from 'vitest';
import {
  BIOMES_CLIMATE_STYLE,
  BUILT_IN_STYLES,
  CLEAN_ATLAS_STYLE,
  FANTASY_PARCHMENT_STYLE,
  HYPSOMETRIC_RELIEF_STYLE,
  type MapStyleSpec,
} from '../src/lib/map-style/index.js';
import {
  clampLat,
  lonLatToMercator,
  mercatorToLonLat,
  ViewportCamera,
} from '../src/lib/renderer/camera.js';
import {
  HtmlFocusOverlay,
  type HtmlOverlayPlacement,
} from '../src/lib/renderer/html-focus-overlay.js';
import {
  DRAWN_SYMBOL_STRIDE,
  encodeStyleVisibilityMask,
  findDrawnNameBoxFromSnapshot,
  queryVisibleSymbolFromSnapshot,
  STUDIO_LAYER_INDEX,
} from '../src/lib/renderer/layer-mask.js';
import { StudioRendererClient } from '../src/lib/renderer/studio-renderer-client.js';
import {
  buildSdfGlyphAtlas,
  collectWorldAtlasCharset,
  DEFAULT_ASCII_CHARSET,
  NATURAL_MARKER_CHARS,
  packGlyphMetricsForWasm,
  prewarmDefaultSdfGlyphs,
  RANK_MARKER_CHARS,
  RURAL_SITE_MARKER_CHARS,
  VOLCANO_ACTIVE_CHAR,
  VOLCANO_DORMANT_CHAR,
  type WorldAtlasCharsetSource,
} from '../src/lib/renderer/sdf-glyph-atlas.js';
import type {
  DrawnNameBox,
  HighlightRingStyle,
  HitRailServiceSummary,
  HitRiverMeta,
  HitTestResult,
  MapRendererLike,
  VisibleSymbolHit,
} from '../src/lib/renderer/hit-types.js';

const EXPECTED_48_LAYER_IDS = [
  'map-ocean',
  'landmass',
  'biomes',
  'polities',
  'provinces',
  'municipalities',
  'religions',
  'languages',
  'cultures',
  'land-use',
  'seismic-zones',
  'terrain',
  'city-ground',
  'city-rail-ground',
  'lakes',
  'rivers',
  'river-water',
  'river-bars',
  'city-water',
  'waterfalls',
  'municipality-borders',
  'province-borders',
  'borders',
  'fault-lines',
  'city-streets',
  'routes',
  'city-rail-tracks',
  'rails',
  'rail-services',
  'airships',
  'teleportation',
  'coastlines',
  'map-frame',
  'city-walls',
  'city-buildings',
  'city-details',
  'city-rail-details',
  'municipality-labels',
  'province-labels',
  'natural-landmarks',
  'volcanoes',
  'waterfall-labels',
  'country-labels',
  'cells',
  'city-labels',
  'city-micro-labels',
  'mines-quarries',
  'rural-sites',
];

const EXPECTED_49_TOPO_LAYER_IDS = [
  'map-ocean',
  'landmass',
  'hypsometric-tint',
  ...EXPECTED_48_LAYER_IDS.slice(2),
];

function createMockWebGL2() {
  const gl = {
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    LINK_STATUS: 0x8b82,
    ARRAY_BUFFER: 0x8892,
    STATIC_DRAW: 0x88e4,
    FLOAT: 0x1406,
    TEXTURE_2D: 0x0de1,
    RGBA8: 0x8058,
    RGBA: 0x1908,
    UNSIGNED_BYTE: 0x1401,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    LINEAR: 0x2601,
    CLAMP_TO_EDGE: 0x812f,
    FRAMEBUFFER: 0x8d40,
    COLOR_BUFFER_BIT: 0x4000,
    BLEND: 0x0be2,
    TEXTURE0: 0x84c0,
    TRIANGLES: 0x0004,
    createShader: vi.fn(() => ({})),
    shaderSource: vi.fn(),
    compileShader: vi.fn(),
    createProgram: vi.fn(() => ({})),
    attachShader: vi.fn(),
    linkProgram: vi.fn(),
    deleteShader: vi.fn(),
    getProgramParameter: vi.fn(() => true),
    deleteProgram: vi.fn(),
    getUniformLocation: vi.fn((_p: unknown, name: string) => ({ name })),
    createVertexArray: vi.fn(() => ({})),
    deleteVertexArray: vi.fn(),
    bindVertexArray: vi.fn(),
    createBuffer: vi.fn(() => ({})),
    deleteBuffer: vi.fn(),
    bindBuffer: vi.fn(),
    bufferData: vi.fn(),
    enableVertexAttribArray: vi.fn(),
    vertexAttribPointer: vi.fn(),
    createTexture: vi.fn(() => ({})),
    deleteTexture: vi.fn(),
    bindTexture: vi.fn(),
    texImage2D: vi.fn(),
    texParameteri: vi.fn(),
    texElementSubImage2D: vi.fn(),
    bindFramebuffer: vi.fn(),
    viewport: vi.fn(),
    clearColor: vi.fn(),
    clear: vi.fn(),
    disable: vi.fn(),
    useProgram: vi.fn(),
    uniform4f: vi.fn(),
    activeTexture: vi.fn(),
    uniform1i: vi.fn(),
    drawArrays: vi.fn(),
  };
  return gl;
}

function createMockDrawableCanvas(gl: ReturnType<typeof createMockWebGL2> | null) {
  const listeners = new Map<string, Set<EventListener>>();
  const canvas = {
    width: 800,
    height: 600,
    clientWidth: 800,
    clientHeight: 600,
    getContext: vi.fn(() => gl),
    requestPaint: vi.fn(),
    captureElementImage: vi.fn(),
    addEventListener: vi.fn((type: string, fn: EventListener) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(fn);
    }),
    removeEventListener: vi.fn((type: string, fn: EventListener) => {
      listeners.get(type)?.delete(fn);
    }),
  };
  return { canvas: canvas as unknown as HTMLCanvasElement, mock: canvas, listeners };
}

describe('map-style built-in styles', () => {
  it('exports all four built-in styles in canonical order with no GLSL strings', () => {
    expect(BUILT_IN_STYLES.map((s) => [s.id, s.name])).toEqual([
      ['clean-atlas', 'Political'],
      ['fantasy-parchment', 'Parchment'],
      ['hypsometric-relief', 'Topographic'],
      ['biomes-climate', 'Biomes'],
    ]);
    expect(BUILT_IN_STYLES).toEqual([
      CLEAN_ATLAS_STYLE,
      FANTASY_PARCHMENT_STYLE,
      HYPSOMETRIC_RELIEF_STYLE,
      BIOMES_CLIMATE_STYLE,
    ]);

    for (const style of BUILT_IN_STYLES) {
      expect(style.animated).toBe(false);
      for (const layer of style.layers) {
        expect('vertexShader' in layer).toBe(false);
        expect('fragmentShader' in layer).toBe(false);
      }
      for (const pass of style.postProcess ?? []) {
        expect('fragmentShader' in pass).toBe(false);
        expect(pass.id.length).toBeGreaterThan(0);
      }
    }
  });

  it('preserves exact layer count and ordering across all four themes', () => {
    expect(CLEAN_ATLAS_STYLE.layers.map((l) => l.id)).toEqual(EXPECTED_48_LAYER_IDS);
    expect(FANTASY_PARCHMENT_STYLE.layers.map((l) => l.id)).toEqual(EXPECTED_48_LAYER_IDS);
    expect(HYPSOMETRIC_RELIEF_STYLE.layers.map((l) => l.id)).toEqual(EXPECTED_49_TOPO_LAYER_IDS);
    expect(BIOMES_CLIMATE_STYLE.layers.map((l) => l.id)).toEqual(EXPECTED_48_LAYER_IDS);
  });

  it('preserves theme-specific defaults, colors, and postProcess descriptors', () => {
    const layer = (style: MapStyleSpec, id: string) => style.layers.find((l) => l.id === id)!;

    expect(layer(CLEAN_ATLAS_STYLE, 'polities').visible).toBe(true);
    expect(layer(CLEAN_ATLAS_STYLE, 'rails').visible).toBe(true);
    expect(layer(CLEAN_ATLAS_STYLE, 'city-rail-ground').visible).toBe(true);
    expect(layer(CLEAN_ATLAS_STYLE, 'biomes').visible).toBe(false);
    expect(layer(CLEAN_ATLAS_STYLE, 'map-ocean').uniforms?.u_fillColor).toEqual([0.33, 0.47, 0.66, 1.0]);
    expect(CLEAN_ATLAS_STYLE.postProcess).toEqual([
      { id: 'coastal-shelf', enabled: true, uniforms: { u_oceanBgColor: [0.33, 0.47, 0.66] } },
    ]);

    expect(layer(FANTASY_PARCHMENT_STYLE, 'rails').visible).toBe(false);
    expect(layer(FANTASY_PARCHMENT_STYLE, 'landmass').uniforms?.u_fillColor).toEqual([0.945, 0.898, 0.776, 1.0]);
    expect(FANTASY_PARCHMENT_STYLE.postProcess).toEqual([
      {
        id: 'parchment-grain-and-vignette',
        enabled: true,
        uniforms: {
          u_grainStrength: 0.022,
          u_vignetteStrength: 0.26,
          u_oceanBaseColor: [0.835, 0.78, 0.639],
        },
      },
    ]);

    expect(layer(HYPSOMETRIC_RELIEF_STYLE, 'hypsometric-tint').source).toBe('terrain');
    expect(layer(HYPSOMETRIC_RELIEF_STYLE, 'polities').visible).toBe(false);
    expect(layer(HYPSOMETRIC_RELIEF_STYLE, 'routes').visible).toBe(false);
    expect(layer(BIOMES_CLIMATE_STYLE, 'biomes').visible).toBe(true);
    expect(layer(BIOMES_CLIMATE_STYLE, 'borders').visible).toBe(false);
  });
});

describe('ViewportCamera and projection math', () => {
  it('round-trips Mercator and screen projections and clamps extreme latitudes', () => {
    expect(clampLat(90)).toBeCloseTo(85.0511287798066, 9);
    expect(clampLat(-90)).toBeCloseTo(-85.0511287798066, 9);

    const [nx, ny] = lonLatToMercator(12.5, 43.25);
    const [lon, lat] = mercatorToLonLat(nx, ny);
    expect(lon).toBeCloseTo(12.5, 8);
    expect(lat).toBeCloseTo(43.25, 8);

    const cam = new ViewportCamera({ centerLon: 10, centerLat: 40, zoom: 5, widthPx: 1200, heightPx: 800 });
    expect(cam.lonLatToScreen(10, 40)).toEqual([600, 400]);

    const [sx, sy] = cam.lonLatToScreen(14.2, 42.8);
    const [backLon, backLat] = cam.screenToLonLat(sx, sy);
    expect(backLon).toBeCloseTo(14.2, 6);
    expect(backLat).toBeCloseTo(42.8, 6);
  });

  it('pans, zooms around an anchor point, centers in insets, and fits bounds', () => {
    const cam = new ViewportCamera({ centerLon: 0, centerLat: 20, zoom: 4, widthPx: 1000, heightPx: 700 });
    const anchorBefore = cam.screenToLonLat(740, 260);
    cam.zoomAtScreenPoint(1.5, 740, 260);
    const anchorAfter = cam.screenToLonLat(740, 260);
    expect(anchorAfter[0]).toBeCloseTo(anchorBefore[0], 5);
    expect(anchorAfter[1]).toBeCloseTo(anchorBefore[1], 5);

    cam.centerAtInInsets(15, 30, { left: 300, right: 0, top: 0, bottom: 100 }, 6);
    const [placedX, placedY] = cam.lonLatToScreen(15, 30);
    expect(placedX).toBeCloseTo(650, 3);
    expect(placedY).toBeCloseTo(300, 3);

    cam.fitBoundsInInsets({ minLon: -10, maxLon: 10, minLat: 10, maxLat: 30 }, { top: 20, right: 20, bottom: 20, left: 220 });
    const [midX, midY] = cam.lonLatToScreen(0, 20.5);
    expect(midX).toBeCloseTo(600, 0);
    expect(midY).toBeGreaterThan(20);
    expect(midY).toBeLessThan(680);

    const beforeLon = cam.centerLon;
    cam.panPixels(100, 0);
    expect(cam.centerLon).toBeLessThan(beforeLon);

    cam.resize(1440, 900);
    expect(cam.widthPx).toBe(1440);
    expect(cam.heightPx).toBe(900);
  });

  it('computes visibleTiles, tile matrices, and scissor rects consistently', () => {
    const cam = new ViewportCamera({ centerLon: 0, centerLat: 0, zoom: 2.3, widthPx: 800, heightPx: 600 });
    const tiles = cam.visibleTiles(20);
    expect(tiles.length).toBeGreaterThan(0);
    expect(tiles.every((t) => t.z === 2 && t.x >= 0 && t.x < 4 && t.y >= 0 && t.y < 4)).toBe(true);

    const mat = cam.computeTileMatrix(tiles[0]!, 4096);
    expect(mat).toBeInstanceOf(Float32Array);
    expect(mat.length).toBe(16);
    expect(mat[0]).toBeGreaterThan(0);
    expect(mat[5]).toBeLessThan(0);

    const [sx, sy, sw, sh] = cam.computeTileScissorRect(tiles[0]!, 1600, 1200);
    expect(sx).toBeGreaterThanOrEqual(0);
    expect(sy).toBeGreaterThanOrEqual(0);
    expect(sw).toBeGreaterThan(0);
    expect(sh).toBeGreaterThan(0);
  });
});

describe('SDF glyph atlas and WASM metrics packing', () => {
  it('builds a packed atlas containing ASCII plus all analytic cartographic markers', () => {
    prewarmDefaultSdfGlyphs();
    const atlas = buildSdfGlyphAtlas(DEFAULT_ASCII_CHARSET);
    expect(atlas.width).toBeGreaterThanOrEqual(64);
    expect(atlas.height).toBeGreaterThanOrEqual(64);
    expect(atlas.alphaTexels.length).toBe(atlas.width * atlas.height);

    const requiredMarkers = [
      ...Object.values(RANK_MARKER_CHARS),
      VOLCANO_ACTIVE_CHAR,
      VOLCANO_DORMANT_CHAR,
      ...Object.values(RURAL_SITE_MARKER_CHARS),
      ...Object.values(NATURAL_MARKER_CHARS),
    ];

    const markerSignatures = new Set<string>();
    for (const ch of requiredMarkers) {
      const m = atlas.glyphs[ch];
      expect(m).toBeDefined();
      expect(m!.width).toBe(28);
      expect(m!.height).toBe(28);
      expect(m!.glyphWidth).toBe(22);
      expect(m!.glyphHeight).toBe(22);
      expect(m!.glyphAdvance).toBe(24);
      const bx = Math.round(m!.u0 * atlas.width);
      const by = Math.round(m!.v0 * atlas.height);
      let sum = 0;
      let maxVal = 0;
      for (let r = 0; r < m!.height; r++) {
        for (let c = 0; c < m!.width; c++) {
          const v = atlas.alphaTexels[(by + r) * atlas.width + bx + c]!;
          sum += v;
          if (v > maxVal) maxVal = v;
        }
      }
      expect(maxVal).toBeGreaterThan(190);
      markerSignatures.add(`${sum}:${maxVal}`);
    }
    expect(markerSignatures.size).toBeGreaterThanOrEqual(10);
  });

  it('collects deduplicated sorted world charsets and packs exact WASM float32 metrics', () => {
    const fakeState: WorldAtlasCharsetSource = {
      settlements: [{ name: 'Åsgard', wards: [{ name: 'Sønder' }] }] as WorldAtlasCharsetSource['settlements'],
      polities: [{ name: 'Kôr' }] as WorldAtlasCharsetSource['polities'],
      provinces: [{ name: 'Léon' }] as WorldAtlasCharsetSource['provinces'],
      municipalities: [{ name: 'Þing' }] as WorldAtlasCharsetSource['municipalities'],
      rivers: [{ name: 'Río' }] as WorldAtlasCharsetSource['rivers'],
      waterfalls: [{ name: 'Fóss' }] as WorldAtlasCharsetSource['waterfalls'],
      volcanoes: [{ name: 'Krakatāu' }] as WorldAtlasCharsetSource['volcanoes'],
      ruralSites: [{ name: 'Østmark' }] as WorldAtlasCharsetSource['ruralSites'],
    };
    const charset = collectWorldAtlasCharset(fakeState, 'Ž');
    for (const ch of ['Å', 'ø', 'ô', 'é', 'É', 'Þ', 'í', 'ó', 'ā', 'Ø', 'Ž', NATURAL_MARKER_CHARS[60]]) {
      expect(charset).toContain(ch);
    }

    const atlas = buildSdfGlyphAtlas('AB');
    const packed = packGlyphMetricsForWasm(atlas);
    const glyphCount = Object.keys(atlas.glyphs).length;
    expect(packed.length).toBe(2 + glyphCount * 10);
    expect(packed[0]).toBe(atlas.baseFontSize);
    expect(packed[1]).toBe(atlas.buffer);

    const idxA = Object.keys(atlas.glyphs).indexOf('A');
    expect(idxA).toBeGreaterThanOrEqual(0);
    const base = 2 + idxA * 10;
    const gA = atlas.glyphs['A']!;
    expect(packed[base]).toBe('A'.codePointAt(0));
    expect(packed[base + 1]).toBeCloseTo(gA.u0, 5);
    expect(packed[base + 2]).toBeCloseTo(gA.v0, 5);
    expect(packed[base + 3]).toBeCloseTo(gA.u1, 5);
    expect(packed[base + 4]).toBeCloseTo(gA.v1, 5);
    expect(packed[base + 5]).toBe(gA.width);
    expect(packed[base + 6]).toBe(gA.height);
    expect(packed[base + 7]).toBe(gA.glyphLeft);
    expect(packed[base + 8]).toBe(gA.glyphTop);
    expect(packed[base + 9]).toBe(gA.glyphAdvance);
  });
});

describe('HtmlFocusOverlay and hit-types', () => {
  it('pre-allocates mutable RGBA8 storage only on size change and uploads via texElementSubImage2D', () => {
    const gl = createMockWebGL2();
    const { canvas, mock } = createMockDrawableCanvas(gl);
    const closeA = vi.fn();
    const closeB = vi.fn();
    const closeC = vi.fn();
    mock.captureElementImage
      .mockReturnValueOnce({ width: 120.2, height: 48.6, close: closeA })
      .mockReturnValueOnce({ width: 120.1, height: 48.4, close: closeB })
      .mockReturnValueOnce({ width: 160, height: 52, close: closeC });

    const overlay = new HtmlFocusOverlay(canvas);
    const el = {} as HTMLElement;

    expect(overlay.syncElement(el)).toBe(true);
    expect(closeA).toHaveBeenCalledTimes(1);
    expect(gl.texImage2D).toHaveBeenCalledTimes(1);
    expect(gl.texImage2D).toHaveBeenCalledWith(
      gl.TEXTURE_2D, 0, gl.RGBA8, 121, 49, 0, gl.RGBA, gl.UNSIGNED_BYTE, null,
    );
    expect(gl.texParameteri).toHaveBeenCalledWith(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    expect(gl.texElementSubImage2D).toHaveBeenLastCalledWith(
      gl.TEXTURE_2D, 0, 0, 0, el, { width: 121, height: 49 },
    );

    // Same rounded dimensions: MUST NOT reallocate texImage2D!
    expect(overlay.syncElement(el)).toBe(true);
    expect(closeB).toHaveBeenCalledTimes(1);
    expect(gl.texImage2D).toHaveBeenCalledTimes(1);
    expect(gl.texElementSubImage2D).toHaveBeenCalledTimes(2);

    // Changed dimensions: reallocates mutable storage once.
    expect(overlay.syncElement(el)).toBe(true);
    expect(closeC).toHaveBeenCalledTimes(1);
    expect(gl.texImage2D).toHaveBeenCalledTimes(2);
    expect(gl.texImage2D).toHaveBeenLastCalledWith(
      gl.TEXTURE_2D, 0, gl.RGBA8, 160, 52, 0, gl.RGBA, gl.UNSIGNED_BYTE, null,
    );

    const placement: HtmlOverlayPlacement = {
      screenX: 400,
      screenY: 300,
      cssWidth: 160,
      cssHeight: 52,
      anchorY: 26,
    };
    overlay.setPlacement(placement);
    overlay.render(800, 600);
    expect(gl.clearColor).toHaveBeenCalledWith(0, 0, 0, 0);
    expect(gl.drawArrays).toHaveBeenCalledWith(gl.TRIANGLES, 0, 6);

    overlay.setPlacement(null);
    overlay.render(800, 600);
    expect(gl.drawArrays).toHaveBeenCalledTimes(1);

    overlay.destroy();
    expect(gl.deleteTexture).toHaveBeenCalledTimes(1);
    expect(gl.deleteProgram).toHaveBeenCalledTimes(1);
  });

  it('requests a paint retry when captureElementImage throws and degrades cleanly without WebGL2', () => {
    const gl = createMockWebGL2();
    const { canvas, mock } = createMockDrawableCanvas(gl);
    mock.captureElementImage.mockImplementation(() => {
      throw new Error('no paint record');
    });

    const overlay = new HtmlFocusOverlay(canvas);
    expect(overlay.syncElement({} as HTMLElement)).toBe(false);
    expect(mock.requestPaint).toHaveBeenCalledTimes(1);
    expect(overlay.hasTexture()).toBe(false);
    overlay.destroy();

    const noGl = createMockDrawableCanvas(null);
    const fallbackOverlay = new HtmlFocusOverlay(noGl.canvas);
    expect(fallbackOverlay.syncElement({} as HTMLElement)).toBe(false);
    expect(() => fallbackOverlay.render(800, 600)).not.toThrow();
    expect(() => fallbackOverlay.destroy()).not.toThrow();
  });

  it('exports coherent hit-types and MapRendererLike contracts', () => {
    const sampleRing: HighlightRingStyle = { lineWidthPx: 3 };
    const sampleBox: DrawnNameBox = { left: 10, top: 20, right: 80, bottom: 40 };
    const sampleHit: VisibleSymbolHit = {
      lon: 1,
      lat: 2,
      anchorScreenX: 100,
      anchorScreenY: 200,
      category: 1,
      kind: 'city',
      source: 'city-labels',
    };
    const sampleService: Pick<HitRailServiceSummary, 'id' | 'colorHex'> = { id: 1, colorHex: '#224466' };
    const sampleRiverMeta: Pick<HitRiverMeta, 'mouthKind'> = { mouthKind: 'ocean' };
    const sampleResultKey: keyof HitTestResult = 'settlement';

    const fakeRenderer: MapRendererLike = {
      camera: new ViewportCamera({ centerLon: 0, centerLat: 0, zoom: 4, widthPx: 800, heightPx: 600 }),
      getStyle: () => CLEAN_ATLAS_STYLE,
      setStyle: () => {},
      setPlanetRadiusMeters: () => {},
      setHighlightRing: () => {},
      setLayerVisibility: () => {},
      setLayerOpacity: () => {},
      syncHtmlFocusOverlay: () => false,
      setHtmlFocusOverlay: () => {},
      queryVisibleSymbolAt: () => sampleHit,
      drawnNameBoxAt: () => sampleBox,
      renderFrame: () => {},
      destroy: () => {},
    };

    expect(fakeRenderer.getStyle().id).toBe('clean-atlas');
    expect(fakeRenderer.queryVisibleSymbolAt(100, 200)).toEqual(sampleHit);
    expect(fakeRenderer.drawnNameBoxAt(1, 2)).toEqual(sampleBox);
    expect([sampleRing.lineWidthPx, sampleService.id, sampleRiverMeta.mouthKind, sampleResultKey]).toEqual([
      3,
      1,
      'ocean',
      'settlement',
    ]);
  });
});

describe('layer-mask and StudioRendererClient', () => {
  it('encodes visible layers into a 64-bit (lo, hi) bitmask across both 32-bit words', () => {
    const mask = encodeStyleVisibilityMask(CLEAN_ATLAS_STYLE);
    const oceanIdx = STUDIO_LAYER_INDEX.get('map-ocean')!;
    const cityLabelsIdx = STUDIO_LAYER_INDEX.get('city-labels')!;
    const biomesIdx = STUDIO_LAYER_INDEX.get('biomes')!;
    const cellsIdx = STUDIO_LAYER_INDEX.get('cells')!;

    expect(oceanIdx).toBeLessThan(32);
    expect(cityLabelsIdx).toBeGreaterThanOrEqual(32);
    expect((mask.lo & (1 << oceanIdx)) !== 0).toBe(true);
    expect((mask.hi & (1 << (cityLabelsIdx - 32))) !== 0).toBe(true);
    expect((mask.lo & (1 << biomesIdx)) !== 0).toBe(false);
    expect((mask.hi & (1 << (cellsIdx - 32))) !== 0).toBe(false);
  });

  it('queries visible symbols and drawn name boxes synchronously from Rust f32 snapshots', () => {
    const snap = new Float32Array(DRAWN_SYMBOL_STRIDE * 3);
    // Entry 0: city rank icon (symbol_kind === 1)
    snap.set([95, 195, 105, 205, 100, 200, 12.5, 41.2, 1, STUDIO_LAYER_INDEX.get('city-labels')!, 0, 1], 0);
    // Entry 1: city text run (symbol_kind === 0)
    snap.set([80, 170, 140, 190, 100, 200, 12.5, 41.2, 1, STUDIO_LAYER_INDEX.get('city-labels')!, 0, 0], DRAWN_SYMBOL_STRIDE);
    // Entry 2: ward micro-label (category === 20)
    snap.set([300, 310, 360, 330, 330, 320, 12.6, 41.25, 20, STUDIO_LAYER_INDEX.get('city-micro-labels')!, 0, 0], DRAWN_SYMBOL_STRIDE * 2);

    const cityHit = queryVisibleSymbolFromSnapshot(snap, 110, 180);
    expect(cityHit).toMatchObject({ kind: 'city', source: 'city-labels', anchorScreenX: 100, anchorScreenY: 200 });
    expect(queryVisibleSymbolFromSnapshot(snap, 145, 180, 8)).toMatchObject({ kind: 'city' });
    expect(queryVisibleSymbolFromSnapshot(snap, 330, 320)).toMatchObject({ kind: 'ward', source: 'city-micro-labels' });
    expect(queryVisibleSymbolFromSnapshot(snap, 10, 10)).toBeNull();

    // Drawn name box prefers text run (symbol_kind === 0) over icon box.
    expect(findDrawnNameBoxFromSnapshot(snap, 12.5, 41.2)).toEqual({
      left: 80,
      top: 170,
      right: 140,
      bottom: 190,
    });
    expect(findDrawnNameBoxFromSnapshot(snap, -50, -50)).toBeNull();
  });

  it('transfers OffscreenCanvas on construction and streams style/visibility/highlight/resize/render commands', async () => {
    const posted: Array<{ message: unknown; transfer?: Transferable[] }> = [];
    const fakeOffscreen = { width: 800, height: 600 } as unknown as OffscreenCanvas;
    const fakeCanvas = {
      width: 800,
      height: 600,
      clientWidth: 800,
      clientHeight: 600,
      transferControlToOffscreen: vi.fn(() => fakeOffscreen),
    } as unknown as HTMLCanvasElement;

    const rgba = new Uint8Array([1, 2, 3, 255]);
    const client = new StudioRendererClient({
      renderCanvas: fakeCanvas,
      initialStyle: CLEAN_ATLAS_STYLE,
      transport: {
        post: (message, transfer) => posted.push(transfer ? { message, transfer } : { message }),
        captureRgba: async () => ({ width: 1, height: 1, rgba }),
      },
    });

    expect(fakeCanvas.transferControlToOffscreen).toHaveBeenCalledTimes(1);
    expect(posted[0]?.message).toMatchObject({
      type: 'attachCanvas',
      canvas: fakeOffscreen,
      widthCssPx: 800,
      heightCssPx: 600,
      styleId: 'clean-atlas',
    });
    expect(posted[0]?.transfer).toEqual([fakeOffscreen]);

    client.setLayerVisibility('biomes', true);
    expect(client.getStyle().layers.find((l) => l.id === 'biomes')?.visible).toBe(true);
    expect(posted.some((p) => (p.message as { type: string }).type === 'setLayerVisibility')).toBe(true);

    client.setStyle(FANTASY_PARCHMENT_STYLE);
    expect(client.getStyle().id).toBe('fantasy-parchment');
    expect(posted.some((p) => (p.message as { type: string; styleId?: string }).styleId === 'fantasy-parchment')).toBe(true);

    client.setPlanetRadiusMeters(5_000_000);
    expect(posted.some((p) => (p.message as { type: string }).type === 'setPlanetRadiusMeters')).toBe(true);

    client.setHighlightRing([0, 0, 1, 0, 1, 1]);
    const ringPost = posted.find((p) => (p.message as { type: string }).type === 'setHighlightRing');
    expect((ringPost?.message as { coords: Float64Array }).coords).toBeInstanceOf(Float64Array);
    expect(ringPost?.transfer?.length).toBe(1);

    client.resizeViewport(1024, 768, 2);
    expect(posted.some((p) => (p.message as { type: string }).type === 'resize')).toBe(true);

    client.renderFrame();
    expect(posted.some((p) => (p.message as { type: string }).type === 'renderFrame')).toBe(true);

    const snap = new Float32Array(DRAWN_SYMBOL_STRIDE);
    snap.set([10, 20, 70, 40, 40, 30, 5, 6, 1, STUDIO_LAYER_INDEX.get('city-labels')!, 0, 0], 0);
    client.updateVisibleSymbols(snap);
    expect(client.queryVisibleSymbolAt(40, 30)).toMatchObject({ kind: 'city' });
    expect(client.drawnNameBoxAt(5, 6)).toEqual({ left: 10, top: 20, right: 70, bottom: 40 });

    await expect(client.captureRgba()).resolves.toEqual({ width: 1, height: 1, rgba });
    client.destroy();
  });

  it('forwards setLayerOpacity, clears Fantasy Parchment rail bits, and tracks frameSeq pending-tile acks', () => {
    const posted: Array<{ message: Record<string, unknown> }> = [];
    const pendingEvents: number[] = [];
    const fakeOffscreen = { width: 800, height: 600 } as unknown as OffscreenCanvas;
    const fakeCanvas = {
      width: 800,
      height: 600,
      clientWidth: 800,
      clientHeight: 600,
      transferControlToOffscreen: vi.fn(() => fakeOffscreen),
    } as unknown as HTMLCanvasElement;

    const client = new StudioRendererClient({
      renderCanvas: fakeCanvas,
      initialStyle: CLEAN_ATLAS_STYLE,
      transport: {
        post: (message) => posted.push({ message: message as Record<string, unknown> }),
        captureRgba: async () => ({ width: 0, height: 0, rgba: new Uint8Array(0) }),
      },
      onPendingTilesChange: (count) => pendingEvents.push(count),
    });

    // Switching from Clean Atlas to Fantasy Parchment must clear all rail layer bits.
    client.setStyle(FANTASY_PARCHMENT_STYLE);
    const styleMsg = posted.find((p) => p.message.type === 'setStyle')!.message;
    const lo = styleMsg.visibilityMaskLo as number;
    const hi = styleMsg.visibilityMaskHi as number;
    expect(lo & (1 << STUDIO_LAYER_INDEX.get('rails')!)).toBe(0);
    expect(lo & (1 << STUDIO_LAYER_INDEX.get('city-rail-ground')!)).toBe(0);
    expect(lo & (1 << STUDIO_LAYER_INDEX.get('city-rail-tracks')!)).toBe(0);
    expect(hi & (1 << (STUDIO_LAYER_INDEX.get('city-rail-details')! - 32))).toBe(0);

    // setLayerOpacity updates local style, clamps to [0, 1], and posts setLayerOpacity to worker.
    client.setLayerOpacity('polities', 0.35);
    expect(client.getStyle().layers.find((l) => l.id === 'polities')?.opacity).toBeCloseTo(0.35);
    const opMsg = posted.find((p) => p.message.type === 'setLayerOpacity')!.message;
    expect(opMsg).toMatchObject({ type: 'setLayerOpacity', layerId: 'polities', opacity: 0.35 });
    expect(typeof opMsg.frameSeq).toBe('number');

    client.setLayerOpacity('polities', 2.5);
    expect(client.getStyle().layers.find((l) => l.id === 'polities')?.opacity).toBe(1);

    // Monotonic frameSeq pending-tile sync: stays > 0 until latestSentSeq is acked AND RTT pending == 0.
    const latestSeq = client.getLatestSentSeq();
    expect(latestSeq).toBeGreaterThan(1);
    expect(pendingEvents.some((n) => n >= 1)).toBe(true);
    expect(client.pendingCount()).toBe(1);
    expect(client.acknowledgeFrame(latestSeq - 1, 0)).toBe(1);
    expect(client.acknowledgeFrame(latestSeq, 3)).toBe(3);
    expect(client.acknowledgeFrame(latestSeq, 0)).toBe(0);
    expect(client.pendingCount()).toBe(0);

    client.destroy();
  });
});
