import { describe, expect, it } from 'vitest';
import { triangulateVtPolygons, type VtLikeFeature } from '../src/polygon-buffer.js';

type Ring = Array<[number, number]>;

/** A closed axis-aligned square ring, counter-clockwise or clockwise. */
function square(x: number, y: number, size: number, clockwise: boolean): Ring {
  const ring: Ring = [[x, y], [x + size, y], [x + size, y + size], [x, y + size], [x, y]];
  return clockwise ? ring.reverse() : ring;
}

/** Filled area per feature id, from each triangle's first vertex's id. */
function areaById(features: VtLikeFeature[]): Map<number, number> {
  const { vertices: v, indices } = triangulateVtPolygons(features);
  const areas = new Map<number, number>();
  for (let t = 0; t < indices.length; t += 3) {
    const [a, b, c] = [indices[t]! * 6, indices[t + 1]! * 6, indices[t + 2]! * 6];
    expect(v[b + 2]).toBe(v[a + 2]);
    expect(v[c + 2]).toBe(v[a + 2]);
    const area = Math.abs((v[b]! - v[a]!) * (v[c + 1]! - v[a + 1]!) - (v[c]! - v[a]!) * (v[b + 1]! - v[a + 1]!)) / 2;
    areas.set(v[a + 2]!, (areas.get(v[a + 2]!) ?? 0) + area);
  }
  return areas;
}

describe('polygon layer fill', () => {
  it('fills every polygon of every feature with its own attributes and leaves holes open', () => {
    const features: VtLikeFeature[] = [
      // Two polygons in one feature, the first with two holes (wound the other way).
      {
        id: 1,
        type: 3,
        tags: { category: 4 },
        geometry: [square(0, 0, 100, false), square(10, 10, 20, true), square(50, 50, 30, true), square(200, 0, 40, false)],
      },
      { id: 2, type: 3, tags: { category: 5 }, geometry: [square(300, 300, 60, true), square(320, 320, 10, false)] },
      { id: 3, type: 2, tags: {}, geometry: [[0, 0], [10, 10]] },
    ];
    const areas = areaById(features);
    expect(areas.get(1)).toBeCloseTo(100 * 100 - 20 * 20 - 30 * 30 + 40 * 40, 6);
    expect(areas.get(2)).toBeCloseTo(60 * 60 - 10 * 10, 6);
    expect(areas.has(3)).toBe(false);
  });

  it('gives empty buffers for a layer with no polygons', () => {
    const filled = triangulateVtPolygons([{ id: 1, type: 2, geometry: [[0, 0], [1, 1]] }]);
    expect(filled.vertices.length).toBe(0);
    expect(filled.indices.length).toBe(0);
  });
});
