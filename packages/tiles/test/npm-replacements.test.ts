import { describe, expect, it } from 'vitest';
import { packGlyphBoxes } from '../src/sdf-atlas/pack-glyph-boxes.js';
import { type BBox, BoxCollisionIndex, StaticBBoxIndex } from '../src/spatial-index/bbox-index.js';
import { MercatorPointGrid } from '../src/spatial-index/mercator-point-grid.js';
import { createTileFeatureIndex } from '../src/tile-pipeline/tile-feature-index.js';
import { triangulateVtPolygons } from '../src/polygon-buffer.js';
import { extrudeVtLines } from '../src/line-buffer.js';

function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

describe('packGlyphBoxes', () => {
  it('packs 250 mixed glyph boxes with zero overlaps and compact area', () => {
    const rand = lcg(42);
    const boxes = Array.from({ length: 250 }, () => ({
      w: 18 + Math.floor(rand() * 48),
      h: 22 + Math.floor(rand() * 48),
      x: 0,
      y: 0,
    }));
    const { width, height } = packGlyphBoxes(boxes);
    let totalArea = 0;
    for (let i = 0; i < boxes.length; i++) {
      const a = boxes[i]!;
      totalArea += a.w * a.h;
      expect(a.x).toBeGreaterThanOrEqual(0);
      expect(a.y).toBeGreaterThanOrEqual(0);
      expect(a.x + a.w).toBeLessThanOrEqual(width);
      expect(a.y + a.h).toBeLessThanOrEqual(height);
      for (let j = i + 1; j < boxes.length; j++) {
        const b = boxes[j]!;
        const sep = a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;
        expect(sep).toBe(true);
      }
    }
    expect(totalArea / (width * height)).toBeGreaterThan(0.75);
  });

  it('handles empty input', () => {
    expect(packGlyphBoxes([])).toEqual({ width: 0, height: 0 });
  });
});

describe('MercatorPointGrid', () => {
  it('matches brute-force Euclidean radius queries across 500 points', () => {
    const rand = lcg(7);
    const n = 500;
    const xs = new Float64Array(n);
    const ys = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      xs[i] = 0.2 + rand() * 0.6;
      ys[i] = 0.15 + rand() * 0.7;
    }
    const grid = new MercatorPointGrid(xs, ys);
    for (const r of [0.005, 0.04, 0.15]) {
      for (let q = 0; q < 12; q++) {
        const qx = 0.15 + rand() * 0.7;
        const qy = 0.1 + rand() * 0.8;
        const got = grid.within(qx, qy, r).sort((a, b) => a - b);
        const want: number[] = [];
        for (let i = 0; i < n; i++) {
          if ((xs[i]! - qx) ** 2 + (ys[i]! - qy) ** 2 <= r * r) want.push(i);
        }
        expect(got).toEqual(want);
      }
    }
  });

  it('handles empty point sets', () => {
    const grid = new MercatorPointGrid(new Float64Array(0), new Float64Array(0));
    expect(grid.within(0.5, 0.5, 0.1)).toEqual([]);
  });
});

describe('StaticBBoxIndex & BoxCollisionIndex', () => {
  it('StaticBBoxIndex matches brute-force intersection across 400 boxes', () => {
    const rand = lcg(99);
    const items = Array.from({ length: 400 }, (_, id) => {
      const x = -180 + rand() * 340;
      const y = -80 + rand() * 150;
      const w = rand() * 18;
      const h = rand() * 14;
      return { id, minX: x, minY: y, maxX: x + w, maxY: y + h };
    });
    const tree = new StaticBBoxIndex(items);
    for (let q = 0; q < 20; q++) {
      const qx = -180 + rand() * 340;
      const qy = -80 + rand() * 150;
      const box: BBox = { minX: qx, minY: qy, maxX: qx + rand() * 30, maxY: qy + rand() * 25 };
      const got = tree.search(box).map((it) => it.id).sort((a, b) => a - b);
      const want = items
        .filter((it) => box.maxX >= it.minX && box.minX <= it.maxX && box.maxY >= it.minY && box.minY <= it.maxY)
        .map((it) => it.id);
      expect(got).toEqual(want);
    }
  });

  it('BoxCollisionIndex matches brute-force inclusive overlap across local, world-scale, and large boxes', () => {
    const rand = lcg(123);
    const placed: BBox[] = [];
    const index = new BoxCollisionIndex();
    const probes: BBox[] = [
      { minX: -50, minY: -20, maxX: 600, maxY: 40 },
      { minX: 4_000_000, minY: 2_000_000, maxX: 4_000_016, maxY: 2_000_016 },
      ...Array.from({ length: 120 }, () => {
        const x = -100 + rand() * 700;
        const y = -100 + rand() * 700;
        return { minX: x, minY: y, maxX: x + 10 + rand() * 60, maxY: y + 10 + rand() * 30 };
      }),
    ];
    for (const box of probes) {
      const expected = placed.some(
        (p) => box.minX <= p.maxX && box.maxX >= p.minX && box.minY <= p.maxY && box.maxY >= p.minY,
      );
      expect(index.collides(box)).toBe(expected);
      if (!expected) {
        index.insert(box);
        placed.push(box);
      }
    }
    expect(index.all().length).toBe(placed.length);
  });
});

describe('TileFeatureIndex', () => {
  it('slices lines across adjacent tiles with continuous clipStart/clipEnd metrics', () => {
    const fc: GeoJSON.FeatureCollection = {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          id: 7,
          properties: { category: 3, scalarA: 4, scalarB: 0 },
          geometry: {
            type: 'LineString',
            coordinates: [[-45, 0], [45, 0]],
          },
        },
      ],
    };
    const idx = createTileFeatureIndex(fc, { buffer: 128, lineMetrics: true });
    const left = idx.getTile(1, 0, 0);
    const right = idx.getTile(1, 1, 0);
    expect(left?.features.length).toBe(1);
    expect(right?.features.length).toBe(1);
    const lt = left!.features[0]!.tags!;
    const rt = right!.features[0]!.tags!;
    expect(Number(lt.clipStart)).toBeCloseTo(0, 6);
    expect(Number(lt.clipEnd)).toBeGreaterThan(0.5);
    expect(Number(rt.clipStart)).toBeLessThan(0.5);
    expect(Number(rt.clipEnd)).toBeCloseTo(1, 6);
    expect(extrudeVtLines(left!.features).indices.length).toBeGreaterThan(0);
    expect(extrudeVtLines(right!.features).indices.length).toBeGreaterThan(0);
  });

  it('clips polygons with holes across tile boundaries with valid outer/hole winding for polygon_fill', () => {
    const fc: GeoJSON.FeatureCollection = {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          id: 1,
          properties: { category: 2, scalarA: 1, scalarB: 0 },
          geometry: {
            type: 'Polygon',
            coordinates: [
              [[-30, -20], [30, -20], [30, 20], [-30, 20], [-30, -20]],
              [[-10, -10], [10, -10], [10, 10], [-10, 10], [-10, -10]],
            ],
          },
        },
      ],
    };
    const idx = createTileFeatureIndex(fc, { buffer: 128 });
    const tile = idx.getTile(1, 1, 0);
    expect(tile?.features.length).toBe(1);
    const poly = tile!.features[0]!;
    expect(poly.type).toBe(3);
    expect(poly.geometry.length).toBe(2);
    const gpu = triangulateVtPolygons(tile!.features);
    expect(gpu.indices.length).toBeGreaterThan(0);
    expect(gpu.indices.length % 3).toBe(0);
  });
});
