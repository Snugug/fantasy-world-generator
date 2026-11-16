import { describe, expect, it } from 'vitest';
import { SegmentGrid, segmentGridForNodes, type SegmentCrossTest } from '../src/segment-grid.js';

// Same shape as the rail predicate: inclusive bbox reject, endpoint-epsilon reject, orientation test.
const cross: SegmentCrossTest = (ax, ay, bx, by, cx, cy, dx, dy) => {
  if (Math.max(ax, bx) < Math.min(cx, dx) || Math.max(cx, dx) < Math.min(ax, bx)) return false;
  if (Math.max(ay, by) < Math.min(cy, dy) || Math.max(cy, dy) < Math.min(ay, by)) return false;
  const eps = 1e-8;
  const near = (px: number, py: number, qx: number, qy: number) =>
    Math.abs(px - qx) < eps && Math.abs(py - qy) < eps;
  if (near(ax, ay, cx, cy) || near(ax, ay, dx, dy) || near(bx, by, cx, cy) || near(bx, by, dx, dy)) return false;
  const o = (px: number, py: number, qx: number, qy: number, rx: number, ry: number) =>
    (qx - px) * (ry - py) - (qy - py) * (rx - px);
  return (
    o(ax, ay, bx, by, cx, cy) > 0 !== o(ax, ay, bx, by, dx, dy) > 0 &&
    o(cx, cy, dx, dy, ax, ay) > 0 !== o(cx, cy, dx, dy, bx, by) > 0
  );
};

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Seg {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  u: number;
  v: number;
}

function linear(segs: Seg[], ax: number, ay: number, bx: number, by: number, u: number, v: number): boolean {
  for (const s of segs) {
    if (s.u === u || s.u === v || s.v === u || s.v === v) continue;
    if (cross(ax, ay, bx, by, s.ax, s.ay, s.bx, s.by)) return true;
  }
  return false;
}

describe('SegmentGrid', () => {
  it('answers exactly like a linear scan, including bucket-boundary and out-of-bounds segments', () => {
    const rand = rng(12345);
    const cell = 0.1;
    const grid = new SegmentGrid(0, 0, 1, 1, cell, cross);
    const segs: Seg[] = [];
    // Snap some coordinates to bucket boundaries so touching/collinear cases occur.
    const coord = () => {
      const r = rand();
      if (r < 0.3) return Math.round(rand() * 10) * cell;
      if (r < 0.35) return -0.2 + rand() * 1.4; // outside the grid bounds: clamped buckets
      return rand();
    };
    let mismatches = 0;
    let hits = 0;
    for (let i = 0; i < 3000; i++) {
      const ax = coord();
      const ay = coord();
      const long = rand() < 0.02;
      const bx = long ? coord() : ax + (rand() - 0.5) * 0.15;
      const by = long ? coord() : ay + (rand() - 0.5) * 0.15;
      const u = Math.floor(rand() * 200);
      const v = Math.floor(rand() * 200);
      const got = grid.crossesAny(ax, ay, bx, by, u, v);
      const want = linear(segs, ax, ay, bx, by, u, v);
      if (got !== want) mismatches++;
      if (want) hits++;
      if (rand() < 0.5) {
        grid.add(ax, ay, bx, by, u, v);
        segs.push({ ax, ay, bx, by, u, v });
      }
    }
    expect(mismatches).toBe(0);
    expect(hits).toBeGreaterThan(100);
    expect(grid.size).toBe(segs.length);
  });

  it('finds a crossing that only touches a bucket boundary', () => {
    const grid = new SegmentGrid(0, 0, 1, 1, 0.25, cross);
    // Vertical segment exactly on the x = 0.5 bucket boundary.
    grid.add(0.5, 0.1, 0.5, 0.4);
    // Query lies entirely in the bucket left of the boundary except its endpoint at x = 0.5 + tiny.
    expect(grid.crossesAny(0.3, 0.2, 0.5 + 1e-12, 0.3)).toBe(true);
    expect(grid.crossesAny(0.3, 0.2, 0.5 - 1e-3, 0.3)).toBe(false);
  });

  it('keeps segments with non-finite coordinates in the linear fallback', () => {
    const nanCross: SegmentCrossTest = (_ax, _ay, _bx, _by, cx) => Number.isNaN(cx);
    const grid = new SegmentGrid(0, 0, 1, 1, 0.1, nanCross);
    grid.add(Number.NaN, 0, 0.5, 0.5);
    expect(grid.crossesAny(0.9, 0.9, 0.95, 0.95)).toBe(true);
  });

  it('skips segments that share an endpoint id with the query', () => {
    const grid = new SegmentGrid(0, 0, 1, 1, 0.1, cross);
    grid.add(0.1, 0.1, 0.9, 0.9, 1, 2);
    expect(grid.crossesAny(0.1, 0.9, 0.9, 0.1, 3, 4)).toBe(true);
    expect(grid.crossesAny(0.1, 0.9, 0.9, 0.1, 2, 4)).toBe(false);
  });

  it('sizes the grid from node coordinates', () => {
    const xs = Float64Array.from({ length: 100 }, (_, i) => (i % 10) / 10);
    const ys = Float64Array.from({ length: 100 }, (_, i) => Math.floor(i / 10) / 10);
    const grid = segmentGridForNodes(xs, ys, 2, cross);
    grid.add(0, 0, 0.9, 0.9);
    expect(grid.crossesAny(0, 0.9, 0.9, 0)).toBe(true);
    expect(grid.crossesAny(0.5, 0, 0.9, 0.1)).toBe(false);
  });
});
