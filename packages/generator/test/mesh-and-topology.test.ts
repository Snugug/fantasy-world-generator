import { describe, expect, it } from 'vitest';
import {
  CANONICAL_LANDMASS_TEMPLATES,
  createEmptyWorldCells,
  createWorldMeta,
  LANDMASS_TEMPLATES,
  MAP_ASPECT_IDS,
  PIN_ELEVATION,
  type LandmassTemplate,
  type WorldState,
} from '@fantasy-maps/core';
import {
  buildMesh,
  chaikinSmoothClosed,
  chaikinSmoothOpen,
  createNoise2D,
  evaluateTemplateMask,
  generateTopology,
  sampleCentripetalCatmullRom,
} from '../src/index.js';

function makeBaseState(seed: number, template: LandmassTemplate = 'continents'): WorldState {
  const meta = createWorldMeta(seed, { targetCellCount: 2500, template });
  const mesh = buildMesh(meta);
  return {
    meta,
    mesh,
    cells: createEmptyWorldCells(mesh.cellCount),
    waterbodies: [],
    landmassPolygons: [],
    rivers: [],
    polities: [],
    settlements: [],
    routes: [],
  };
}

describe('Centripetal Catmull-Rom & Chaikin Splines', () => {
  it('interpolates open curves with exact endpoints and zero NaNs even with coincident points', () => {
    const pts: Array<[number, number]> = [
      [0, 0],
      [1, 0.5],
      [1, 0.5], // coincident duplicate point
      [2.5, -0.2],
      [4, 1],
    ];
    const curved = sampleCentripetalCatmullRom(pts, 4, false);
    expect(curved.length).toBe((pts.length - 1) * 4 + 1);
    expect(curved[0]).toEqual([0, 0]);
    expect(curved[curved.length - 1]).toEqual([4, 1]);
    for (const [x, y] of curved) {
      expect(Number.isFinite(x)).toBe(true);
      expect(Number.isFinite(y)).toBe(true);
    }

    const chaikin = chaikinSmoothOpen(
      [
        [0, 0],
        [1, 1],
        [2, 0],
      ],
      2,
    );
    expect(chaikin[0]).toEqual([0, 0]);
    expect(chaikin[chaikin.length - 1]).toEqual([2, 0]);
    expect(chaikin.length).toBeGreaterThan(5);
  });

  it('interpolates closed rings cleanly and strips duplicate closing vertex before wrapping', () => {
    const dodecagon: Array<[number, number]> = [];
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      dodecagon.push([Math.cos(a), Math.sin(a)]);
    }
    const ringOpenInput = sampleCentripetalCatmullRom(dodecagon, 3, true);
    expect(ringOpenInput.length).toBe(37);
    expect(ringOpenInput[0]).toEqual(ringOpenInput[36]);

    const ringClosedInput = sampleCentripetalCatmullRom([...dodecagon, dodecagon[0]!], 3, true);
    expect(ringClosedInput.length).toBe(37);
    expect(ringClosedInput[0]).toEqual(ringClosedInput[36]);

    const chaikinRing = chaikinSmoothClosed([...dodecagon, dodecagon[0]!], 2);
    expect(chaikinRing.length).toBeGreaterThan(24);
    expect(chaikinRing[0]).toEqual(chaikinRing[chaikinRing.length - 1]);
  });
});

describe('Stage 0 Mesh & Stage 1 Topology', () => {
  it('creates deterministic 2D gradient, fbm, and ridge noise fields', () => {
    const n1 = createNoise2D(12345);
    const n2 = createNoise2D(12345);
    const nOther = createNoise2D(99999);

    expect(n1.noise2D(1.37, -2.84)).toBe(n2.noise2D(1.37, -2.84));
    expect(n1.fbm(0.75, 1.25)).toBe(n2.fbm(0.75, 1.25));
    expect(n1.ridge(2.1, -0.4)).toBe(n2.ridge(2.1, -0.4));
    expect(n1.fbm(0.75, 1.25)).not.toBe(nOther.fbm(0.75, 1.25));

    const r = n1.ridge(3.3, 4.4, 4);
    expect(r).toBeGreaterThanOrEqual(0);
    expect(r).toBeLessThanOrEqual(1);
  });

  it('builds a valid connected Voronoi CSR MeshGraph deterministically', () => {
    const s1 = makeBaseState(42);
    const s2 = makeBaseState(42);
    expect(s1.mesh.cellCount).toBe(s2.mesh.cellCount);
    expect(s1.mesh.cellCount).toBeGreaterThan(1800);
    expect(Array.from(s1.mesh.cellLon)).toEqual(Array.from(s2.mesh.cellLon));

    for (let c = 0; c < s1.mesh.cellCount; c++) {
      const nStart = s1.mesh.cellNeighborOffsets[c]!;
      const nEnd = s1.mesh.cellNeighborOffsets[c + 1]!;
      expect(nEnd - nStart).toBeGreaterThanOrEqual(2);
      const vStart = s1.mesh.cellVertexOffsets[c]!;
      const vEnd = s1.mesh.cellVertexOffsets[c + 1]!;
      expect(vEnd - vStart).toBeGreaterThanOrEqual(3);
    }
  });

  it('generates both land and ocean elevations and preserves PIN_ELEVATION cells', () => {
    const state = makeBaseState(77);
    generateTopology(state);

    let land = 0;
    let ocean = 0;
    for (let i = 0; i < state.mesh.cellCount; i++) {
      if (state.cells.elevationMeters[i]! >= 0) land++;
      else ocean++;
    }
    expect(land).toBeGreaterThan(200);
    expect(ocean).toBeGreaterThan(200);

    state.cells.elevationMeters[10] = 3333;
    state.cells.pinnedMask[10] |= PIN_ELEVATION;
    generateTopology(state);
    expect(state.cells.elevationMeters[10]).toBe(3333);
  });

  it('evaluates finite masks across all 16 landmass templates', () => {
    for (const tpl of LANDMASS_TEMPLATES) {
      const val = evaluateTemplateMask(0.5, 0.5, tpl, 0.1);
      expect(Number.isFinite(val)).toBe(true);
    }
  });

  it('builds a template-unbiased relaxed Voronoi mesh close to targetCellCount', () => {
    const mContinent = buildMesh(createWorldMeta(2026, { targetCellCount: 3000, template: 'continents' }));
    const mArchipelago = buildMesh(createWorldMeta(2026, { targetCellCount: 3000, template: 'archipelago' }));

    expect(mContinent.cellCount).toBe(mArchipelago.cellCount);
    expect(mContinent.cellCount).toBeGreaterThanOrEqual(2600);
    expect(mContinent.cellCount).toBeLessThanOrEqual(3400);
  });

  it('builds 25,000-cell default widescreen mesh and topology rapidly and deterministically', () => {
    const meta1 = createWorldMeta(2026);
    const t0 = performance.now();
    const mesh1 = buildMesh(meta1);
    const meshElapsedMs = performance.now() - t0;

    expect(mesh1.cellCount).toBeGreaterThanOrEqual(22_500);
    expect(mesh1.cellCount).toBeLessThanOrEqual(27_500);
    expect(meshElapsedMs).toBeLessThan(600);

    const mesh2 = buildMesh(createWorldMeta(2026));
    expect(mesh1.vertexCount).toBe(mesh2.vertexCount);
    expect(Array.from(mesh1.cellLon.slice(0, 64))).toEqual(Array.from(mesh2.cellLon.slice(0, 64)));

    const state1: WorldState = {
      meta: meta1,
      mesh: mesh1,
      cells: createEmptyWorldCells(mesh1.cellCount),
      waterbodies: [],
      landmassPolygons: [],
      rivers: [],
      polities: [],
      settlements: [],
      routes: [],
    };
    const state2: WorldState = {
      meta: createWorldMeta(2026),
      mesh: mesh2,
      cells: createEmptyWorldCells(mesh2.cellCount),
      waterbodies: [],
      landmassPolygons: [],
      rivers: [],
      polities: [],
      settlements: [],
      routes: [],
    };
    generateTopology(state1);
    generateTopology(state2);
    expect(Array.from(state1.cells.elevationMeters.slice(0, 128))).toEqual(
      Array.from(state2.cells.elevationMeters.slice(0, 128)),
    );
  });

  it('produces realistic FMG hypsometry and non-circular continents on seeds 2026 and 42', () => {
    for (const seed of [2026, 42]) {
      const meta = createWorldMeta(seed, { targetCellCount: 5000, template: 'continents' });
      const mesh = buildMesh(meta);
      const state: WorldState = {
        meta,
        mesh,
        cells: createEmptyWorldCells(mesh.cellCount),
        waterbodies: [],
        landmassPolygons: [],
        rivers: [],
        polities: [],
        settlements: [],
        routes: [],
      };
      generateTopology(state);

      let landCount = 0;
      let plainsAndHillsCount = 0;
      let highMountainCount = 0;
      let maxElev = -Infinity;
      let sumLandLon = 0;
      let sumLandLat = 0;

      for (let c = 0; c < mesh.cellCount; c++) {
        const elev = state.cells.elevationMeters[c]!;
        if (mesh.cellBoundaryFlags[c] === 1) {
          expect(elev).toBeLessThan(0);
        }
        if (elev >= 0) {
          landCount++;
          sumLandLon += mesh.cellLon[c]!;
          sumLandLat += mesh.cellLat[c]!;
          if (elev < 600) plainsAndHillsCount++;
          if (elev > 1300) highMountainCount++;
          if (elev > maxElev) maxElev = elev;
        }
      }

      const landFraction = landCount / mesh.cellCount;
      expect(landFraction).toBeGreaterThanOrEqual(0.20);
      expect(landFraction).toBeLessThanOrEqual(0.65);

      const lowlandShare = plainsAndHillsCount / landCount;
      expect(lowlandShare).toBeGreaterThanOrEqual(0.55);

      const mountainShare = highMountainCount / landCount;
      expect(mountainShare).toBeGreaterThanOrEqual(0.03);
      expect(mountainShare).toBeLessThanOrEqual(0.25);
      expect(maxElev).toBeGreaterThan(2000);
      expect(maxElev).toBeLessThan(5000);

      // Verify non-blob irregular coastline: coastal radii vary substantially across directions
      const centerLon = sumLandLon / landCount;
      const centerLat = sumLandLat / landCount;
      const coastalRadii: number[] = [];
      for (let c = 0; c < mesh.cellCount; c++) {
        if (state.cells.elevationMeters[c]! < 0) continue;
        const s = mesh.cellNeighborOffsets[c]!;
        const e = mesh.cellNeighborOffsets[c + 1]!;
        let touchesOcean = false;
        for (let i = s; i < e; i++) {
          if (state.cells.elevationMeters[mesh.cellNeighborIds[i]!]! < 0) {
            touchesOcean = true;
            break;
          }
        }
        if (touchesOcean) {
          coastalRadii.push(Math.hypot(mesh.cellLon[c]! - centerLon, mesh.cellLat[c]! - centerLat));
        }
      }
      const meanR = coastalRadii.reduce((a, b) => a + b, 0) / coastalRadii.length;
      const variance = coastalRadii.reduce((a, r) => a + (r - meanR) ** 2, 0) / coastalRadii.length;
      const cv = Math.sqrt(variance) / meanR;
      expect(cv).toBeGreaterThan(0.18);
    }
  });

  it('generates distinct geographic structures across all 14 canonical FMG templates plus backward-compatible aliases', () => {
    expect(CANONICAL_LANDMASS_TEMPLATES.length).toBe(14);
    const boundaryOpen = new Set<LandmassTemplate>([
      'old-world',
      'mediterranean',
      'inland-sea',
      'peninsula',
      'isthmus',
      'taklamakan',
      'fractious',
    ]);

    const expectedFracBounds: Record<LandmassTemplate, [number, number]> = {
      continents: [0.20, 0.62],
      continent: [0.20, 0.62],
      'old-world': [0.30, 0.78],
      pangea: [0.38, 0.72],
      archipelago: [0.06, 0.36],
      shattered: [0.15, 0.50],
      fractious: [0.24, 0.65],
      mediterranean: [0.26, 0.72],
      'inland-sea': [0.26, 0.72],
      peninsula: [0.15, 0.62],
      isthmus: [0.14, 0.58],
      'high-island': [0.14, 0.46],
      'low-island': [0.14, 0.46],
      volcano: [0.08, 0.36],
      atoll: [0.03, 0.26],
      taklamakan: [0.46, 0.92],
    };

    const sharedMeta = createWorldMeta(2026, { targetCellCount: 3000 });
    const sharedMesh = buildMesh(sharedMeta);

    for (const tpl of LANDMASS_TEMPLATES) {
      const meta = createWorldMeta(2026, { targetCellCount: 3000, template: tpl });
      const state: WorldState = {
        meta,
        mesh: sharedMesh,
        cells: createEmptyWorldCells(sharedMesh.cellCount),
        waterbodies: [],
        landmassPolygons: [],
        rivers: [],
        polities: [],
        settlements: [],
        routes: [],
      };
      generateTopology(state);

      let land = 0;
      let boundaryLand = 0;
      let maxElev = -Infinity;
      let sumLon = 0;
      let sumLat = 0;

      for (let c = 0; c < sharedMesh.cellCount; c++) {
        const elev = state.cells.elevationMeters[c]!;
        if (elev >= 0) {
          land++;
          sumLon += sharedMesh.cellLon[c]!;
          sumLat += sharedMesh.cellLat[c]!;
          if (elev > maxElev) maxElev = elev;
          if (sharedMesh.cellBoundaryFlags[c] === 1) boundaryLand++;
        }
      }

      const frac = land / sharedMesh.cellCount;
      const [minFrac, maxFrac] = expectedFracBounds[tpl];
      expect(frac, `template ${tpl} landFraction=${frac.toFixed(3)}`).toBeGreaterThanOrEqual(minFrac);
      expect(frac, `template ${tpl} landFraction=${frac.toFixed(3)}`).toBeLessThanOrEqual(maxFrac);

      if (boundaryOpen.has(tpl)) {
        expect(boundaryLand, `template ${tpl} should allow boundary land`).toBeGreaterThan(0);
      } else {
        expect(boundaryLand, `template ${tpl} should have ocean border`).toBe(0);
      }

      if (tpl === 'low-island') {
        expect(maxElev).toBeGreaterThanOrEqual(300);
        expect(maxElev).toBeLessThanOrEqual(1600);
      }
      if (tpl === 'high-island' || tpl === 'volcano') {
        expect(maxElev).toBeGreaterThan(1600);
      }

      if (tpl === 'mediterranean' || tpl === 'inland-sea' || tpl === 'atoll') {
        const { minLon, minLat, maxLon, maxLat } = meta.bounds;
        let centerOcean = 0;
        let centerTotal = 0;
        for (let c = 0; c < sharedMesh.cellCount; c++) {
          const nx = (sharedMesh.cellLon[c]! - minLon) / (maxLon - minLon);
          const ny = (sharedMesh.cellLat[c]! - minLat) / (maxLat - minLat);
          if (nx > 0.38 && nx < 0.62 && ny > 0.38 && ny < 0.62) {
            centerTotal++;
            if (state.cells.elevationMeters[c]! < 0) centerOcean++;
          }
        }
        expect(
          centerOcean / Math.max(1, centerTotal),
          `template ${tpl} central sea/lagoon`,
        ).toBeGreaterThan(0.45);
      }

      // Non-blob irregularity check across every template
      const cLon = sumLon / Math.max(1, land);
      const cLat = sumLat / Math.max(1, land);
      const radii: number[] = [];
      for (let c = 0; c < sharedMesh.cellCount; c++) {
        if (state.cells.elevationMeters[c]! < 0) continue;
        const s = sharedMesh.cellNeighborOffsets[c]!;
        const e = sharedMesh.cellNeighborOffsets[c + 1]!;
        for (let i = s; i < e; i++) {
          if (state.cells.elevationMeters[sharedMesh.cellNeighborIds[i]!]! < 0) {
            radii.push(Math.hypot(sharedMesh.cellLon[c]! - cLon, sharedMesh.cellLat[c]! - cLat));
            break;
          }
        }
      }
      if (radii.length >= 8) {
        const meanR = radii.reduce((a, b) => a + b, 0) / radii.length;
        const variance = radii.reduce((a, r) => a + (r - meanR) ** 2, 0) / radii.length;
        const cv = Math.sqrt(variance) / meanR;
        expect(cv, `template ${tpl} coastal irregularity cv=${cv.toFixed(3)}`).toBeGreaterThan(0.14);
      }
    }
  });

  it('supports both landscape (16:9, 4:3, A4, Letter) and portrait (letter-portrait, a4-portrait) sheet bounds cleanly', () => {
    for (const aspectPreset of MAP_ASPECT_IDS) {
      const meta = createWorldMeta(2026, {
        targetCellCount: 2400,
        template: 'continents',
        aspectPreset,
      });
      const mesh = buildMesh(meta);
      const state: WorldState = {
        meta,
        mesh,
        cells: createEmptyWorldCells(mesh.cellCount),
        waterbodies: [],
        landmassPolygons: [],
        rivers: [],
        polities: [],
        settlements: [],
        routes: [],
      };
      generateTopology(state);

      let land = 0;
      let maxElev = -Infinity;
      for (let c = 0; c < mesh.cellCount; c++) {
        const elev = state.cells.elevationMeters[c]!;
        expect(Number.isFinite(elev)).toBe(true);
        if (mesh.cellBoundaryFlags[c] === 1) {
          expect(elev).toBeLessThan(0);
        }
        if (elev >= 0) {
          land++;
          if (elev > maxElev) maxElev = elev;
        }
      }
      const frac = land / mesh.cellCount;
      expect(frac, `aspect ${aspectPreset}`).toBeGreaterThanOrEqual(0.20);
      expect(frac, `aspect ${aspectPreset}`).toBeLessThanOrEqual(0.65);
      expect(maxElev, `aspect ${aspectPreset}`).toBeGreaterThan(1500);
    }
  });
});
