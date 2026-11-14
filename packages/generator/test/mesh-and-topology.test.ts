import { describe, expect, it } from 'vitest';
import {
  createEmptyWorldCells,
  createWorldMeta,
  PIN_ELEVATION,
  type LandmassTemplate,
  type WorldState,
} from '@fantasy-maps/core';
import { buildMesh, createNoise2D, evaluateTemplateMask, generateTopology } from '../src/index.js';

function makeBaseState(seed: number, template: LandmassTemplate = 'continent'): WorldState {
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

  it('evaluates finite masks across all landmass templates', () => {
    const templates: LandmassTemplate[] = [
      'continent',
      'archipelago',
      'inland-sea',
      'peninsula',
      'isthmus',
    ];
    for (const tpl of templates) {
      const val = evaluateTemplateMask(0.5, 0.5, tpl, 0.1);
      expect(Number.isFinite(val)).toBe(true);
    }
  });

  it('builds a template-unbiased relaxed Voronoi mesh close to targetCellCount', () => {
    const mContinent = buildMesh(createWorldMeta(2026, { targetCellCount: 3000, template: 'continent' }));
    const mArchipelago = buildMesh(createWorldMeta(2026, { targetCellCount: 3000, template: 'archipelago' }));

    expect(mContinent.cellCount).toBe(mArchipelago.cellCount);
    expect(mContinent.cellCount).toBeGreaterThanOrEqual(2600);
    expect(mContinent.cellCount).toBeLessThanOrEqual(3400);
  });

  it('produces realistic FMG hypsometry and non-circular continents on seeds 2026 and 42', () => {
    for (const seed of [2026, 42]) {
      const meta = createWorldMeta(seed, { targetCellCount: 5000, template: 'continent' });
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
      expect(maxElev).toBeGreaterThan(1500);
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

  it('generates distinct geographic structures across all 5 FMG landmass templates', () => {
    const templates: LandmassTemplate[] = [
      'continent',
      'archipelago',
      'inland-sea',
      'peninsula',
      'isthmus',
    ];
    for (const tpl of templates) {
      const meta = createWorldMeta(2026, { targetCellCount: 3500, template: tpl });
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
      for (let c = 0; c < mesh.cellCount; c++) {
        if (state.cells.elevationMeters[c]! >= 0) land++;
      }
      const frac = land / mesh.cellCount;
      if (tpl === 'archipelago') {
        expect(frac).toBeGreaterThanOrEqual(0.06);
        expect(frac).toBeLessThanOrEqual(0.42);
      } else {
        expect(frac).toBeGreaterThanOrEqual(0.15);
        expect(frac).toBeLessThanOrEqual(0.75);
      }

      if (tpl === 'inland-sea') {
        const { minLon, minLat, maxLon, maxLat } = meta.bounds;
        let centerOcean = 0;
        let centerTotal = 0;
        for (let c = 0; c < mesh.cellCount; c++) {
          const nx = (mesh.cellLon[c]! - minLon) / (maxLon - minLon);
          const ny = (mesh.cellLat[c]! - minLat) / (maxLat - minLat);
          if (nx > 0.38 && nx < 0.62 && ny > 0.38 && ny < 0.62) {
            centerTotal++;
            if (state.cells.elevationMeters[c]! < 0) centerOcean++;
          }
        }
        expect(centerOcean / Math.max(1, centerTotal)).toBeGreaterThan(0.45);
      }
    }
  });
});
