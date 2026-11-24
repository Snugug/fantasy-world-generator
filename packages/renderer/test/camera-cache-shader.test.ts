import { describe, expect, it } from 'vitest';
import {
  lonLatToMercatorNormalized,
  lonLatToTileLocal,
  lonLatToTileXY,
  mercatorNormalizedToLonLat,
  offsetLonLatMeters,
} from '@fantasy-maps/core';
import {
  compileGuardedProgram,
  getDefaultShadersForPrimitive,
  injectSceneHeader,
  SCENE_UNIFORMS_GLSL,
  TileGpuCache,
  tileKey,
  ViewportCamera,
  type ViewportInsets,
} from '../src/index.js';

describe('ViewportCamera, TileGpuCache & Guarded Shader Compiler', () => {
  it('maintains sub-meter float64 precision at z20 and enumerates visible tiles', () => {
    const cam = new ViewportCamera({
      centerLon: 5.123456,
      centerLat: 47.654321,
      zoom: 18.5,
      widthPx: 1024,
      heightPx: 768,
    });
    const tiles = cam.visibleTiles();
    expect(tiles.length).toBeGreaterThan(0);
    expect(tiles[0]!.z).toBe(18);
    expect(cam.visibleTiles(16)[0]!.z).toBe(16);

    // Tile matrix maps local center (2048, 2048) near NDC [-2..2] without NaN/jitter
    const mat = cam.computeTileMatrix(tiles[0]!, 4096);
    expect(mat.length).toBe(16);
    expect(mat.every((v) => Number.isFinite(v))).toBe(true);

    const [lon, lat] = cam.screenToLonLat(512, 384);
    expect(lon).toBeCloseTo(5.123456, 5);
    expect(lat).toBeCloseTo(47.654321, 5);

    // Verify true z20 sub-meter camera-relative precision without float32 collapse
    const camZ20 = new ViewportCamera({
      centerLon: 5.123456,
      centerLat: 47.654321,
      zoom: 20,
      widthPx: 1024,
      heightPx: 768,
    });
    const z20Tile = lonLatToTileXY(5.123456, 47.654321, 20);
    const matZ20 = camZ20.computeTileMatrix(z20Tile, 4096);
    const [lx0, ly0] = lonLatToTileLocal(5.123456, 47.654321, z20Tile, 4096);
    const [lon1m, lat1m] = offsetLonLatMeters(5.123456, 47.654321, 0.5, 0.5);
    const [lx1, ly1] = lonLatToTileLocal(lon1m, lat1m, z20Tile, 4096);

    const ndcX0 = Math.fround(matZ20[0]! * Math.fround(lx0) + matZ20[12]!);
    const ndcY0 = Math.fround(matZ20[5]! * Math.fround(ly0) + matZ20[13]!);
    const ndcX1 = Math.fround(matZ20[0]! * Math.fround(lx1) + matZ20[12]!);
    const ndcY1 = Math.fround(matZ20[5]! * Math.fround(ly1) + matZ20[13]!);

    expect(ndcX0).toBeCloseTo(0, 4);
    expect(ndcY0).toBeCloseTo(0, 4);
    expect(ndcX1).toBeGreaterThan(ndcX0 + 0.01);
    expect(ndcY1).toBeGreaterThan(ndcY0 + 0.01);
  });

  it('pans, zooms around cursor anchor, resizes, and fits geographic bounds', () => {
    const cam = new ViewportCamera({
      centerLon: 10,
      centerLat: 45,
      zoom: 8,
      widthPx: 800,
      heightPx: 600,
    });

    const [beforePanLon, beforePanLat] = cam.screenToLonLat(300, 250);
    cam.panPixels(100, 50);
    const [centerLonAfterPan, centerLatAfterPan] = cam.screenToLonLat(400, 300);
    expect(centerLonAfterPan).toBeCloseTo(beforePanLon, 5);
    expect(centerLatAfterPan).toBeCloseTo(beforePanLat, 5);

    const [anchorLon, anchorLat] = cam.screenToLonLat(220, 180);
    cam.zoomAtScreenPoint(2.5, 220, 180);
    const [afterZoomLon, afterZoomLat] = cam.screenToLonLat(220, 180);
    expect(afterZoomLon).toBeCloseTo(anchorLon, 5);
    expect(afterZoomLat).toBeCloseTo(anchorLat, 5);

    cam.resize(1280, 720);
    expect(cam.widthPx).toBe(1280);
    expect(cam.heightPx).toBe(720);

    cam.fitBounds({ minLon: 2, minLat: 42, maxLon: 8, maxLat: 46 }, 32);
    expect(cam.centerLon).toBeCloseTo(5, 5);
    expect(cam.centerLat).toBeCloseTo(44, 5);
    expect(cam.zoom).toBeGreaterThanOrEqual(1);
    expect(cam.zoom).toBeLessThanOrEqual(18);

    // fitBoundsInInsets frames bounds centered inside asymmetric UI insets (e.g. open left sidebar + top bar)
    const testBounds = { minLon: 2, minLat: 42, maxLon: 8, maxLat: 46 };
    const insets: ViewportInsets = { top: 76, right: 24, bottom: 28, left: 364 };
    cam.fitBoundsInInsets(testBounds, insets);
    const availW = cam.widthPx - insets.left - insets.right;
    const availH = cam.heightPx - insets.top - insets.bottom;
    const visualCenterX = insets.left + availW * 0.5;
    const visualCenterY = insets.top + availH * 0.5;
    const [nx0, ny1] = lonLatToMercatorNormalized(testBounds.minLon, testBounds.minLat);
    const [nx1, ny0] = lonLatToMercatorNormalized(testBounds.maxLon, testBounds.maxLat);
    const [expectedMidLon, expectedMidLat] = mercatorNormalizedToLonLat(
      (nx0 + nx1) * 0.5,
      (ny0 + ny1) * 0.5,
    );
    const [framedMidLon, framedMidLat] = cam.screenToLonLat(visualCenterX, visualCenterY);
    expect(framedMidLon).toBeCloseTo(expectedMidLon, 5);
    expect(framedMidLat).toBeCloseTo(expectedMidLat, 5);
    // Because left > right and top > bottom, viewport center is shifted west and north of bounds midpoint
    expect(cam.centerLon).toBeLessThan(expectedMidLon);
    expect(cam.centerLat).toBeGreaterThan(expectedMidLat);

    // Symmetric default insets (24px each side) center directly on the Mercator midpoint
    cam.fitBoundsInInsets(testBounds);
    expect(cam.centerLon).toBeCloseTo(expectedMidLon, 5);
    expect(cam.centerLat).toBeCloseTo(expectedMidLat, 5);

    // centerAt updates centerLon/centerLat while preserving current zoom when zoom is omitted
    const preservedZoom = cam.zoom;
    cam.centerAt(14.25, -22.5);
    expect(cam.centerLon).toBeCloseTo(14.25, 6);
    expect(cam.centerLat).toBeCloseTo(-22.5, 6);
    expect(cam.zoom).toBe(preservedZoom);

    // centerAt with explicit zoom updates zoom and clamps lon, lat, and zoom cleanly
    cam.centerAt(-210, 92, 11.5);
    expect(cam.centerLon).toBe(-180);
    expect(cam.centerLat).toBeLessThan(86);
    expect(cam.centerLat).toBeGreaterThan(85);
    expect(cam.zoom).toBe(11.5);

    cam.centerAt(240, -92, 0.2);
    expect(cam.centerLon).toBe(180);
    expect(cam.zoom).toBe(1);
    cam.centerAt(0, 0, 99);
    expect(cam.zoom).toBe(20);

    // Adjacent tile scissor rects form an exact gap-free, overlap-free integer pixel partition
    const [xA, yA, wA, hA] = cam.computeTileScissorRect({ z: 4, x: 8, y: 5 }, 1440, 900);
    const [xB, yB, _wB, hB] = cam.computeTileScissorRect({ z: 4, x: 9, y: 5 }, 1440, 900);
    const [xC, yC, wC, hC] = cam.computeTileScissorRect({ z: 4, x: 8, y: 6 }, 1440, 900);
    expect(xA + wA).toBe(xB);
    expect(yA).toBe(yB);
    expect(hA).toBe(hB);
    expect(yC + hC).toBe(yA);
    expect(xC).toBe(xA);
    expect(wC).toBe(wA);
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

  it('evicts least-recently-used tiles and resolves parent ancestor fallback while zooming', () => {
    const evicted: string[] = [];
    const cache = new TileGpuCache<{ id: string }>(3, (_k, val) => evicted.push(val.id));

    cache.set({ z: 4, x: 8, y: 5 }, { id: 'parent' });
    cache.set({ z: 4, x: 9, y: 5 }, { id: 'b' });
    cache.set({ z: 4, x: 10, y: 5 }, { id: 'c' });

    expect(tileKey({ z: 4, x: 8, y: 5 })).toBe('4/8/5');
    expect(cache.has({ z: 4, x: 8, y: 5 })).toBe(true);

    // Touch 'parent' so 'b' becomes LRU
    const fallback = cache.getOrAncestorFallback({ z: 6, x: 33, y: 21 });
    expect(fallback?.entry.id).toBe('parent');
    expect(fallback?.coord).toEqual({ z: 4, x: 8, y: 5 });
    expect(cache.getOrAncestorFallback({ z: 2, x: 0, y: 0 })).toBeNull();

    cache.set({ z: 4, x: 11, y: 5 }, { id: 'd' });
    expect(evicted).toEqual(['b']);

    // Overwriting an existing key disposes the replaced entry, and clear disposes remaining entries
    cache.set({ z: 4, x: 11, y: 5 }, { id: 'd2' });
    expect(evicted).toEqual(['b', 'd']);
    cache.clear();
    expect(evicted).toEqual(['b', 'd', 'c', 'parent', 'd2']);
    expect(cache.has({ z: 4, x: 11, y: 5 })).toBe(false);
  });

  it('catches broken custom GLSL with line-numbered diagnostics and falls back safely', () => {
    // Minimal WebGL2 mock simulating shader compile failure on custom fragment shader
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
      createProgram: () => ({ ok: true }),
      attachShader: () => {},
      linkProgram: () => {},
      getProgramParameter: () => true,
      getProgramInfoLog: () => '',
      deleteProgram: () => {},
    } as unknown as WebGL2RenderingContext;

    const result = compileGuardedProgram(
      fakeGl,
      'custom-rivers',
      '#version 300 es\nvoid main() { gl_Position = vec4(0.0); }',
      '#version 300 es\nprecision highp float;\nvoid main() { SYNTAX_ERROR_HERE; }',
      '#version 300 es\nvoid main() { gl_Position = vec4(0.0); }',
      '#version 300 es\nprecision highp float;\nout vec4 o; void main() { o = vec4(1.0); }',
    );

    expect(result.usedFallback).toBe(true);
    expect(result.diagnostic).not.toBeNull();
    expect(result.diagnostic?.stage).toBe('fragment');
    expect(result.diagnostic?.line).toBe(14);
    expect(result.diagnostic?.message).toContain('SYNTAX_ERROR_HERE');
    expect(result.program).toBeDefined();

    // Valid default shaders for all four primitive kinds inject scene uniforms and compile without fallback
    for (const kind of ['terrain-field', 'polygon', 'line', 'symbol'] as const) {
      const def = getDefaultShadersForPrimitive(kind);
      const injected = injectSceneHeader(def.vertex);
      expect(injected).toContain('uniform mat4 u_tileMatrix;');
      expect(injectSceneHeader(injected)).toBe(injected);
      expect(SCENE_UNIFORMS_GLSL).toContain('u_layerOpacity');
      const ok = compileGuardedProgram(fakeGl, `default-${kind}`, def.vertex, def.fragment, def.vertex, def.fragment);
      expect(ok.usedFallback).toBe(false);
      expect(ok.diagnostic).toBeNull();
    }

    // Ensure transit category checks in line shaders are gated by u_routeMode > 0.5 so polity borders (u_routeMode=0, cat=5..8) never collide
    const lineShaders = getDefaultShadersForPrimitive('line');
    expect(lineShaders.vertex).toContain('u_routeMode > 0.5 && cat > 4.5');
    expect(lineShaders.fragment).toContain('u_routeMode > 0.5 && cat > 4.5');
  });
});
