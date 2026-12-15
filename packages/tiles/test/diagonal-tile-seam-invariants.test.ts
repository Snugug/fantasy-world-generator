import { describe, expect, it } from 'vitest';
import { extrudeVtLines } from '../src/line-buffer.js';
import { lineClipMargin } from '../src/city-tile/clip-polygon-to-rect.js';
import { clipPolylineToRectWithDistances } from '../src/city-tile/clip-polyline-to-rect.js';
import type { VtLikeFeature } from '../src/polygon-buffer.js';

describe('diagonal tile-seam line invariants', () => {
  it('computes a clip margin large enough that extruded diagonal butt-caps never notch inside [0, 4096]', () => {
    // At z19 (~38.88 deg lat), 1 meter ~= 68.9 tile units; at z20, ~= 137.8 tile units.
    const tuPerM19 = 68.9;
    const tuPerM20 = 137.8;

    // Double-track railway (3.05 m half-width, 5.5 m tunnel), arterial road (6 m), bridge (7.5 m)
    const railPad19 = lineClipMargin(tuPerM19, 7);
    const streetPad19 = lineClipMargin(tuPerM19, 11);
    const railPad20 = lineClipMargin(tuPerM20, 7);
    const streetPad20 = lineClipMargin(tuPerM20, 11);

    expect(railPad19).toBeGreaterThan(5.5 * tuPerM19);
    expect(streetPad19).toBeGreaterThan(7.5 * tuPerM19);
    expect(railPad20).toBeGreaterThan(5.5 * tuPerM20);
    expect(streetPad20).toBeGreaterThan(7.5 * tuPerM20);

    // Verify a 45-degree diagonal crossing x=4096 has ALL cap corners strictly outside x=4096
    const halfWidthTu = 6.0 * tuPerM19; // 413.4 tu arterial half-width
    const clipped = clipPolylineToRectWithDistances(
      [
        [1000, 1000],
        [7000, 7000],
      ],
      -streetPad19,
      -streetPad19,
      4096 + streetPad19,
      4096 + streetPad19,
    );
    expect(clipped).toHaveLength(1);
    const endPt = clipped[0]!.pts[clipped[0]!.pts.length - 1]!;
    // Normal for 45-deg line is (-sqrt(0.5), sqrt(0.5)); inner cap corner x is endPt[0] - halfWidth * sqrt(0.5)
    const innerCornerX = endPt[0] - halfWidthTu * Math.SQRT1_2;
    expect(innerCornerX).toBeGreaterThan(4096);
  });

  it('preserves continuous arc-length phase across adjacent tile boundaries', () => {
    const pad = 600;
    // Diagonal line spanning across tile A (x in [0, 4096]) and tile B (x in [4096, 8192])
    const lineInTileA: Array<[number, number]> = [
      [-1500, -800],
      [9500, 6200],
    ];
    const lineInTileB: Array<[number, number]> = lineInTileA.map(([x, y]) => [x - 4096, y]);

    const runsA = clipPolylineToRectWithDistances(lineInTileA, -pad, -pad, 4096 + pad, 4096 + pad);
    const runsB = clipPolylineToRectWithDistances(lineInTileB, -pad, -pad, 4096 + pad, 4096 + pad);
    expect(runsA).toHaveLength(1);
    expect(runsB).toHaveLength(1);

    const featA: VtLikeFeature = {
      id: 1,
      type: 2,
      tags: { category: 5, runStartDists: runsA.map((r) => r.startDist) },
      geometry: runsA.map((r) => r.pts),
    };
    const featB: VtLikeFeature = {
      id: 1,
      type: 2,
      tags: { category: 5, runStartDists: runsB.map((r) => r.startDist) },
      geometry: runsB.map((r) => r.pts),
    };

    const bufA = extrudeVtLines([featA]);
    const bufB = extrudeVtLines([featB]);

    // Interpolate distAlong (vertex offset +4) at the exact shared boundary xA = 4096, xB = 0
    const interpDistAtX = (verts: Float32Array, targetX: number): number => {
      // Every pair of vertices (left, right) shares posX and distAlong; take left vertices (stride 20)
      const x0 = verts[0]!;
      const d0 = verts[4]!;
      const lastBase = verts.length - 20;
      const x1 = verts[lastBase]!;
      const d1 = verts[lastBase + 4]!;
      const t = (targetX - x0) / (x1 - x0);
      return d0 + t * (d1 - d0);
    };

    const distAtSeamA = interpDistAtX(bufA.vertices, 4096);
    const distAtSeamB = interpDistAtX(bufB.vertices, 0);
    expect(Math.abs(distAtSeamA - distAtSeamB)).toBeLessThan(1e-2);
  });

  it('derives continuous startDist from geojson-vt mapbox_clip_start/end while preserving tunnel end distance', () => {
    const feat: VtLikeFeature = {
      id: 7,
      type: 2,
      tags: {
        category: 5,
        tunnel: 1,
        portalStart: 1,
        portalEnd: 1,
        mapbox_clip_start: 0.25,
        mapbox_clip_end: 0.75,
      },
      geometry: [
        [
          [0, 0],
          [1000, 0],
        ],
      ],
    };
    const buf = extrudeVtLines([feat]);
    // Start vertex: clipped at 0.25 of 2000-tu total line => startDist = 500 tu
    expect(buf.vertices[4]).toBeCloseTo(500, 3);
    // End vertex: distAlong = 1500 tu
    expect(buf.vertices[buf.vertices.length - 20 + 4]).toBeCloseTo(1500, 3);
    // Tunnel distance left to piece end (scalarA at offset +8): 1000 at start, 0 at end
    expect(buf.vertices[8]).toBeCloseTo(1000, 3);
    expect(buf.vertices[buf.vertices.length - 20 + 8]).toBeCloseTo(0, 3);
  });
});
