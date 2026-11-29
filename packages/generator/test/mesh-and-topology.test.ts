import { describe, expect, it } from 'vitest';
import {
  CANONICAL_LANDMASS_TEMPLATES,
  createEmptyWorldCells,
  createWorldMeta,
  LANDMASS_TEMPLATES,
  MAP_ASPECT_IDS,
  PIN_ELEVATION,
  type LandmassTemplate,
  type WorldMeta,
  type WorldState,
} from '@fantasy-maps/core';
import {
  buildMesh,
  chaikinSmoothClosed,
  chaikinSmoothOpen,
  createNoise2D,
  generateClimateAndHydrology,
  generateTopology,
  renderTemplatePreviewRgba,
  sampleCentripetalCatmullRom,
} from '../src/index.js';

// What is expected below comes from the design (webgl viewport and macro generator design §5, stages
// 0 and 1: the 14 landmass templates and what each is the shape of) and from what the owner asked of
// the terrain (no round or boxy continents, no straight coasts along the frame, mostly lowland with a
// minority of mountains), not from what the generator happens to produce. If a test here fails, the
// generator is wrong: do not change an expected value to match its output.

/** A world with its mesh and nothing else. `mesh` lets several worlds share one mesh. */
function emptyWorld(meta: WorldMeta, mesh = buildMesh(meta)): WorldState {
  return {
    meta,
    mesh,
    cells: createEmptyWorldCells(mesh.cellCount),
    waterbodies: [],
    landmassPolygons: [],
    rivers: [],
    tectonicPlates: [],
    tectonicBoundaries: [],
    volcanoes: [],
    cultures: [],
    languages: [],
    religions: [],
    namebases: [],
    polities: [],
    provinces: [],
    municipalities: [],
    settlements: [],
    routes: [],
  };
}

/** A world with its mesh and terrain heights. */
function terrainWorld(meta: WorldMeta, mesh = buildMesh(meta)): WorldState {
  const state = emptyWorld(meta, mesh);
  generateTopology(state);
  return state;
}

/**
 * How uneven the coast is: the spread of the distances from the middle of the land to each coastal
 * cell, as a share of their mean. A round blob scores near 0. Also gives the number of coastal cells.
 */
function coastalIrregularity(state: WorldState): { cv: number; coastalCells: number } {
  const { mesh, cells } = state;
  let land = 0;
  let sumLon = 0;
  let sumLat = 0;
  for (let c = 0; c < mesh.cellCount; c++) {
    if (cells.elevationMeters[c]! < 0) continue;
    land++;
    sumLon += mesh.cellLon[c]!;
    sumLat += mesh.cellLat[c]!;
  }
  const centerLon = sumLon / land;
  const centerLat = sumLat / land;
  const radii: number[] = [];
  for (let c = 0; c < mesh.cellCount; c++) {
    if (cells.elevationMeters[c]! < 0) continue;
    const s = mesh.cellNeighborOffsets[c]!;
    const e = mesh.cellNeighborOffsets[c + 1]!;
    for (let i = s; i < e; i++) {
      if (cells.elevationMeters[mesh.cellNeighborIds[i]!]! < 0) {
        radii.push(Math.hypot(mesh.cellLon[c]! - centerLon, mesh.cellLat[c]! - centerLat));
        break;
      }
    }
  }
  const meanR = radii.reduce((a, b) => a + b, 0) / radii.length;
  const variance = radii.reduce((a, r) => a + (r - meanR) ** 2, 0) / radii.length;
  return { cv: Math.sqrt(variance) / meanR, coastalCells: radii.length };
}

describe('curve smoothing', () => {
  it('a Catmull-Rom curve through open points starts and ends on the first and last point and has no NaN, even where two points coincide', () => {
    const pts: Array<[number, number]> = [
      [0, 0],
      [1, 0.5],
      [1, 0.5], // the same point twice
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
  });

  it('Chaikin smoothing of an open line keeps its two ends and adds points between', () => {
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

  it('a ring comes out closed with the same number of points whether or not the input repeats its first point at the end', () => {
    const dodecagon: Array<[number, number]> = [];
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      dodecagon.push([Math.cos(a), Math.sin(a)]);
    }
    const fromOpenInput = sampleCentripetalCatmullRom(dodecagon, 3, true);
    expect(fromOpenInput.length).toBe(37);
    expect(fromOpenInput[0]).toEqual(fromOpenInput[36]);

    const fromClosedInput = sampleCentripetalCatmullRom([...dodecagon, dodecagon[0]!], 3, true);
    expect(fromClosedInput.length).toBe(37);
    expect(fromClosedInput[0]).toEqual(fromClosedInput[36]);

    const chaikinRing = chaikinSmoothClosed([...dodecagon, dodecagon[0]!], 2);
    expect(chaikinRing.length).toBeGreaterThan(24);
    expect(chaikinRing[0]).toEqual(chaikinRing[chaikinRing.length - 1]);
  });
});

describe('noise', () => {
  it('the same seed gives the same noise at a point and another seed gives different noise; ridge noise stays between 0 and 1', () => {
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
});

describe('the mesh', () => {
  it('every cell has at least two neighbours and at least three corners', () => {
    const { mesh } = emptyWorld(createWorldMeta(42, { targetCellCount: 2500, template: 'continents' }));
    for (let c = 0; c < mesh.cellCount; c++) {
      expect(mesh.cellNeighborOffsets[c + 1]! - mesh.cellNeighborOffsets[c]!).toBeGreaterThanOrEqual(2);
      expect(mesh.cellVertexOffsets[c + 1]! - mesh.cellVertexOffsets[c]!).toBeGreaterThanOrEqual(3);
    }
  });

  it('has about as many cells as asked for (within 13%), and the same number whatever the landmass template', () => {
    const mContinent = buildMesh(createWorldMeta(2026, { targetCellCount: 3000, template: 'continents' }));
    const mArchipelago = buildMesh(createWorldMeta(2026, { targetCellCount: 3000, template: 'archipelago' }));

    expect(mContinent.cellCount).toBe(mArchipelago.cellCount);
    expect(mContinent.cellCount).toBeGreaterThanOrEqual(2600);
    expect(mContinent.cellCount).toBeLessThanOrEqual(3400);
  });

  // The same world asked for at another map width, climate band and rotation: only where the sheet
  // lies on the globe changes, so the cells, their neighbours and the terrain must be the very same.
  const A4_CONTINENTS = { targetCellCount: 2200, formatId: 'a4', template: 'continents' } as const;
  let base: WorldState | null = null;
  const baseWorld = (): WorldState =>
    (base ??= terrainWorld(
      createWorldMeta(2026, { ...A4_CONTINENTS, mapWidthKm: 3200, climateBand: 'temperate', rotationQuarterTurns: 0 }),
    ));

  it.each([
    ['550 km wide, equatorial, 6 °C warmer, not rotated', { mapWidthKm: 550, climateBand: 'equatorial', temperatureOffsetC: 6, rotationQuarterTurns: 0 }],
    ['8,500 km wide, polar, 5 °C colder, a quarter turn', { mapWidthKm: 8500, climateBand: 'polar', temperatureOffsetC: -5, rotationQuarterTurns: 1 }],
    ['2,400 km wide, subtropical, a half turn', { mapWidthKm: 2400, climateBand: 'subtropical', rotationQuarterTurns: 2 }],
    ['4,800 km wide, subarctic, three quarter turns', { mapWidthKm: 4800, climateBand: 'subarctic', rotationQuarterTurns: 3 }],
  ] as const)('the same seed at %s has the same cells, neighbours and heights, every cell a real polygon inside the map bounds', (_variant, overrides) => {
    const baseMesh = baseWorld().mesh;
    const meta = createWorldMeta(2026, { ...A4_CONTINENTS, ...overrides });
    const mesh = buildMesh(meta);
    expect(mesh.cellCount).toBe(baseMesh.cellCount);
    expect(mesh.vertexCount).toBe(baseMesh.vertexCount);
    expect(Array.from(mesh.cellVertexIds)).toEqual(Array.from(baseMesh.cellVertexIds));
    expect(Array.from(mesh.cellNeighborIds)).toEqual(Array.from(baseMesh.cellNeighborIds));
    expect(Array.from(mesh.cellBoundaryFlags)).toEqual(Array.from(baseMesh.cellBoundaryFlags));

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
      expect(Math.abs(signedArea2)).toBeGreaterThan(1e-10);
    }

    expect(Array.from(terrainWorld(meta, mesh).cells.elevationMeters)).toEqual(
      Array.from(baseWorld().cells.elevationMeters),
    );
  });
});

describe('terrain heights', () => {
  it('a continents world has both land and sea, and a cell pinned for elevation keeps its height when terrain is generated again', () => {
    const state = terrainWorld(createWorldMeta(77, { targetCellCount: 2500, template: 'continents' }));

    let land = 0;
    let ocean = 0;
    for (let i = 0; i < state.mesh.cellCount; i++) {
      if (state.cells.elevationMeters[i]! >= 0) land++;
      else ocean++;
    }
    expect(land).toBeGreaterThan(200);
    expect(ocean).toBeGreaterThan(200);

    state.cells.elevationMeters[10] = 3333;
    state.cells.pinnedMask[10] = (state.cells.pinnedMask[10] ?? 0) | PIN_ELEVATION;
    generateTopology(state);
    expect(state.cells.elevationMeters[10]).toBe(3333);
  });

  it.each([2026, 42])('seed %i continents: 20-65% is land, most land is lowland, 3-28% is high mountain, peaks reach 2,000-5,000 m, and the coast is not a round blob', (seed) => {
    const state = terrainWorld(createWorldMeta(seed, { targetCellCount: 5000, template: 'continents' }));
    const { mesh } = state;

    let landCount = 0;
    let plainsAndHillsCount = 0;
    let highMountainCount = 0;
    let maxElev = -Infinity;
    for (let c = 0; c < mesh.cellCount; c++) {
      const elev = state.cells.elevationMeters[c]!;
      if (elev < 0) continue;
      landCount++;
      if (elev < 600) plainsAndHillsCount++;
      if (elev > 1300) highMountainCount++;
      if (elev > maxElev) maxElev = elev;
    }

    const landFraction = landCount / mesh.cellCount;
    expect(landFraction).toBeGreaterThanOrEqual(0.2);
    expect(landFraction).toBeLessThanOrEqual(0.65);
    expect(plainsAndHillsCount / landCount).toBeGreaterThanOrEqual(0.55);
    expect(highMountainCount / landCount).toBeGreaterThanOrEqual(0.03);
    expect(highMountainCount / landCount).toBeLessThanOrEqual(0.28);
    expect(maxElev).toBeGreaterThan(2000);
    expect(maxElev).toBeLessThan(5000);
    expect(coastalIrregularity(state).cv).toBeGreaterThan(0.18);
  });

  it.each(MAP_ASPECT_IDS)('on a %s sheet a continents world is ringed by sea, 20-65% land and has peaks over 1,500 m', (aspectPreset) => {
    const state = terrainWorld(createWorldMeta(2026, { targetCellCount: 2400, template: 'continents', aspectPreset }));
    const { mesh } = state;
    let land = 0;
    let maxElev = -Infinity;
    for (let c = 0; c < mesh.cellCount; c++) {
      const elev = state.cells.elevationMeters[c]!;
      expect(Number.isFinite(elev)).toBe(true);
      if (mesh.cellBoundaryFlags[c] === 1) expect(elev).toBeLessThan(0);
      if (elev < 0) continue;
      land++;
      if (elev > maxElev) maxElev = elev;
    }
    expect(land / mesh.cellCount).toBeGreaterThanOrEqual(0.2);
    expect(land / mesh.cellCount).toBeLessThanOrEqual(0.65);
    expect(maxElev).toBeGreaterThan(1500);
  });

  it.each(['continents', 'pangea'] as const)('%s: the land keeps clear of the map edge, has no one-cell spikes, and its west and north margins are not straight lines along the frame', (tpl) => {
    const meta = createWorldMeta(2026, { targetCellCount: 4000, template: tpl });
    const state = terrainWorld(meta);
    const { mesh } = state;
    const { minLon, minLat, maxLon, maxLat } = meta.bounds;
    const spanLon = maxLon - minLon;
    const spanLat = maxLat - minLat;

    const sliceCount = 8;
    const westEdgeBySlice = new Float64Array(sliceCount).fill(1.0);
    const northEdgeBySlice = new Float64Array(sliceCount).fill(0.0);
    let oneNeighborSpikes = 0;
    const landOnTheEdge: number[] = [];

    for (let c = 0; c < mesh.cellCount; c++) {
      if (state.cells.elevationMeters[c]! < 0) continue;
      if (mesh.cellBoundaryFlags[c] === 1) landOnTheEdge.push(c);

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

    expect(landOnTheEdge).toEqual([]);
    expect(oneNeighborSpikes).toBe(0);

    // The westernmost land in each of eight bands, and the northernmost, must vary from band to band.
    const spread = (values: number[]): number => {
      const mean = values.reduce((a, b) => a + b, 0) / values.length;
      return Math.sqrt(values.reduce((a, v) => a + (v - mean) ** 2, 0) / values.length);
    };
    expect(spread(Array.from(westEdgeBySlice).filter((v) => v < 0.95))).toBeGreaterThan(0.032);
    expect(spread(Array.from(northEdgeBySlice).filter((v) => v > 0.05))).toBeGreaterThan(0.032);
  });
});

describe('landmass templates', () => {
  it('there are 14 canonical landmass templates', () => {
    expect(CANONICAL_LANDMASS_TEMPLATES.length).toBe(14);
  });

  // Templates whose land may run off the edge of the map (open borders); `continents`/`continent`
  // use mixed super-domain borders (may clip or stay open ocean by seed); every other template is sea-ringed.
  const LAND_REACHES_THE_EDGE = new Set<LandmassTemplate>([
    'old-world',
    'mediterranean',
    'inland-sea',
    'peninsula',
    'isthmus',
    'taklamakan',
    'fractious',
  ]);
  const MIXED_NATURAL_BORDERS = new Set<LandmassTemplate>(['continents', 'continent']);
  // The share of the map that is land, lowest and highest, for each template.
  const LAND_SHARE: Record<LandmassTemplate, [number, number]> = {
    continents: [0.2, 0.62],
    continent: [0.2, 0.62],
    'old-world': [0.3, 0.78],
    pangea: [0.38, 0.72],
    archipelago: [0.06, 0.36],
    shattered: [0.15, 0.5],
    fractious: [0.24, 0.65],
    mediterranean: [0.26, 0.72],
    'inland-sea': [0.26, 0.72],
    peninsula: [0.15, 0.62],
    isthmus: [0.14, 0.58],
    'high-island': [0.14, 0.46],
    'low-island': [0.14, 0.46],
    volcano: [0.08, 0.36],
    atoll: [0.03, 0.26],
    taklamakan: [0.6, 1.0],
  };

  // Every template is laid on the same 3,000-cell mesh (the mesh does not depend on the template).
  let sharedMesh: ReturnType<typeof buildMesh> | null = null;
  const made = new Map<LandmassTemplate, WorldState>();
  const templateWorld = (tpl: LandmassTemplate): WorldState => {
    let state = made.get(tpl);
    if (!state) {
      sharedMesh ??= buildMesh(createWorldMeta(2026, { targetCellCount: 3000 }));
      state = terrainWorld(createWorldMeta(2026, { targetCellCount: 3000, template: tpl }), sharedMesh);
      made.set(tpl, state);
    }
    return state;
  };
  const landCells = (state: WorldState): number[] =>
    Array.from({ length: state.mesh.cellCount }, (_, c) => c).filter((c) => state.cells.elevationMeters[c]! >= 0);
  const peak = (state: WorldState): number => Math.max(...landCells(state).map((c) => state.cells.elevationMeters[c]!));

  it.each(LANDMASS_TEMPLATES)('%s: the share of the map that is land is within the range for the template', (tpl) => {
    const state = templateWorld(tpl);
    const frac = landCells(state).length / state.mesh.cellCount;
    expect(frac).toBeGreaterThanOrEqual(LAND_SHARE[tpl][0]);
    expect(frac).toBeLessThanOrEqual(LAND_SHARE[tpl][1]);
  });

  it.each(LANDMASS_TEMPLATES.filter((tpl) => LAND_REACHES_THE_EDGE.has(tpl)))('%s: land reaches the edge of the map', (tpl) => {
    const state = templateWorld(tpl);
    expect(landCells(state).filter((c) => state.mesh.cellBoundaryFlags[c] === 1).length).toBeGreaterThan(0);
  });

  it.each(
    LANDMASS_TEMPLATES.filter((tpl) => !LAND_REACHES_THE_EDGE.has(tpl) && !MIXED_NATURAL_BORDERS.has(tpl)),
  )('%s: the map is ringed by sea, with no land on its edge', (tpl) => {
    const state = templateWorld(tpl);
    expect(landCells(state).filter((c) => state.mesh.cellBoundaryFlags[c] === 1)).toEqual([]);
  });

  it('a low island peaks between 300 and 1,600 m', () => {
    expect(peak(templateWorld('low-island'))).toBeGreaterThanOrEqual(300);
    expect(peak(templateWorld('low-island'))).toBeLessThanOrEqual(1600);
  });

  it.each(['high-island', 'volcano'] as const)('a %s peaks above 1,600 m', (tpl) => {
    expect(peak(templateWorld(tpl))).toBeGreaterThan(1600);
  });

  it.each(['mediterranean', 'inland-sea', 'atoll'] as const)('%s: the middle of the map is mostly water (a central sea or lagoon)', (tpl) => {
    const state = templateWorld(tpl);
    const { mesh } = state;
    const { minLon, minLat, maxLon, maxLat } = state.meta.bounds;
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
    expect(centerTotal).toBeGreaterThan(0);
    expect(centerOcean / centerTotal).toBeGreaterThan(0.45);
  });

  // A template with fewer than eight coastal cells has too little coast to measure.
  const withMeasurableCoast = LANDMASS_TEMPLATES.filter((tpl) => coastalIrregularity(templateWorld(tpl)).coastalCells >= 8);
  it.each(withMeasurableCoast)('%s: the coast is uneven, not a round blob', (tpl) => {
    expect(coastalIrregularity(templateWorld(tpl)).cv).toBeGreaterThan(0.14);
  });
});

describe('the Mediterranean template', () => {
  it.each([2026, 42, 101])('seed %i: 45-72% land round a central sea that opens to the ocean at the map edge, with islands, and a coast that does not run along the map axes', (seed) => {
    const meta = createWorldMeta(seed, { targetCellCount: 4000, template: 'mediterranean' });
    const state = terrainWorld(meta);
    generateClimateAndHydrology(state);
    const { mesh } = state;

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
    expect(landFrac).toBeGreaterThanOrEqual(0.45);
    expect(landFrac).toBeLessThanOrEqual(0.72);

    // The inner sea is part of the one ocean (water body 0), which also reaches the map edge.
    expect(state.waterbodies[0]?.kind).toBe('ocean');
    expect(boundaryOcean).toBeGreaterThan(8);
    expect(boundaryLand).toBeGreaterThan(40);
    expect(centerOceanCells).toBeGreaterThan(60);

    // Separate pieces of land: the mainland and at least two islands.
    const visited = new Uint8Array(mesh.cellCount);
    let landPieces = 0;
    for (let c = 0; c < mesh.cellCount; c++) {
      if (state.cells.elevationMeters[c]! < 0 || visited[c]) continue;
      landPieces++;
      const queue = [c];
      visited[c] = 1;
      let head = 0;
      while (head < queue.length) {
        const cur = queue[head++]!;
        const s = mesh.cellNeighborOffsets[cur]!;
        const e = mesh.cellNeighborOffsets[cur + 1]!;
        for (let i = s; i < e; i++) {
          const nb = mesh.cellNeighborIds[i]!;
          if (state.cells.elevationMeters[nb]! >= 0 && !visited[nb]) {
            visited[nb] = 1;
            queue.push(nb);
          }
        }
      }
    }
    expect(landPieces).toBeGreaterThanOrEqual(3);

    // The direction from each coastal land cell to the sea beside it: more than half must lie well
    // off the north-south and east-west axes (|sin 2θ| is 0 on an axis and 1 at 45°), or the sea is a box.
    let totalCoastalPairs = 0;
    let obliqueCoastalPairs = 0;
    for (let c = 0; c < mesh.cellCount; c++) {
      if (state.cells.elevationMeters[c]! < 0) continue;
      const s = mesh.cellNeighborOffsets[c]!;
      const e = mesh.cellNeighborOffsets[c + 1]!;
      for (let i = s; i < e; i++) {
        const nb = mesh.cellNeighborIds[i]!;
        if (state.cells.elevationMeters[nb]! >= 0) continue;
        totalCoastalPairs++;
        const theta = Math.atan2(mesh.cellLat[nb]! - mesh.cellLat[c]!, mesh.cellLon[nb]! - mesh.cellLon[c]!);
        if (Math.abs(Math.sin(2 * theta)) > 0.35) obliqueCoastalPairs++;
      }
    }
    expect(totalCoastalPairs).toBeGreaterThan(80);
    expect(obliqueCoastalPairs / totalCoastalPairs).toBeGreaterThan(0.5);
  });
});

describe('the Taklamakan template', () => {
  it.each([2026, 42, 101])('seed %i: the rim stands more than 700 m above the middle of the basin, and the west side is high ground with almost no sea', (seed) => {
    const state = terrainWorld(createWorldMeta(seed, { targetCellCount: 3600, template: 'taklamakan' }));
    const { mesh } = state;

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
    expect(perimSum / perimCount).toBeGreaterThan(centerSum / centerCount + 700);
    expect(westElevSum / westCount).toBeGreaterThan(700);
    expect(westOceanCells / westCount).toBeLessThan(0.05);
  });
});

describe('template preview pictures', () => {
  const width = 96;
  const height = 54;

  it.each(CANONICAL_LANDMASS_TEMPLATES)('%s: the preview fills every pixel, fully opaque, in more than 40 colours', (tpl) => {
    const rgba = renderTemplatePreviewRgba(tpl, width, height, 2026);
    expect(rgba.length).toBe(width * height * 4);
    const uniqueColors = new Set<number>();
    const seeThrough: number[] = [];
    for (let i = 0; i < rgba.length; i += 4) {
      if (rgba[i + 3] !== 255) seeThrough.push(i / 4);
      uniqueColors.add((rgba[i]! << 16) | (rgba[i + 1]! << 8) | rgba[i + 2]!);
    }
    expect(seeThrough).toEqual([]);
    expect(uniqueColors.size).toBeGreaterThan(40);
  });

  it('the same template and seed give the same picture', () => {
    expect(Array.from(renderTemplatePreviewRgba('mediterranean', width, height, 2026))).toEqual(
      Array.from(renderTemplatePreviewRgba('mediterranean', width, height, 2026)),
    );
  });
});
