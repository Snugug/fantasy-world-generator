import { describe, expect, it } from 'vitest';
import { railSegmentsProperlyCross2D } from '../src/rail.js';
import { roadSegmentsProperlyCross2D } from '../src/routes.js';
import type { SegmentCrossTest } from '../src/segment-grid.js';

// SegmentGrid only tests segments that share a grid cell, so it is correct only if each
// predicate it is given returns false whenever the two bounding boxes are disjoint.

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

type Seg = [number, number, number, number];

/** Gaps between the boxes, down to one ulp at 1.0. */
const GAPS = [0.25, 1e-3, 1e-6, 1e-9, 1e-12, 2 ** -40, 2 ** -52];

/** CD placed entirely past AB's box along x or y by `gap`, spanning well across AB's other axis. */
function disjointPartner(ab: Seg, gap: number, axis: 'x' | 'y', rand: () => number): Seg {
  const [ax, ay, bx, by] = ab;
  const across = axis === 'x' ? [ay, by] : [ax, bx];
  const lo = Math.min(...across) - rand();
  const hi = Math.max(...across) + rand();
  const start = Math.max(axis === 'x' ? ax : ay, axis === 'x' ? bx : by) + gap;
  const end = start + rand() * 0.5;
  // Steep through AB's extended line, so an orientation-only test could be fooled.
  return axis === 'x' ? [start, hi, end, lo] : [hi, start, lo, end];
}

function disjoint(ab: Seg, cd: Seg): boolean {
  const [ax, ay, bx, by] = ab;
  const [cx, cy, dx, dy] = cd;
  return (
    Math.max(ax, bx) < Math.min(cx, dx) ||
    Math.max(cx, dx) < Math.min(ax, bx) ||
    Math.max(ay, by) < Math.min(cy, dy) ||
    Math.max(cy, dy) < Math.min(ay, by)
  );
}

const PREDICATES: [string, SegmentCrossTest][] = [
  ['rail', railSegmentsProperlyCross2D],
  ['road', roadSegmentsProperlyCross2D],
];

describe.each(PREDICATES)('%s segmentsProperlyCross2D', (_name, cross) => {
  it('detects a proper crossing (sanity)', () => {
    expect(cross(0, 0, 1, 1, 0, 1, 1, 0)).toBe(true);
  });

  it('rejects near-touching segments whose boxes are disjoint', () => {
    for (const g of GAPS) {
      // CD passes just past B, crossing AB's extension.
      expect(cross(0, 0, 1, 1, 1 + g, 2, 1 + g, 0)).toBe(false);
      expect(cross(0, 0, 1, 1, 2, 1 + g, 0, 1 + g)).toBe(false);
      // Same, with CD just before A.
      expect(cross(0.5, 0.5, 1, 1, 0.5 - g, 0, 0.5 - g, 1)).toBe(false);
      // Collinear continuation separated by the gap.
      expect(cross(0, 0, 1, 1, 1 + g, 1 + g, 2, 2)).toBe(false);
    }
  });

  it('rejects random pairs with disjoint boxes, in both argument orders', () => {
    const rand = rng(1234);
    let checked = 0;
    for (let i = 0; i < 4000; i++) {
      const ab: Seg = [rand(), rand(), rand(), rand()];
      const cd = disjointPartner(ab, GAPS[i % GAPS.length]!, i % 2 ? 'x' : 'y', rand);
      if (!disjoint(ab, cd)) continue; // gap lost to rounding; not a disjoint pair
      checked++;
      expect(cross(...ab, ...cd)).toBe(false);
      expect(cross(...cd, ...ab)).toBe(false);
    }
    expect(checked).toBeGreaterThan(3500);
  });
});
