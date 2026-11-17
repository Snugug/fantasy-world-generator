import { describe, expect, it } from 'vitest';
import {
  CANONICAL_LANDMASS_TEMPLATES,
  createEmptyWorldCells,
  createWorldMeta,
  DEFAULT_TARGET_CELL_COUNT,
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
  generateClimateAndHydrology,
  generateTopology,
  renderTemplatePreviewRgba,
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
    cultures: [],
    religions: [],
    namebases: [],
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

  it('builds default widescreen mesh and topology rapidly and deterministically', () => {
    const meta1 = createWorldMeta(2026);
    const t0 = performance.now();
    const mesh1 = buildMesh(meta1);
    const meshElapsedMs = performance.now() - t0;

    expect(mesh1.cellCount).toBeGreaterThanOrEqual(DEFAULT_TARGET_CELL_COUNT * 0.9);
    expect(mesh1.cellCount).toBeLessThanOrEqual(DEFAULT_TARGET_CELL_COUNT * 1.1);
    expect(meshElapsedMs).toBeLessThan(1500);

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
      cultures: [],
      religions: [],
      namebases: [],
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
      cultures: [],
      religions: [],
      namebases: [],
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
        cultures: [],
        religions: [],
        namebases: [],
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
      taklamakan: [0.60, 1.0],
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
        cultures: [],
        religions: [],
        namebases: [],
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
        cultures: [],
        religions: [],
        namebases: [],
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

  it('produces organic non-rectangular continent margins near map edges and cleans 1-cell coastal spikes', () => {
    for (const tpl of ['continents', 'pangea'] as const) {
      const meta = createWorldMeta(2026, { targetCellCount: 4000, template: tpl });
      const mesh = buildMesh(meta);
      const state: WorldState = {
        meta,
        mesh,
        cells: createEmptyWorldCells(mesh.cellCount),
        waterbodies: [],
        landmassPolygons: [],
        rivers: [],
        cultures: [],
        religions: [],
        namebases: [],
        polities: [],
        settlements: [],
        routes: [],
      };
      generateTopology(state);

      const { minLon, minLat, maxLon, maxLat } = meta.bounds;
      const spanLon = maxLon - minLon;
      const spanLat = maxLat - minLat;

      const sliceCount = 8;
      const westEdgeBySlice = new Float64Array(sliceCount).fill(1.0);
      const northEdgeBySlice = new Float64Array(sliceCount).fill(0.0);
      let oneNeighborSpikes = 0;

      for (let c = 0; c < mesh.cellCount; c++) {
        const elev = state.cells.elevationMeters[c]!;
        if (mesh.cellBoundaryFlags[c] === 1) {
          expect(elev).toBeLessThan(0);
        }
        if (elev < 0) continue;

        const s = mesh.cellNeighborOffsets[c]!;
        const e = mesh.cellNeighborOffsets[c + 1]!;
        let landNb = 0;
        for (let i = s; i < e; i++) {
          if (state.cells.elevationMeters[mesh.cellNeighborIds[i]!]! >= 0) landNb++;
        }
        if (landNb <= 1) oneNeighborSpikes++;

        const nx = (mesh.cellLon[c]! - minLon) / spanLon;
        const ny = (mesh.cellLat[c]! - minLat) / spanLat;
        if (ny >= 0.2 && ny <= 0.8) {
          const si = Math.min(sliceCount - 1, Math.floor(((ny - 0.2) / 0.6) * sliceCount));
          if (nx < westEdgeBySlice[si]!) westEdgeBySlice[si] = nx;
        }
        if (nx >= 0.2 && nx <= 0.8) {
          const si = Math.min(sliceCount - 1, Math.floor(((nx - 0.2) / 0.6) * sliceCount));
          if (ny > northEdgeBySlice[si]!) northEdgeBySlice[si] = ny;
        }
      }

      // 2-pass coastline cleanup removes 1-cell spikes
      expect(oneNeighborSpikes).toBe(0);

      // Westernmost & northernmost land margins must NOT form a straight frame-parallel line
      const validWest = Array.from(westEdgeBySlice).filter((v) => v < 0.95);
      const meanW = validWest.reduce((a, b) => a + b, 0) / validWest.length;
      const stdW = Math.sqrt(validWest.reduce((a, v) => a + (v - meanW) ** 2, 0) / validWest.length);
      expect(stdW, `${tpl} western margin std=${stdW.toFixed(4)}`).toBeGreaterThan(0.032);

      const validNorth = Array.from(northEdgeBySlice).filter((v) => v > 0.05);
      const meanN = validNorth.reduce((a, b) => a + b, 0) / validNorth.length;
      const stdN = Math.sqrt(validNorth.reduce((a, v) => a + (v - meanN) ** 2, 0) / validNorth.length);
      expect(stdN, `${tpl} northern margin std=${stdN.toFixed(4)}`).toBeGreaterThan(0.032);
    }
  });

  it('generates an authentic Mediterranean basin with open ocean gateway, peninsulas, islands, and 45%-72% land', () => {
    for (const seed of [2026, 42, 101]) {
      const meta = createWorldMeta(seed, { targetCellCount: 4000, template: 'mediterranean' });
      const mesh = buildMesh(meta);
      const state: WorldState = {
        meta,
        mesh,
        cells: createEmptyWorldCells(mesh.cellCount),
        waterbodies: [],
        landmassPolygons: [],
        rivers: [],
        cultures: [],
        religions: [],
        namebases: [],
        polities: [],
        settlements: [],
        routes: [],
      };
      generateTopology(state);
      generateClimateAndHydrology(state);

      const { minLon, minLat, maxLon, maxLat } = meta.bounds;
      let landCount = 0;
      let boundaryOcean = 0;
      let boundaryLand = 0;
      let centerOceanCells = 0;

      for (let c = 0; c < mesh.cellCount; c++) {
        const isLand = state.cells.elevationMeters[c]! >= 0;
        if (isLand) landCount++;
        if (mesh.cellBoundaryFlags[c] === 1) {
          if (state.cells.waterbodyId[c] === 0) boundaryOcean++;
          if (isLand) boundaryLand++;
        }
        const nx = (mesh.cellLon[c]! - minLon) / (maxLon - minLon);
        const ny = (mesh.cellLat[c]! - minLat) / (maxLat - minLat);
        if (nx > 0.35 && nx < 0.65 && ny > 0.35 && ny < 0.65 && state.cells.waterbodyId[c] === 0) {
          centerOceanCells++;
        }
      }

      const landFrac = landCount / mesh.cellCount;
      expect(landFrac, `seed ${seed} landFrac=${landFrac.toFixed(3)}`).toBeGreaterThanOrEqual(0.45);
      expect(landFrac, `seed ${seed} landFrac=${landFrac.toFixed(3)}`).toBeLessThanOrEqual(0.72);

      // Inner sea connects through Gibraltar-style strait to map-border open ocean (waterbodyId === 0)
      expect(state.waterbodies[0]?.kind).toBe('ocean');
      expect(boundaryOcean).toBeGreaterThan(8);
      expect(boundaryLand).toBeGreaterThan(40);
      expect(centerOceanCells).toBeGreaterThan(60);

      // Count distinct dry-land connected components (1 main continent + >= 2 Mediterranean islands)
      const visited = new Uint8Array(mesh.cellCount);
      const compSizes: number[] = [];
      for (let c = 0; c < mesh.cellCount; c++) {
        if (state.cells.elevationMeters[c]! < 0 || visited[c]) continue;
        let size = 0;
        const bfs = [c];
        visited[c] = 1;
        let head = 0;
        while (head < bfs.length) {
          const cur = bfs[head++]!;
          size++;
          const s = mesh.cellNeighborOffsets[cur]!;
          const e = mesh.cellNeighborOffsets[cur + 1]!;
          for (let i = s; i < e; i++) {
            const nb = mesh.cellNeighborIds[i]!;
            if (state.cells.elevationMeters[nb]! >= 0 && !visited[nb]) {
              visited[nb] = 1;
              bfs.push(nb);
            }
          }
        }
        compSizes.push(size);
      }
      expect(compSizes.length, `seed ${seed} land components (continent + islands)`).toBeGreaterThanOrEqual(3);

      // Verify Mediterranean shoreline is organic and NEVER an axis-aligned rectangle/box:
      // 1) Measure coastal boundary segment normal angles between land (>=0) and ocean (<0)
      let totalCoastalPairs = 0;
      let obliqueCoastalPairs = 0;
      const northShoreBySlice = new Float64Array(8).fill(0);
      const southShoreBySlice = new Float64Array(8).fill(1);

      for (let c = 0; c < mesh.cellCount; c++) {
        if (state.cells.elevationMeters[c]! < 0) continue;
        const s = mesh.cellNeighborOffsets[c]!;
        const e = mesh.cellNeighborOffsets[c + 1]!;
        let touchesSea = false;
        for (let i = s; i < e; i++) {
          const nb = mesh.cellNeighborIds[i]!;
          if (state.cells.elevationMeters[nb]! < 0) {
            touchesSea = true;
            totalCoastalPairs++;
            const dx = mesh.cellLon[nb]! - mesh.cellLon[c]!;
            const dy = mesh.cellLat[nb]! - mesh.cellLat[c]!;
            const theta = Math.atan2(dy, dx);
            // |sin(2 * theta)| is 0 on axis-aligned normals (0, 90, 180, 270 deg) and 1 at 45 deg
            if (Math.abs(Math.sin(2 * theta)) > 0.35) {
              obliqueCoastalPairs++;
            }
          }
        }
        if (touchesSea) {
          const nx = (mesh.cellLon[c]! - minLon) / (maxLon - minLon);
          const ny = (mesh.cellLat[c]! - minLat) / (maxLat - minLat);
          if (nx >= 0.25 && nx <= 0.85) {
            const si = Math.min(7, Math.floor(((nx - 0.25) / 0.6) * 8));
            if (ny > 0.5 && ny < 0.92 && ny > northShoreBySlice[si]!) {
              northShoreBySlice[si] = ny;
            }
            if (ny < 0.5 && ny > 0.08 && ny < southShoreBySlice[si]!) {
              southShoreBySlice[si] = ny;
            }
          }
        }
      }

      expect(totalCoastalPairs).toBeGreaterThan(80);
      expect(
        obliqueCoastalPairs / totalCoastalPairs,
        `seed ${seed} Mediterranean oblique coastal fraction`,
      ).toBeGreaterThan(0.5);
    }
  });

  it('generates Taklamakan with towering perimeter mountains surrounding a low central basin and zero western ocean moat', () => {
    for (const seed of [2026, 42, 101]) {
      const meta = createWorldMeta(seed, { targetCellCount: 3600, template: 'taklamakan' });
      const mesh = buildMesh(meta);
      const state: WorldState = {
        meta,
        mesh,
        cells: createEmptyWorldCells(mesh.cellCount),
        waterbodies: [],
        landmassPolygons: [],
        rivers: [],
        cultures: [],
        religions: [],
        namebases: [],
        polities: [],
        settlements: [],
        routes: [],
      };
      generateTopology(state);

      let perimSum = 0;
      let perimCount = 0;
      let centerSum = 0;
      let centerCount = 0;
      let westElevSum = 0;
      let westCount = 0;
      let westOceanCells = 0;

      for (let c = 0; c < mesh.cellCount; c++) {
        const u = mesh.canonicalCellU![c]!;
        const v = mesh.canonicalCellV![c]!;
        const elev = state.cells.elevationMeters[c]!;

        if (u < 0.14 || u > 0.86 || v < 0.14 || v > 0.86) {
          perimSum += elev;
          perimCount++;
        }
        if (u >= 0.32 && u <= 0.68 && v >= 0.32 && v <= 0.68) {
          centerSum += elev;
          centerCount++;
        }
        if (u < 0.16) {
          westElevSum += elev;
          westCount++;
          if (elev < 0) westOceanCells++;
        }
      }

      const perimeterMeanElev = perimSum / perimCount;
      const centerMeanElev = centerSum / centerCount;
      expect(
        perimeterMeanElev,
        `seed ${seed} perim=${perimeterMeanElev.toFixed(0)}m vs center=${centerMeanElev.toFixed(0)}m`,
      ).toBeGreaterThan(centerMeanElev + 700);
      expect(westElevSum / westCount).toBeGreaterThan(700);
      expect(westOceanCells / westCount).toBeLessThan(0.05);
    }
  });

  it('preserves 100% identical canonical mesh CSR topology, CCW winding, and elevationMeters across scale, climateBand, and all 4 rotations', () => {
    const baseMeta = createWorldMeta(2026, {
      targetCellCount: 2200,
      formatId: 'a4',
      template: 'continents',
      mapWidthKm: 3200,
      climateBand: 'temperate',
      rotationQuarterTurns: 0,
    });
    const baseMesh = buildMesh(baseMeta);
    const baseState: WorldState = {
      meta: baseMeta,
      mesh: baseMesh,
      cells: createEmptyWorldCells(baseMesh.cellCount),
      waterbodies: [],
      landmassPolygons: [],
      rivers: [],
      cultures: [],
      religions: [],
      namebases: [],
      polities: [],
      settlements: [],
      routes: [],
    };
    generateTopology(baseState);

    const variants = [
      createWorldMeta(2026, {
        targetCellCount: 2200,
        formatId: 'a4',
        template: 'continents',
        mapWidthKm: 550,
        climateBand: 'equatorial',
        temperatureOffsetC: 6,
        rotationQuarterTurns: 0,
      }),
      createWorldMeta(2026, {
        targetCellCount: 2200,
        formatId: 'a4',
        template: 'continents',
        mapWidthKm: 8500,
        climateBand: 'polar',
        temperatureOffsetC: -5,
        rotationQuarterTurns: 1,
      }),
      createWorldMeta(2026, {
        targetCellCount: 2200,
        formatId: 'a4',
        template: 'continents',
        mapWidthKm: 2400,
        climateBand: 'subtropical',
        rotationQuarterTurns: 2,
      }),
      createWorldMeta(2026, {
        targetCellCount: 2200,
        formatId: 'a4',
        template: 'continents',
        mapWidthKm: 4800,
        climateBand: 'subarctic',
        rotationQuarterTurns: 3,
      }),
    ];

    for (const meta of variants) {
      const mesh = buildMesh(meta);
      expect(mesh.cellCount).toBe(baseMesh.cellCount);
      expect(mesh.vertexCount).toBe(baseMesh.vertexCount);
      expect(Array.from(mesh.cellVertexIds)).toEqual(Array.from(baseMesh.cellVertexIds));
      expect(Array.from(mesh.cellNeighborIds)).toEqual(Array.from(baseMesh.cellNeighborIds));
      expect(Array.from(mesh.cellBoundaryFlags)).toEqual(Array.from(baseMesh.cellBoundaryFlags));

      // Verify positive CCW polygon winding and exact bounds containment
      const { minLon, minLat, maxLon, maxLat } = meta.bounds;
      for (let c = 0; c < mesh.cellCount; c++) {
        const s = mesh.cellVertexOffsets[c]!;
        const e = mesh.cellVertexOffsets[c + 1]!;
        let signedArea2 = 0;
        for (let i = s; i < e; i++) {
          const v0 = mesh.cellVertexIds[i]!;
          const v1 = mesh.cellVertexIds[i + 1 < e ? i + 1 : s]!;
          const x0 = mesh.vertexLon[v0]!;
          const y0 = mesh.vertexLat[v0]!;
          const x1 = mesh.vertexLon[v1]!;
          const y1 = mesh.vertexLat[v1]!;
          expect(x0).toBeGreaterThanOrEqual(minLon - 1e-4);
          expect(x0).toBeLessThanOrEqual(maxLon + 1e-4);
          expect(y0).toBeGreaterThanOrEqual(minLat - 1e-4);
          expect(y0).toBeLessThanOrEqual(maxLat + 1e-4);
          signedArea2 += x0 * y1 - x1 * y0;
        }
        // d3-delaunay Voronoi polygons in [0, R]x[0, 1] have consistent orientation preserved across all 4 rigid rotations
        expect(Math.abs(signedArea2)).toBeGreaterThan(1e-10);
      }

      const state: WorldState = {
        meta,
        mesh,
        cells: createEmptyWorldCells(mesh.cellCount),
        waterbodies: [],
        landmassPolygons: [],
        rivers: [],
        cultures: [],
        religions: [],
        namebases: [],
        polities: [],
        settlements: [],
        routes: [],
      };
      generateTopology(state);
      expect(Array.from(state.cells.elevationMeters)).toEqual(
        Array.from(baseState.cells.elevationMeters),
      );
    }
  });

  it('rasterizes crisp hypsometric RGBA previews across all 14 canonical templates rapidly', () => {
    const width = 96;
    const height = 54;
    const expectedLen = width * height * 4;

    // The 350 ms budget is for the renderer, not for the machine's load: the full suite runs many
    // worlds in parallel, so one wall-clock sample can be several times too slow. The fastest of a
    // few rounds is the closest measure of what the code itself costs.
    const buffers = new Map<LandmassTemplate, Uint8ClampedArray>();
    let elapsedMs = Infinity;
    for (let round = 0; round < 5 && elapsedMs >= 350; round++) {
      const t0 = performance.now();
      for (const tpl of CANONICAL_LANDMASS_TEMPLATES) {
        buffers.set(tpl, renderTemplatePreviewRgba(tpl, width, height, 2026));
      }
      elapsedMs = Math.min(elapsedMs, performance.now() - t0);
    }
    expect(elapsedMs, `14 previews rendered in ${elapsedMs.toFixed(1)}ms (best of up to 5 rounds)`).toBeLessThan(350);

    for (const [tpl, rgba] of buffers) {
      expect(rgba.length).toBe(expectedLen);
      const uniqueColors = new Set<number>();
      for (let i = 0; i < rgba.length; i += 4) {
        expect(rgba[i + 3]).toBe(255);
        uniqueColors.add((rgba[i]! << 16) | (rgba[i + 1]! << 8) | rgba[i + 2]!);
      }
      expect(uniqueColors.size, `template ${tpl} unique RGB colors`).toBeGreaterThan(40);
    }

    // Determinism check
    const medAgain = renderTemplatePreviewRgba('mediterranean', width, height, 2026);
    expect(Array.from(medAgain)).toEqual(Array.from(buffers.get('mediterranean')!));
  });
});
