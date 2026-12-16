import { describe, expect, it } from 'vitest';
import {
  applyCoastalShelfElevation,
  applyWaterfallEscarpmentElevation,
  COASTAL_SHELF_BLEND_SPAN,
  COASTAL_SHELF_FLOOR_SHARE,
  COASTAL_SHELF_FLOOR_SPAN,
  COASTAL_SHELF_START_SHARE,
  computeGroundField,
  evaluateWaterfallEscarpmentDelta,
  getWorldWaterfallEscarpments,
  smoothGroundElevation,
  type Waterfall,
  type WorldState,
} from '../src/index.js';
import { fixtureWorldMeta } from './fixtures/world-meta.js';

/** A 5×5 grid of cells 0.08° apart around (12°E, 45°N), each joined to its eight neighbours. */
function gridMesh(elevAt: (ix: number, iy: number) => number) {
  const nx = 5;
  const ny = 5;
  const cellCount = nx * ny;
  const stepDeg = 0.08; // ~6-9 km cell spacing
  const cellLon = new Float32Array(cellCount);
  const cellLat = new Float32Array(cellCount);
  const elevationMeters = new Float32Array(cellCount);
  const offsets = new Uint32Array(cellCount + 1);
  const neighborIds: number[] = [];

  for (let iy = 0; iy < ny; iy++) {
    for (let ix = 0; ix < nx; ix++) {
      const id = iy * nx + ix;
      cellLon[id] = 12.0 + (ix - 2) * stepDeg;
      cellLat[id] = 45.0 + (iy - 2) * stepDeg;
      elevationMeters[id] = elevAt(ix, iy);
      offsets[id] = neighborIds.length;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const jx = ix + dx;
          const jy = iy + dy;
          if (jx >= 0 && jx < nx && jy >= 0 && jy < ny) {
            neighborIds.push(jy * nx + jx);
          }
        }
      }
    }
  }
  offsets[cellCount] = neighborIds.length;
  return { cellCount, cellLon, cellLat, elevationMeters, offsets, neighborIds };
}

function makeGridWorldWithWaterfall(
  elevAt: (ix: number, iy: number) => number,
  wfOverrides: Partial<Waterfall> = {},
): { state: WorldState; wf: Waterfall; centerCell: number; mPerDegLat: number; mPerDegLon: number } {
  const centerLon = 12.0;
  const centerLat = 45.0;
  const { cellCount, cellLon, cellLat, elevationMeters, offsets, neighborIds } = gridMesh(elevAt);

  const wf: Waterfall = {
    id: 7,
    name: 'Thunder Falls',
    riverId: 1,
    vertexIndex: 10,
    lon: centerLon,
    lat: centerLat,
    bearingRad: 0, // flowing due east (+lon)
    dropMeters: 84,
    discharge: 120,
    widthMeters: 42,
    kind: 'plunge',
    blocksNavigation: true,
    ...wfOverrides,
  };
  const meta = fixtureWorldMeta(2026);
  const mPerDegLat = (meta.planetRadiusMeters * Math.PI) / 180;
  const mPerDegLon = mPerDegLat * Math.cos((wf.lat * Math.PI) / 180);
  const state = {
    meta,
    mesh: {
      cellCount,
      cellLon,
      cellLat,
      cellNeighborOffsets: offsets,
      cellNeighborIds: new Uint32Array(neighborIds),
    },
    cells: {
      elevationMeters,
      tempMeanC: new Float32Array(cellCount).fill(14),
      precipMm: new Float32Array(cellCount).fill(800),
    },
    waterfalls: [wf],
  } as unknown as WorldState;
  return { state, wf, centerCell: 12, mPerDegLat, mPerDegLon };
}

/** Across the gorge at `lon`: never a raised mound, and untouched beyond `latGuardM` metres. */
function expectNoLateralMound(
  escarpments: ReturnType<typeof getWorldWaterfallEscarpments>,
  lon: number,
  centerLat: number,
  latGuardM: number,
  mPerDegLat: number,
  s: number,
): void {
  for (const tM of [-320, -latGuardM - 1, -40, 40, latGuardM + 1, 320]) {
    const lat = centerLat + tM / mPerDegLat;
    const dt = evaluateWaterfallEscarpmentDelta(escarpments, lon, lat);
    expect(dt, `positive delta at (s=${s}, t=${tM}): ${dt}`).toBeLessThanOrEqual(0.01);
    if (Math.abs(tM) > latGuardM) {
      expect(dt, `lateral spill beyond ${latGuardM}m at (s=${s}, t=${tM})`).toBe(0);
    }
  }
}

describe('terrain-surface coastal-shelf & waterfall escarpment invariants', () => {
  it('shared coastal-shelf constants match canonical 0.12 / 0.36 / 0.64 / 0.08 formula', () => {
    expect(COASTAL_SHELF_START_SHARE).toBe(0.12);
    expect(COASTAL_SHELF_FLOOR_SHARE).toBe(0.36);
    expect(COASTAL_SHELF_FLOOR_SPAN).toBe(0.64);
    expect(COASTAL_SHELF_BLEND_SPAN).toBe(0.08);

    // Pure ocean (landShare <= 0.12) returns raw elevation unchanged.
    expect(applyCoastalShelfElevation(-400, 0.10, 20, 1.0)).toBe(-400);
    // Coastal transition (landShare = 0.50) lifts negative raw elevation up to coastalFloor.
    const lifted = applyCoastalShelfElevation(-50, 0.50, 100, 1.0);
    // landAvg = 100 / 0.50 = 200; coastalFloor = 200 * (0.14 / 0.64) = 43.75; shelfBlend = 1.0
    expect(lifted).toBeCloseTo(43.75, 6);
    // High interior land (raw > coastalFloor) stays exact raw elevation.
    expect(applyCoastalShelfElevation(820, 1.0, 820, 1.0)).toBeCloseTo(820, 6);
  });

  it('incises waterfall gorge monotonically every 25 m across [-1500 m, +1500 m] with zero upstream mound and narrow gorge bounds', () => {
    const wf: Waterfall = {
      id: 7,
      name: 'Thunder Falls',
      riverId: 1,
      vertexIndex: 10,
      lon: 12.0,
      lat: 45.0,
      bearingRad: 0, // flowing due east
      dropMeters: 84,
      discharge: 120,
      widthMeters: 42,
      kind: 'plunge',
      blocksNavigation: true,
    };
    const meta = fixtureWorldMeta(2026);
    const state = { meta, waterfalls: [wf] } as unknown as WorldState;
    const escarpments = getWorldWaterfallEscarpments(state).filter((rec) => rec.active);
    expect(escarpments).toHaveLength(1);
    const rec = escarpments[0]!;
    expect(rec.latHalfW).toBeLessThanOrEqual(220);

    const mPerDegLat = (meta.planetRadiusMeters * Math.PI) / 180;
    const mPerDegLon = mPerDegLat * Math.cos((wf.lat * Math.PI) / 180);

    // Background linear ramp matching the reach drop across +-longEnvM.
    const baseAtS = (s: number) => 220 - (wf.dropMeters * s) / (2 * rec.longEnvM);

    // Probe every 25 m along s in [-1500 m, +1500 m] and laterally across [-320 m, +320 m]:
    // 1. Strictly pure incision: delta(s, t) <= 0.01 m EVERYWHERE, and exact 0 upstream (s <= -cliffHalfLenM).
    // 2. Zero valley-wide blotch: |delta(s, t)| === 0 for |t| > max(width * 2.5, 260 m).
    // 3. Strictly monotonic non-increasing centerline h(s, 0) across [-longEnvM, +longEnvM].
    let prevH = Infinity;
    let firstH = 0;
    let lastH = 0;
    const latGuardM = Math.max(wf.widthMeters * 2.5, 260);
    for (let s = -1500; s <= 1500; s += 25) {
      const lon = wf.lon + s / mPerDegLon;
      const base = baseAtS(s);
      const d0 = evaluateWaterfallEscarpmentDelta(escarpments, lon, wf.lat);
      expect(d0, `positive dipole mound at s=${s}m: delta=${d0}`).toBeLessThanOrEqual(0.01);
      if (s <= -rec.cliffHalfLenM) {
        expect(d0, `upstream must stay untouched at s=${s}m`).toBe(0);
      }
      const h = applyWaterfallEscarpmentElevation(base, escarpments, lon, wf.lat);
      if (s === -1500) firstH = h;
      if (s === 1500) lastH = h;
      if (prevH !== Infinity) {
        expect(h, `monotonicity violated at s=${s}m (H=${h.toFixed(3)} > prev=${prevH.toFixed(3)})`).toBeLessThanOrEqual(
          prevH + 0.05,
        );
      }
      prevH = h;

      expectNoLateralMound(escarpments, lon, wf.lat, latGuardM, mPerDegLat, s);
    }
    expect(firstH - lastH).toBeGreaterThan(wf.dropMeters);

    // Strong downward knickpoint concentration across [-150 m, +150 m].
    const upLon = wf.lon - 150 / mPerDegLon;
    const dnLon = wf.lon + 150 / mPerDegLon;
    const hUp = applyWaterfallEscarpmentElevation(baseAtS(-150), escarpments, upLon, wf.lat);
    const hDn = applyWaterfallEscarpmentElevation(baseAtS(150), escarpments, dnLon, wf.lat);
    expect((hUp - hDn) / 300).toBeGreaterThan((0.25 * wf.dropMeters) / 150);

    // Far beyond 1.5 km radius, delta decays cleanly to exact 0.
    const farLon = wf.lon + 2000 / mPerDegLon;
    expect(evaluateWaterfallEscarpmentDelta(escarpments, farLon, wf.lat)).toBe(0);

    // Never pushes low-lying dry land below +0.5 m.
    expect(applyWaterfallEscarpmentElevation(10, escarpments, dnLon, wf.lat)).toBeGreaterThanOrEqual(0.5);
  });

  it.each([
    ['steep escarpment', (ix: number) => 420 - ix * 90, 75, 42],
    ['curved concave valley', (ix: number) => 520 - ix * ix * 24, 60, 120],
    ['gentle lowland slope where wf.dropMeters > reach drop (Pernihiv Cascades class)', (ix: number) => 95 - ix * 16, 48, 28],
  ])(
    'stays strictly monotonic and pure-incision every 25 m on real Renka-Shepard terrain (%s)',
    (_label, elevAt, dropMeters, widthMeters) => {
      const { state, wf, centerCell, mPerDegLon, mPerDegLat } = makeGridWorldWithWaterfall(elevAt, {
        dropMeters,
        widthMeters,
      });
      const ground = computeGroundField(state);
      const escarpments = getWorldWaterfallEscarpments(state, ground).filter((rec) => rec.active);
      expect(escarpments.length).toBeGreaterThanOrEqual(1);
      const rec = escarpments[0]!;
      const latGuardM = Math.max(widthMeters * 2.5, 260);

      // Check centerline (t = 0), gorge wall (t = +0.5 * latHalfW), and far lateral beyond guard.
      for (const tM of [0, rec.latHalfW * 0.5, latGuardM + 10]) {
        const lat = wf.lat + tM / mPerDegLat;
        let prevH = Infinity;
        let maxH = -Infinity;
        let startH = 0;
        for (let s = -1500; s <= 1500; s += 25) {
          const lon = wf.lon + s / mPerDegLon;
          const d = evaluateWaterfallEscarpmentDelta(escarpments, lon, lat);
          expect(d, `positive delta at t=${tM}m s=${s}m`).toBeLessThanOrEqual(0.01);
          if (s <= -rec.cliffHalfLenM) {
            expect(d, `upstream delta must be 0 at t=${tM}m s=${s}m`).toBe(0);
          }
          if (Math.abs(tM) > latGuardM) {
            expect(d, `lateral delta must be 0 at t=${tM}m s=${s}m`).toBe(0);
          }
          const base = smoothGroundElevation(state, ground, centerCell, lon, lat);
          const h = applyWaterfallEscarpmentElevation(base, escarpments, lon, lat);
          if (s === -1500) startH = h;
          if (h > maxH) maxH = h;
          if (prevH !== Infinity) {
            expect(h, `t=${tM}m s=${s}m: H=${h.toFixed(3)} > prev=${prevH.toFixed(3)}`).toBeLessThanOrEqual(
              prevH + 0.05,
            );
          }
          prevH = h;
        }
        // Zero upstream bulge above the reach entry height.
        expect(maxH).toBeLessThanOrEqual(startH + 0.05);
      }
    },
  );
});
