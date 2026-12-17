// Expected values come from the design spec
// (docs/superpowers/specs/2026-11-13-webgl-viewport-and-macro-generator-design.md: camera maths in
// double precision down to zoom 20, a least-recently-used tile cache with parent fallback, broken
// custom shaders reported with a line number and replaced by a safe one) and from geometry, not
// from the code. If one fails, fix the code.
import { describe, expect, it } from 'vitest';
import {
  lonLatToMercatorNormalized,
  lonLatToTileLocal,
  lonLatToTileXY,
  mercatorNormalizedToLonLat,
  offsetLonLatMeters,
} from '@fantasy-maps/core';
import {
  CITY_LINE_FRAGMENT_GLSL,
  CITY_LINE_VERTEX_GLSL,
  CITY_POLYGON_FRAGMENT_GLSL,
  compileGuardedProgram,
  injectSceneHeader,
  LINE_DEFAULT_FRAGMENT_GLSL,
  LINE_VERTEX_GLSL,
  SYMBOL_DEFAULT_FRAGMENT_GLSL,
  SYMBOL_VERTEX_GLSL,
  TileGpuCache,
  ViewportCamera,
  type ViewportInsets,
} from '../src/index.js';

const camera = (zoom: number, centerLon = 10, centerLat = 45) =>
  new ViewportCamera({ centerLon, centerLat, zoom, widthPx: 800, heightPx: 600 });

describe('camera', () => {
  it('the middle of the screen is the place the camera is centred on', () => {
    const [lon, lat] = camera(18.5, 5.123456, 47.654321).screenToLonLat(400, 300);
    expect(lon).toBeCloseTo(5.123456, 5);
    expect(lat).toBeCloseTo(47.654321, 5);
  });

  it('at zoom 20 two points half a metre apart are drawn apart even after 32-bit rounding', () => {
    const lon = 5.123456;
    const lat = 47.654321;
    const cam = camera(20, lon, lat);
    const tile = lonLatToTileXY(lon, lat, 20);
    const mat = cam.computeTileMatrix(tile, 4096);
    const [lx0, ly0] = lonLatToTileLocal(lon, lat, tile, 4096);
    const [nearLon, nearLat] = offsetLonLatMeters(lon, lat, 0.5, 0.5);
    const [lx1, ly1] = lonLatToTileLocal(nearLon, nearLat, tile, 4096);

    const ndcX0 = Math.fround(mat[0]! * Math.fround(lx0) + mat[12]!);
    const ndcY0 = Math.fround(mat[5]! * Math.fround(ly0) + mat[13]!);
    const ndcX1 = Math.fround(mat[0]! * Math.fround(lx1) + mat[12]!);
    const ndcY1 = Math.fround(mat[5]! * Math.fround(ly1) + mat[13]!);

    expect(ndcX0).toBeCloseTo(0, 4);
    expect(ndcY0).toBeCloseTo(0, 4);
    expect(ndcX1).toBeGreaterThan(ndcX0 + 0.01);
    expect(ndcY1).toBeGreaterThan(ndcY0 + 0.01);
  });

  it('tiles are asked for at the whole zoom level below the camera zoom, capped at the given maximum', () => {
    const cam = camera(18.5);
    expect(cam.visibleTiles()[0]!.z).toBe(18);
    expect(cam.visibleTiles(16)[0]!.z).toBe(16);
  });

  it('lonLatToScreen is the exact inverse of screenToLonLat', () => {
    const cam = new ViewportCamera({ centerLon: 12.5, centerLat: 43.2, zoom: 11.4, widthPx: 1440, heightPx: 900 });
    const [lon, lat] = cam.screenToLonLat(912, 348);
    const [sx, sy] = cam.lonLatToScreen(lon, lat);
    expect(sx).toBeCloseTo(912, 4);
    expect(sy).toBeCloseTo(348, 4);
  });

  it('centring a location beside open panels puts that location in the middle of the free area', () => {
    const cam = new ViewportCamera({ centerLon: 0, centerLat: 20, zoom: 6, widthPx: 1440, heightPx: 900 });
    const insets: ViewportInsets = { top: 24, right: 356, bottom: 56, left: 380 };
    const targetLon = 14.25;
    const targetLat = 48.75;
    cam.centerAtInInsets(targetLon, targetLat, insets, 10);

    expect(cam.zoom).toBe(10);
    const [sx, sy] = cam.lonLatToScreen(targetLon, targetLat);
    const freeCentreX = insets.left + (1440 - insets.left - insets.right) * 0.5;
    const freeCentreY = insets.top + (900 - insets.top - insets.bottom) * 0.5;
    expect(sx).toBeCloseTo(freeCentreX, 3);
    expect(sy).toBeCloseTo(freeCentreY, 3);
  });

  it('dragging the map 100 px right and 50 px down brings the place 100 px left and 50 px up to the middle', () => {
    const cam = camera(8);
    const [lon, lat] = cam.screenToLonLat(300, 250);
    cam.panPixels(100, 50);
    const [centreLon, centreLat] = cam.screenToLonLat(400, 300);
    expect(centreLon).toBeCloseTo(lon, 5);
    expect(centreLat).toBeCloseTo(lat, 5);
  });

  it('zooming at the cursor keeps the place under the cursor where it was', () => {
    const cam = camera(8);
    const [lon, lat] = cam.screenToLonLat(220, 180);
    cam.zoomAtScreenPoint(2.5, 220, 180);
    const [afterLon, afterLat] = cam.screenToLonLat(220, 180);
    expect(afterLon).toBeCloseTo(lon, 5);
    expect(afterLat).toBeCloseTo(lat, 5);
  });

  it('fitting bounds beside open panels puts the middle of the bounds in the middle of the free area', () => {
    const cam = new ViewportCamera({ centerLon: 10, centerLat: 45, zoom: 8, widthPx: 1280, heightPx: 720 });
    const bounds = { minLon: 2, minLat: 42, maxLon: 8, maxLat: 46 };
    const insets: ViewportInsets = { top: 76, right: 24, bottom: 28, left: 364 };
    cam.fitBoundsInInsets(bounds, insets);

    const freeCentreX = insets.left + (1280 - insets.left - insets.right) * 0.5;
    const freeCentreY = insets.top + (720 - insets.top - insets.bottom) * 0.5;
    const [nx0, ny1] = lonLatToMercatorNormalized(bounds.minLon, bounds.minLat);
    const [nx1, ny0] = lonLatToMercatorNormalized(bounds.maxLon, bounds.maxLat);
    const [midLon, midLat] = mercatorNormalizedToLonLat((nx0 + nx1) * 0.5, (ny0 + ny1) * 0.5);
    const [shownLon, shownLat] = cam.screenToLonLat(freeCentreX, freeCentreY);
    expect(shownLon).toBeCloseTo(midLon, 5);
    expect(shownLat).toBeCloseTo(midLat, 5);
  });

  it('the camera cannot be centred past the edge of the world map or zoomed past level 20', () => {
    const cam = camera(8);
    cam.centerAt(-210, 92, 99);
    expect(cam.centerLon).toBe(-180);
    // Web Mercator ends at about 85.05 degrees.
    expect(cam.centerLat).toBeGreaterThan(85);
    expect(cam.centerLat).toBeLessThan(86);
    expect(cam.zoom).toBe(20);
  });

  it('the clip rectangles of neighbouring tiles meet exactly, with no gap and no overlap', () => {
    // Zoom 4.3 puts the shared edges of these tiles inside the 800 x 600 view, off whole pixels.
    const cam = camera(4.3);
    const [xA, yA, wA, hA] = cam.computeTileScissorRect({ z: 4, x: 8, y: 5 }, 1440, 900);
    const [xRight, yRight, , hRight] = cam.computeTileScissorRect({ z: 4, x: 9, y: 5 }, 1440, 900);
    const [xBelow, yBelow, wBelow, hBelow] = cam.computeTileScissorRect({ z: 4, x: 8, y: 6 }, 1440, 900);
    expect(xA + wA).toBe(xRight);
    expect([yRight, hRight]).toEqual([yA, hA]);
    expect(yBelow + hBelow).toBe(yA);
    expect([xBelow, wBelow]).toEqual([xA, wA]);
  });
});

describe('tile cache', () => {
  const filled = () => {
    const disposed: string[] = [];
    const cache = new TileGpuCache<{ id: string }>(3, (_key, entry) => disposed.push(entry.id));
    cache.set({ z: 4, x: 8, y: 5 }, { id: 'parent' });
    cache.set({ z: 4, x: 9, y: 5 }, { id: 'b' });
    cache.set({ z: 4, x: 10, y: 5 }, { id: 'c' });
    return { cache, disposed };
  };

  it('a tile that is not cached is stood in for by its nearest cached ancestor', () => {
    const { cache } = filled();
    const hit = cache.getOrAncestorFallback({ z: 6, x: 33, y: 21 });
    expect(hit?.entry.id).toBe('parent');
    expect(hit?.coord).toEqual({ z: 4, x: 8, y: 5 });
  });

  it('a tile with no cached ancestor has no stand-in', () => {
    const { cache } = filled();
    expect(cache.getOrAncestorFallback({ z: 2, x: 0, y: 0 })).toBeNull();
  });

  it('when the cache is full the tile used longest ago is thrown out, and its GPU data released', () => {
    const { cache, disposed } = filled();
    cache.getOrAncestorFallback({ z: 6, x: 33, y: 21 }); // uses 'parent', so 'b' is now the oldest
    cache.set({ z: 4, x: 11, y: 5 }, { id: 'd' });
    expect(disposed).toEqual(['b']);
  });

  it('replacing a tile releases the GPU data of the one it replaces', () => {
    const { cache, disposed } = filled();
    cache.set({ z: 4, x: 10, y: 5 }, { id: 'c2' });
    expect(disposed).toEqual(['c']);
  });

  it('clearing the cache releases every tile it held', () => {
    const { cache, disposed } = filled();
    cache.clear();
    expect([...disposed].sort()).toEqual(['b', 'c', 'parent']);
    expect(cache.has({ z: 4, x: 8, y: 5 })).toBe(false);
  });

  it('when zooming out, cached child tiles cover a missing parent tile with no gaps', () => {
    const cache = new TileGpuCache<{ id: string }>(16);
    cache.set({ z: 5, x: 16, y: 10 }, { id: 'nw' });
    cache.set({ z: 5, x: 17, y: 10 }, { id: 'ne' });
    cache.set({ z: 5, x: 16, y: 11 }, { id: 'sw' });
    cache.set({ z: 5, x: 17, y: 11 }, { id: 'se' });

    const slots = cache.resolveCoverage({ z: 4, x: 8, y: 5 });
    expect(slots).toHaveLength(4);
    expect(slots.map((s) => s.entry.id).sort()).toEqual(['ne', 'nw', 'se', 'sw']);
    expect(slots.every((s) => !s.isExact)).toBe(true);
  });

  it('partial descendant coverage fills only uncovered quadrants with the ancestor so pixels never double-blend', () => {
    const cache = new TileGpuCache<{ id: string }>(16);
    cache.set({ z: 3, x: 4, y: 2 }, { id: 'grandparent' });
    cache.set({ z: 5, x: 16, y: 10 }, { id: 'nw' });
    cache.set({ z: 5, x: 17, y: 11 }, { id: 'se' });

    const slots = cache.resolveCoverage({ z: 4, x: 8, y: 5 });
    expect(slots).toHaveLength(4);
    const bySlot = new Map(slots.map((s) => [`${s.slotCoord.z}/${s.slotCoord.x}/${s.slotCoord.y}`, s.entry.id]));
    expect(bySlot.get('5/16/10')).toBe('nw');
    expect(bySlot.get('5/17/11')).toBe('se');
    expect(bySlot.get('5/17/10')).toBe('grandparent');
    expect(bySlot.get('5/16/11')).toBe('grandparent');
  });

  it('pinned overview tiles are never evicted by LRU turnover', () => {
    const disposed: string[] = [];
    const cache = new TileGpuCache<{ id: string }>(3, (_k, entry) => disposed.push(entry.id));
    cache.set({ z: 2, x: 2, y: 1 }, { id: 'overview' }, { pinned: true });
    cache.set({ z: 6, x: 0, y: 0 }, { id: 'a' });
    cache.set({ z: 6, x: 1, y: 0 }, { id: 'b' });
    cache.set({ z: 6, x: 2, y: 0 }, { id: 'c' });
    cache.set({ z: 6, x: 3, y: 0 }, { id: 'd' });

    expect(cache.has({ z: 2, x: 2, y: 1 })).toBe(true);
    expect(disposed).toEqual(['a', 'b']);
  });

  it('stale-while-revalidate keeps placeholders visible until fresh tiles replace them', () => {
    const disposed: string[] = [];
    const cache = new TileGpuCache<{ id: string }>(8, (_k, entry) => disposed.push(entry.id));
    cache.set({ z: 4, x: 8, y: 5 }, { id: 'old' });
    expect(cache.hasFresh({ z: 4, x: 8, y: 5 })).toBe(true);

    expect(cache.markRegionStale({ minLon: -180, minLat: -85, maxLon: 180, maxLat: 85 })).toEqual([{ z: 4, x: 8, y: 5 }]);
    expect(cache.has({ z: 4, x: 8, y: 5 })).toBe(true);
    expect(cache.hasFresh({ z: 4, x: 8, y: 5 })).toBe(false);
    expect(cache.resolveCoverage({ z: 4, x: 8, y: 5 })[0]?.entry.id).toBe('old');

    cache.set({ z: 4, x: 8, y: 5 }, { id: 'new' });
    expect(cache.hasFresh({ z: 4, x: 8, y: 5 })).toBe(true);
    expect(disposed).toEqual(['old']);
  });
});

describe('guarded shader compiler', () => {
  // WebGL cannot run in Node, so this stands in for the driver: a fragment shader containing
  // SYNTAX_ERROR_HERE fails to compile with a driver-style log line.
  const fakeGl = {
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    createShader: () => ({ src: '' }),
    shaderSource: (sh: { src: string }, src: string) => {
      sh.src = src;
    },
    compileShader: () => {},
    getShaderParameter: (sh: { src: string }) => !sh.src.includes('SYNTAX_ERROR_HERE'),
    getShaderInfoLog: () => 'ERROR: 0:14: undeclared identifier SYNTAX_ERROR_HERE',
    deleteShader: () => {},
    createProgram: () => ({ shaders: [] as Array<{ src: string }> }),
    attachShader: (prog: { shaders: Array<{ src: string }> }, sh: { src: string }) => {
      prog.shaders.push(sh);
    },
    linkProgram: () => {},
    getProgramParameter: (prog: { shaders: Array<{ src: string }> }) =>
      prog.shaders.every((sh) => !sh.src.includes('SYNTAX_ERROR_HERE')),
    getProgramInfoLog: () => '',
    deleteProgram: () => {},
  } as unknown as WebGL2RenderingContext;

  it('a custom shader that fails to compile is replaced by the fallback and reported with stage and line', () => {
    const result = compileGuardedProgram(
      fakeGl,
      'custom-rivers',
      '#version 300 es\nvoid main() { gl_Position = vec4(0.0); }',
      '#version 300 es\nprecision highp float;\nvoid main() { SYNTAX_ERROR_HERE; }',
      '#version 300 es\nvoid main() { gl_Position = vec4(0.0); }',
      '#version 300 es\nprecision highp float;\nout vec4 o; void main() { o = vec4(1.0); }',
    );
    expect(result.usedFallback).toBe(true);
    expect(result.diagnostic?.stage).toBe('fragment');
    expect(result.diagnostic?.line).toBe(14);
    expect(result.diagnostic?.message).toContain('SYNTAX_ERROR_HERE');
  });

  it('a custom shader may use the shared scene uniforms without declaring them, and they are declared only once', () => {
    const once = injectSceneHeader('#version 300 es\nvoid main() { gl_Position = u_tileMatrix * vec4(0.0); }');
    expect(once).toContain('uniform mat4 u_tileMatrix;');
    expect(injectSceneHeader(once)).toBe(once);
  });

  // Owner 2026-11-26: fine rail detail and city infrastructure must not fade in with zoom;
  // they should simply be present at full opacity as you approach like real maps.
  it('city and rail shaders do not alpha-fade station tracks, platforms, or city detail in on zoom', () => {
    expect(CITY_POLYGON_FRAGMENT_GLSL).not.toMatch(/smoothstep\([^)]*u_zoom\)/);
    expect(CITY_POLYGON_FRAGMENT_GLSL).not.toContain('stationTracksShown(');
    expect(CITY_LINE_VERTEX_GLSL).not.toContain('stationTracksShown(');
    expect(CITY_LINE_FRAGMENT_GLSL).not.toMatch(/alpha\s*=\s*[^;]*smoothstep\([^)]*u_zoom\)/);
    expect(LINE_VERTEX_GLSL).not.toContain('smoothstep(0.75 * apartPx');
    expect(LINE_DEFAULT_FRAGMENT_GLSL).not.toMatch(/smoothstep\([^)]*u_zoom\)[^;]*pxHalfW/);
    expect(SYMBOL_DEFAULT_FRAGMENT_GLSL).not.toMatch(/smoothstep\([^)]*u_zoom\)/);
  });

  it('map labels stay full size or grow as you zoom in and never scale below 1.0', () => {
    const scales = [...SYMBOL_VERTEX_GLSL.matchAll(/mix\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*smoothstep/g)];
    expect(scales.length).toBeGreaterThanOrEqual(3);
    for (const [, lo, hi] of scales) {
      expect(Number(lo)).toBeGreaterThanOrEqual(1.0);
      expect(Number(hi)).toBeGreaterThanOrEqual(Number(lo));
    }
  });

  it('harmonizes regional road widths with city streets, compacts busy service bands, pads bridge ends below z16, and draws passing loops', () => {
    // Regional road floors in default-shaders match city arterial/secondary/alley floors in city-shaders
    expect(LINE_VERTEX_GLSL).toContain('mix(2.75, 4.4, smoothstep(7.2, 13.5, u_zoom))');
    expect(CITY_LINE_VERTEX_GLSL).toContain('mix(2.75, 4.4, smoothstep(7.2, 13.5, u_zoom))');
    expect(LINE_VERTEX_GLSL).toContain('mix(1.20, 2.6, smoothstep(7.2, 14.0, u_zoom))');
    expect(CITY_LINE_VERTEX_GLSL).toContain('mix(1.20, 2.6, smoothstep(7.2, 14.0, u_zoom))');
    // Regional roads are not arbitrarily clamped at 96px below high-zoom physical city street scale
    expect(LINE_VERTEX_GLSL).not.toContain(', 96.0)');
    // Street railway bridge decks pad ends below physical track scale so service stripes do not peek past ends
    expect(CITY_LINE_VERTEX_GLSL).toContain('bridgeEndPadPx');
    // Open-line passing loops / refuges (a_meta.w < -1.5) are supported in both vertex and fragment rail shaders
    expect(LINE_VERTEX_GLSL).toContain('isPassingLoop');
    expect(LINE_DEFAULT_FRAGMENT_GLSL).toContain('v_tunnel.x < -1.5');
    // Service band light edge is capped proportionally to bandHalfPx so mid-zoom stripes never wash out to white
    expect(LINE_DEFAULT_FRAGMENT_GLSL).toContain('float edgeWidthY = min(0.24, 0.55 / bandHalfPx);');
    expect(LINE_DEFAULT_FRAGMENT_GLSL).not.toContain('1.0 - 0.9 / bandHalfPx');
  });
});
