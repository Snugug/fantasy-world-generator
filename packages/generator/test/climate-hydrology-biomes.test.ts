import { describe, expect, it } from 'vitest';
import {
  BIOMES,
  createEmptyWorldCells,
  createWorldMeta,
  PIN_BIOME,
  PIN_CLIMATE,
  type River,
  type WorldMeta,
  type WorldState,
} from '@fantasy-maps/core';
import {
  buildMesh,
  classifyWhittakerBiome,
  generateBiomes,
  generateClimate,
  generateClimateAndHydrology,
  generateTopology,
} from '../src/index.js';

// What is expected below comes from physical geography (warmer towards the equator, rivers gain water
// downstream and stay out of the sea, Whittaker's biome diagram) and from the design (webgl viewport
// and macro generator design §5, stages 2 and 3), not from what the generator happens to produce. If
// a test here fails, the generator is wrong: do not change an expected value to match its output.

/** A world with its mesh and nothing else. */
function emptyWorld(meta: WorldMeta): WorldState {
  const mesh = buildMesh(meta);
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

/** A world with terrain, climate, lakes and rivers. */
function wateredWorld(meta: WorldMeta): WorldState {
  const state = emptyWorld(meta);
  generateTopology(state);
  generateClimateAndHydrology(state);
  return state;
}

/** A world with terrain, climate, lakes, rivers and biomes. */
function biomedWorld(meta: WorldMeta): WorldState {
  const state = wateredWorld(meta);
  generateBiomes(state);
  return state;
}

/** Builds each world the first time it is asked for by `key`, and gives the same one after. */
function keyed<K, T>(build: (key: K) => T): (key: K) => T {
  const made = new Map<K, T>();
  return (key) => {
    if (!made.has(key)) made.set(key, build(key));
    return made.get(key)!;
  };
}

const isDryLand = (state: WorldState, c: number): boolean =>
  state.cells.elevationMeters[c]! >= 0 && state.cells.waterbodyId[c] === -1;

function nearestCell(state: WorldState, lon: number, lat: number): number {
  let best = 0;
  let bestDist = Infinity;
  for (let c = 0; c < state.mesh.cellCount; c++) {
    const dx = state.mesh.cellLon[c]! - lon;
    const dy = state.mesh.cellLat[c]! - lat;
    const d = dx * dx + dy * dy;
    if (d < bestDist) {
      bestDist = d;
      best = c;
    }
  }
  return best;
}

describe('climate, rivers and biomes of a northern-hemisphere continent', () => {
  let made: WorldState | null = null;
  const continent = (): WorldState =>
    (made ??= biomedWorld(
      createWorldMeta(101, {
        targetCellCount: 3000,
        template: 'continent',
        bounds: { minLon: -12, minLat: 20, maxLon: 18, maxLat: 62 },
      }),
    ));

  it('lowland south of 32°N is warmer on average than lowland north of 50°N', () => {
    const state = continent();
    const south: number[] = [];
    const north: number[] = [];
    for (let c = 0; c < state.mesh.cellCount; c++) {
      const elev = state.cells.elevationMeters[c]!;
      if (elev <= 0 || elev >= 500) continue;
      if (state.mesh.cellLat[c]! < 32) south.push(state.cells.tempMeanC[c]!);
      else if (state.mesh.cellLat[c]! > 50) north.push(state.cells.tempMeanC[c]!);
    }
    const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
    expect(south.length).toBeGreaterThan(0);
    expect(north.length).toBeGreaterThan(0);
    expect(mean(south)).toBeGreaterThan(mean(north));
  });

  it('a river never loses water on its way from source to mouth', () => {
    const state = continent();
    expect(state.rivers.length).toBeGreaterThan(3);
    for (const river of state.rivers) {
      expect(river.coordinates.length).toBeGreaterThanOrEqual(4);
      for (let i = 1; i < river.dischargeAtVertex.length; i++) {
        expect(river.dischargeAtVertex[i]!).toBeGreaterThanOrEqual(river.dischargeAtVertex[i - 1]!);
      }
    }
  });

  it('no dry-land cell is given the ocean biome, and the continent has at least three land biomes', () => {
    const state = continent();
    const landBiomes = new Set<string>();
    for (let c = 0; c < state.mesh.cellCount; c++) {
      if (isDryLand(state, c)) landBiomes.add(BIOMES[state.cells.biomeId[c]!]!);
    }
    expect(landBiomes.has('ocean')).toBe(false);
    expect(landBiomes.size).toBeGreaterThanOrEqual(3);
  });
});

describe('Whittaker biome classification', () => {
  // Each row: what the place is like, then temperature (°C), rainfall (mm), height (m), river flux, whether it is a lake cell, and its biome.
  it.each([
    ['below sea level is ocean', 15, 800, -100, 0, false, 'ocean'],
    ['a lake cell is lake', 15, 800, 120, 10, true, 'lake'],
    ['deep cold is ice', -10, 400, 300, 1, false, 'ice'],
    ['a cold wet summit is alpine', 1, 700, 3000, 2, false, 'alpine'],
    ['a frozen summit is ice', -2, 600, 3200, 1, false, 'ice'],
    ['just below freezing lowland is tundra', -2, 400, 200, 2, false, 'tundra'],
    ['a temperate low floodplain on a big river is wetland', 12, 900, 80, 50, false, 'wetland'],
    ['cool and dry is temperate grassland', 4, 250, 300, 1, false, 'temperate-grassland'],
    ['cool and moist is boreal forest', 4, 600, 300, 1, false, 'boreal-forest'],
    ['temperate upland at 1,450 m is boreal forest', 9, 700, 1450, 2, false, 'boreal-forest'],
    ['temperate and very dry is desert', 14, 110, 300, 1, false, 'desert'],
    ['temperate and dry is temperate grassland', 13.3, 234, 300, 1, false, 'temperate-grassland'],
    ['warm temperate with moderate rain is mediterranean scrub', 15, 650, 300, 1, false, 'mediterranean-scrub'],
    ['temperate and very wet is temperate rainforest', 11, 2000, 300, 5, false, 'temperate-rainforest'],
    ['temperate and moist is temperate deciduous forest', 11, 950, 300, 5, false, 'temperate-deciduous-forest'],
    ['hot and very dry is desert', 24, 150, 200, 1, false, 'desert'],
    ['hot and dry is savanna', 24, 280, 200, 1, false, 'savanna'],
    ['hot with moderate rain is savanna', 24, 600, 200, 2, false, 'savanna'],
    ['hot and moist is tropical seasonal forest', 24, 1400, 200, 5, false, 'tropical-seasonal-forest'],
    ['hot and very wet is tropical rainforest', 26, 2400, 100, 10, false, 'tropical-rainforest'],
  ] as const)('%s (%d °C, %d mm, %d m)', (_place, tempC, precipMm, elevM, flux, lake, biome) => {
    expect(BIOMES[classifyWhittakerBiome(tempC, precipMm, elevM, flux, lake)]).toBe(biome);
  });

  it('land at 2,000 m or higher is never temperate grassland or temperate deciduous forest, whatever its climate', () => {
    for (const elev of [2000, 2400, 2900, 3400]) {
      for (const temp of [-10, -3, 1, 5, 9, 14, 20]) {
        for (const precip of [150, 450, 950, 1600]) {
          const b = BIOMES[classifyWhittakerBiome(temp, precip, elev, 2, false)]!;
          expect(b, `${elev} m, ${temp} °C, ${precip} mm`).not.toBe('temperate-grassland');
          expect(b, `${elev} m, ${temp} °C, ${precip} mm`).not.toBe('temperate-deciduous-forest');
        }
      }
    }
  });
});

describe('pinned climate, biomes and rivers', () => {
  it('a cell pinned for climate keeps its temperature and rainfall, a cell pinned for biome keeps its biome, and a pinned river stays, when all three are generated again', () => {
    const state = biomedWorld(createWorldMeta(202, { targetCellCount: 1500, template: 'continent' }));

    state.cells.tempMeanC[5] = 42.5;
    state.cells.precipMm[5] = 1234.5;
    state.cells.pinnedMask[5] = state.cells.pinnedMask[5]! | PIN_CLIMATE;

    const desertIdx = BIOMES.indexOf('desert');
    state.cells.biomeId[6] = desertIdx;
    state.cells.pinnedMask[6] = state.cells.pinnedMask[6]! | PIN_BIOME;

    const pinnedRiver: River = {
      id: 999,
      name: 'Pinned Custom River',
      coordinates: Float32Array.from([0, 45, 0.5, 45.5]),
      dischargeAtVertex: Float32Array.from([12, 24]),
      mouthWaterbodyId: 0,
      pinned: true,
    };
    state.rivers.push(pinnedRiver);

    generateClimateAndHydrology(state);
    generateBiomes(state);

    expect(state.cells.tempMeanC[5]).toBe(42.5);
    expect(state.cells.precipMm[5]).toBe(1234.5);
    expect(state.cells.biomeId[6]).toBe(desertIdx);
    expect(state.rivers.some((r) => r.id === 999 && r.name === 'Pinned Custom River')).toBe(true);
  });
});

describe('lakes, rivers and coasts of an 8,000-cell continent', () => {
  const SEEDS = [2026, 42] as const;
  const continent = keyed((seed: number) =>
    wateredWorld(createWorldMeta(seed, { targetCellCount: 8000, template: 'continent' })),
  );

  it.each(SEEDS)('seed %i: there are at most 8 lakes (no swiss-cheese land) and between 18 and 95 rivers', (seed) => {
    const state = continent(seed);
    expect(state.waterbodies.filter((w) => w.kind !== 'ocean').length).toBeLessThanOrEqual(8);
    expect(state.rivers.length).toBeGreaterThanOrEqual(18);
    expect(state.rivers.length).toBeLessThanOrEqual(95);
  });

  it.each(SEEDS)('seed %i: every cell below sea level is part of the ocean (no pits below sea level inland)', (seed) => {
    const state = continent(seed);
    const inlandPits: number[] = [];
    for (let c = 0; c < state.mesh.cellCount; c++) {
      if (state.cells.elevationMeters[c]! < 0 && state.cells.waterbodyId[c] !== 0) inlandPits.push(c);
    }
    expect(inlandPits).toEqual([]);
  });

  it.each(SEEDS)('seed %i: every coast and lake outline is a closed ring of at least four points', (seed) => {
    const state = continent(seed);
    const lakeRings = state.waterbodies.filter((w) => w.kind !== 'ocean').flatMap((lake) => lake.polygonRings);
    expect(state.landmassPolygons.length).toBeGreaterThan(0);
    for (const ring of [...state.landmassPolygons, ...lakeRings]) {
      expect(ring.length).toBeGreaterThanOrEqual(4);
      expect(ring[0]).toEqual(ring[ring.length - 1]);
    }
  });
});

describe('biome speckles', () => {
  it('a lone cell of a different biome is absorbed by the forest round it, but a pinned cell and a high alpine peak are left alone', () => {
    const state = wateredWorld(createWorldMeta(505, { targetCellCount: 1500, template: 'continents' }));
    const { mesh } = state;

    // Three interior dry-land cells, each surrounded only by dry land, well apart from each other.
    let targetSpeckle = -1;
    let pinnedSpeckle = -1;
    let alpinePeak = -1;
    for (let c = 0; c < mesh.cellCount; c++) {
      if (state.cells.elevationMeters[c]! < 50 || state.cells.waterbodyId[c] !== -1) continue;
      const s = mesh.cellNeighborOffsets[c]!;
      const e = mesh.cellNeighborOffsets[c + 1]!;
      if (e - s < 4) continue;
      let allDry = true;
      for (let i = s; i < e; i++) {
        const nb = mesh.cellNeighborIds[i]!;
        if (state.cells.elevationMeters[nb]! < 50 || state.cells.waterbodyId[nb] !== -1) {
          allDry = false;
          break;
        }
      }
      if (!allDry) continue;
      if (targetSpeckle === -1) {
        targetSpeckle = c;
      } else if (
        pinnedSpeckle === -1 &&
        Math.hypot(mesh.cellLon[c]! - mesh.cellLon[targetSpeckle]!, mesh.cellLat[c]! - mesh.cellLat[targetSpeckle]!) > 5
      ) {
        pinnedSpeckle = c;
      } else if (
        alpinePeak === -1 &&
        pinnedSpeckle !== -1 &&
        Math.hypot(mesh.cellLon[c]! - mesh.cellLon[targetSpeckle]!, mesh.cellLat[c]! - mesh.cellLat[targetSpeckle]!) > 5 &&
        Math.hypot(mesh.cellLon[c]! - mesh.cellLon[pinnedSpeckle]!, mesh.cellLat[c]! - mesh.cellLat[pinnedSpeckle]!) > 5
      ) {
        alpinePeak = c;
        break;
      }
    }
    expect(targetSpeckle).toBeGreaterThanOrEqual(0);
    expect(pinnedSpeckle).toBeGreaterThanOrEqual(0);
    expect(alpinePeak).toBeGreaterThanOrEqual(0);

    const setClusterToForest = (center: number) => {
      state.cells.elevationMeters[center] = 200;
      state.cells.tempMeanC[center] = 11;
      state.cells.precipMm[center] = 1050;
      state.cells.runoffFlux[center] = 2;
      const s = mesh.cellNeighborOffsets[center]!;
      const e = mesh.cellNeighborOffsets[center + 1]!;
      for (let i = s; i < e; i++) {
        const nb = mesh.cellNeighborIds[i]!;
        state.cells.elevationMeters[nb] = 200;
        state.cells.tempMeanC[nb] = 11;
        state.cells.precipMm[nb] = 1050;
        state.cells.runoffFlux[nb] = 2;
        const s2 = mesh.cellNeighborOffsets[nb]!;
        const e2 = mesh.cellNeighborOffsets[nb + 1]!;
        for (let j = s2; j < e2; j++) {
          const nb2 = mesh.cellNeighborIds[j]!;
          if (state.cells.elevationMeters[nb2]! >= 0 && state.cells.waterbodyId[nb2] === -1) {
            state.cells.elevationMeters[nb2] = 200;
            state.cells.tempMeanC[nb2] = 11;
            state.cells.precipMm[nb2] = 1050;
            state.cells.runoffFlux[nb2] = 2;
          }
        }
      }
    };

    setClusterToForest(targetSpeckle);
    setClusterToForest(pinnedSpeckle);
    setClusterToForest(alpinePeak);

    // One dry cell (14 °C, 200 mm) inside forest.
    state.cells.tempMeanC[targetSpeckle] = 14;
    state.cells.precipMm[targetSpeckle] = 200;

    // One cell pinned as savanna inside forest.
    const savannaIdx = BIOMES.indexOf('savanna');
    state.cells.biomeId[pinnedSpeckle] = savannaIdx;
    state.cells.pinnedMask[pinnedSpeckle] = (state.cells.pinnedMask[pinnedSpeckle] ?? 0) | PIN_BIOME;

    // One cold peak at 2,900 m among forested foothills.
    state.cells.elevationMeters[alpinePeak] = 2900;
    state.cells.tempMeanC[alpinePeak] = 1;
    state.cells.precipMm[alpinePeak] = 900;

    generateBiomes(state);

    expect(BIOMES[state.cells.biomeId[targetSpeckle]!]).toBe('temperate-deciduous-forest');
    expect(BIOMES[state.cells.biomeId[pinnedSpeckle]!]).toBe('savanna');
    expect(BIOMES[state.cells.biomeId[alpinePeak]!]).toBe('alpine');
  });

  it('no patch of fewer than four cells of one biome is left stranded among other land biomes, high ice and alpine summits excepted', () => {
    const state = biomedWorld(createWorldMeta(2026, { targetCellCount: 3500, template: 'continents' }));
    const { mesh } = state;
    const visited = new Uint8Array(mesh.cellCount);
    let strandedMicroSpecks = 0;
    for (let c = 0; c < mesh.cellCount; c++) {
      if (visited[c] || !isDryLand(state, c)) continue;
      const bId = state.cells.biomeId[c]!;
      const patch = [c];
      visited[c] = 1;
      let head = 0;
      let touchesOtherLandBiome = false;
      let minElev = Infinity;
      while (head < patch.length) {
        const cur = patch[head++]!;
        if (state.cells.elevationMeters[cur]! < minElev) minElev = state.cells.elevationMeters[cur]!;
        const s = mesh.cellNeighborOffsets[cur]!;
        const e = mesh.cellNeighborOffsets[cur + 1]!;
        for (let i = s; i < e; i++) {
          const nb = mesh.cellNeighborIds[i]!;
          if (!isDryLand(state, nb)) continue;
          if (state.cells.biomeId[nb] !== bId) {
            touchesOtherLandBiome = true;
          } else if (!visited[nb]) {
            visited[nb] = 1;
            patch.push(nb);
          }
        }
      }
      const bName = BIOMES[bId]!;
      const isHighSummit = (bName === 'ice' || bName === 'alpine') && minElev > 2500;
      if (patch.length < 4 && touchesOtherLandBiome && !isHighSummit) strandedMicroSpecks++;
    }
    expect(strandedMicroSpecks).toBe(0);
  });
});

describe('rivers stay on land', () => {
  // Seed 101 has a deep basin dug into its interior before the rivers are made, so that a river
  // ending at a lake shore is always among those checked.
  const CASES = [
    { seed: 2026, digLakeBasin: false },
    { seed: 42, digLakeBasin: false },
    { seed: 101, digLakeBasin: true },
  ] as const;
  const riverWorld = keyed((seed: number) => {
    const meta = createWorldMeta(seed, { targetCellCount: 4000, template: 'continents' });
    const state = emptyWorld(meta);
    const { mesh } = state;
    generateTopology(state);
    if (CASES.find((c) => c.seed === seed)!.digLakeBasin) {
      const { minLon, minLat, maxLon, maxLat } = meta.bounds;
      const midLon = (minLon + maxLon) * 0.5;
      const midLat = (minLat + maxLat) * 0.5;
      let center = 0;
      let bestD = Infinity;
      for (let c = 0; c < mesh.cellCount; c++) {
        if (state.cells.elevationMeters[c]! > 220) {
          let allInterior = true;
          const ns = mesh.cellNeighborOffsets[c]!;
          const ne = mesh.cellNeighborOffsets[c + 1]!;
          for (let i = ns; i < ne && allInterior; i++) {
            const nb = mesh.cellNeighborIds[i]!;
            if (state.cells.elevationMeters[nb]! <= 120) {
              allInterior = false;
              break;
            }
            const ns2 = mesh.cellNeighborOffsets[nb]!;
            const ne2 = mesh.cellNeighborOffsets[nb + 1]!;
            for (let j = ns2; j < ne2; j++) {
              if (state.cells.elevationMeters[mesh.cellNeighborIds[j]!]! <= 80) {
                allInterior = false;
                break;
              }
            }
          }
          if (!allInterior) continue;
          const d = (mesh.cellLon[c]! - midLon) ** 2 + (mesh.cellLat[c]! - midLat) ** 2;
          if (d < bestD) {
            bestD = d;
            center = c;
          }
        }
      }
      state.cells.elevationMeters[center] = 25;
      const s = mesh.cellNeighborOffsets[center]!;
      const e = mesh.cellNeighborOffsets[center + 1]!;
      for (let i = s; i < e; i++) {
        const nb = mesh.cellNeighborIds[i]!;
        if (state.cells.elevationMeters[nb]! > 100) state.cells.elevationMeters[nb] = 30;
      }
    }
    generateClimateAndHydrology(state);
    return state;
  });

  it('the basin dug into seed 101 fills as a lake', () => {
    expect(riverWorld(101).waterbodies.filter((w) => w.kind !== 'ocean').length).toBeGreaterThanOrEqual(1);
  });

  it.each(CASES)('seed $seed: every point of every river except its mouth lies on dry land, never in a lake or the sea', ({ seed }) => {
    const state = riverWorld(seed);
    const inWater: string[] = [];
    for (const river of state.rivers) {
      const vCount = river.coordinates.length / 2;
      for (let vi = 0; vi < vCount - 1; vi++) {
        const cid = nearestCell(state, river.coordinates[vi * 2]!, river.coordinates[vi * 2 + 1]!);
        if (!isDryLand(state, cid)) inWater.push(`river ${river.id} point ${vi} of ${vCount}`);
      }
    }
    expect(inWater).toEqual([]);
  });

  it.each(CASES)('seed $seed: rivers are drawn as curves: at least five points each and twenty on the longest, with a discharge for every point', ({ seed }) => {
    const state = riverWorld(seed);
    let longest = 0;
    for (const river of state.rivers) {
      const vCount = river.coordinates.length / 2;
      longest = Math.max(longest, vCount);
      expect(vCount, `river ${river.id}`).toBeGreaterThanOrEqual(5);
      expect(river.dischargeAtVertex.length, `river ${river.id}`).toBe(vCount);
    }
    expect(longest).toBeGreaterThanOrEqual(20);
  });
});

describe('river shapes', () => {
  // Seed 303 has all its land flattened to 85 m before the rivers are made: the hardest case for
  // rivers on a plain, where nothing but the fill order decides which way water runs.
  const CASES = [
    { seed: 2026, flattenLand: false },
    { seed: 42, flattenLand: false },
    { seed: 303, flattenLand: true },
  ] as const;
  const riverWorld = keyed((seed: number) => {
    const state = emptyWorld(createWorldMeta(seed, { targetCellCount: 4000, template: 'continents' }));
    generateTopology(state);
    if (CASES.find((c) => c.seed === seed)!.flattenLand) {
      for (let c = 0; c < state.mesh.cellCount; c++) {
        if (state.cells.elevationMeters[c]! > 0) state.cells.elevationMeters[c] = 85;
      }
    }
    generateClimateAndHydrology(state);
    return state;
  });

  const segmentsProperlyIntersect = (
    ax: number,
    ay: number,
    bx: number,
    by: number,
    cx: number,
    cy: number,
    dx: number,
    dy: number,
  ): boolean => {
    const cross = (ux: number, uy: number, vx: number, vy: number) => ux * vy - uy * vx;
    const d1 = cross(bx - ax, by - ay, cx - ax, cy - ay);
    const d2 = cross(bx - ax, by - ay, dx - ax, dy - ay);
    const d3 = cross(dx - cx, dy - cy, ax - cx, ay - cy);
    const d4 = cross(dx - cx, dy - cy, bx - cx, by - cy);
    return ((d1 > 1e-10 && d2 < -1e-10) || (d1 < -1e-10 && d2 > 1e-10)) &&
      ((d3 > 1e-10 && d4 < -1e-10) || (d3 < -1e-10 && d4 > 1e-10));
  };

  it.each(CASES)('seed $seed: no river crosses itself', ({ seed }) => {
    const state = riverWorld(seed);
    expect(state.rivers.length).toBeGreaterThan(5);
    const crossings: string[] = [];
    for (const river of state.rivers) {
      const xy = river.coordinates;
      const vCount = xy.length / 2;
      for (let i = 0; i < vCount - 1; i++) {
        for (let j = i + 2; j < vCount - 1; j++) {
          if (
            segmentsProperlyIntersect(
              xy[i * 2]!, xy[i * 2 + 1]!, xy[(i + 1) * 2]!, xy[(i + 1) * 2 + 1]!,
              xy[j * 2]!, xy[j * 2 + 1]!, xy[(j + 1) * 2]!, xy[(j + 1) * 2 + 1]!,
            )
          ) {
            crossings.push(`river ${river.id} segment ${i} crosses segment ${j}`);
          }
        }
      }
    }
    expect(crossings).toEqual([]);
  });

  it.each(CASES)('seed $seed: no river doubles back on itself at a point', ({ seed }) => {
    const state = riverWorld(seed);
    for (const river of state.rivers) {
      const xy = river.coordinates;
      const vCount = xy.length / 2;
      for (let i = 1; i < vCount - 1; i++) {
        const ux = xy[i * 2]! - xy[(i - 1) * 2]!;
        const uy = xy[i * 2 + 1]! - xy[(i - 1) * 2 + 1]!;
        const vx = xy[(i + 1) * 2]! - xy[i * 2]!;
        const vy = xy[(i + 1) * 2 + 1]! - xy[i * 2 + 1]!;
        const lu = Math.hypot(ux, uy);
        const lv = Math.hypot(vx, vy);
        if (lu > 1e-6 && lv > 1e-6) {
          expect((ux * vx + uy * vy) / (lu * lv), `river ${river.id} point ${i}`).toBeGreaterThan(-0.85);
        }
      }
    }
  });

  it.each(CASES)('seed $seed: no long river (35 points or more) is a flat east-west line', ({ seed }) => {
    const state = riverWorld(seed);
    for (const river of state.rivers) {
      const vCount = river.coordinates.length / 2;
      if (vCount < 35) continue;
      let minLat = Infinity;
      let maxLat = -Infinity;
      for (let i = 0; i < vCount; i++) {
        const lat = river.coordinates[i * 2 + 1]!;
        if (lat < minLat) minLat = lat;
        if (lat > maxLat) maxLat = lat;
      }
      expect(maxLat - minLat, `river ${river.id}`).toBeGreaterThan(0.03);
    }
  });

  it('on a dead-flat plain (seed 303) rivers run in every direction, not in east-west rows', () => {
    const state = riverWorld(303);
    let sumNorthSouthShare = 0;
    for (const river of state.rivers) {
      const nPts = river.coordinates.length / 2;
      const dx = Math.abs(river.coordinates[(nPts - 1) * 2]! - river.coordinates[0]!);
      const dy = Math.abs(river.coordinates[(nPts - 1) * 2 + 1]! - river.coordinates[1]!);
      sumNorthSouthShare += dy / Math.max(1e-6, Math.hypot(dx, dy));
    }
    expect(sumNorthSouthShare / state.rivers.length).toBeGreaterThan(0.25);
  });
});

describe('temperature offset and cold climate bands', () => {
  it('two worlds on the same terrain whose temperature offsets differ by 10 °C differ by 10 °C at a cell', () => {
    const cold = emptyWorld(createWorldMeta(808, { targetCellCount: 1500, temperatureOffsetC: -4 }));
    const warm: WorldState = {
      ...cold,
      meta: createWorldMeta(808, { targetCellCount: 1500, temperatureOffsetC: 6 }),
      cells: createEmptyWorldCells(cold.mesh.cellCount),
    };
    generateTopology(cold);
    warm.cells.elevationMeters.set(cold.cells.elevationMeters);
    generateClimate(cold);
    generateClimate(warm);
    expect(warm.cells.tempMeanC[20]! - cold.cells.tempMeanC[20]!).toBeCloseTo(10, 2);
  });

  it.each(['subarctic', 'polar'] as const)('a %s world has land below freezing and more than 50 cells of tundra, ice or alpine', (band) => {
    const state = biomedWorld(createWorldMeta(2026, { targetCellCount: 2500, template: 'continents', climateBand: band }));
    let minTemp = Infinity;
    let coldBiomes = 0;
    for (let c = 0; c < state.mesh.cellCount; c++) {
      if (!isDryLand(state, c)) continue;
      if (state.cells.tempMeanC[c]! < minTemp) minTemp = state.cells.tempMeanC[c]!;
      const b = BIOMES[state.cells.biomeId[c]!]!;
      if (b === 'tundra' || b === 'ice' || b === 'alpine') coldBiomes++;
    }
    expect(minTemp).toBeLessThan(0);
    expect(coldBiomes).toBeGreaterThan(50);
  });
});

describe('deserts', () => {
  it.each([
    { template: 'old-world', band: 'subtropical', cells: 8000, maxDesert: 0.25 },
    { template: 'old-world', band: 'subtropical-south', cells: 4000, maxDesert: 0.25 },
    { template: 'old-world', band: 'tropical', cells: 4000, maxDesert: 0.14 },
    { template: 'old-world', band: 'equatorial', cells: 4000, maxDesert: 0.05 },
    { template: 'continents', band: 'subtropical', cells: 4000, maxDesert: 0.22 },
    { template: 'continents', band: 'equatorial', cells: 4000, maxDesert: 0.04 },
  ] as const)(
    'a $band $template world of $cells cells is at most $maxDesert desert and more than 55% grassland, scrub, savanna or forest',
    ({ template, band, cells, maxDesert }) => {
      const state = biomedWorld(createWorldMeta(2026, { targetCellCount: cells, template, climateBand: band }));
      let dryLand = 0;
      let desertCount = 0;
      let vegetatedCount = 0;
      for (let c = 0; c < state.mesh.cellCount; c++) {
        if (!isDryLand(state, c)) continue;
        dryLand++;
        const b = BIOMES[state.cells.biomeId[c]!]!;
        if (b === 'desert') desertCount++;
        if (
          b === 'temperate-grassland' ||
          b === 'mediterranean-scrub' ||
          b === 'temperate-deciduous-forest' ||
          b === 'savanna' ||
          b === 'tropical-seasonal-forest' ||
          b === 'tropical-rainforest'
        ) {
          vegetatedCount++;
        }
      }
      expect(dryLand).toBeGreaterThan(0);
      expect(desertCount / dryLand).toBeLessThanOrEqual(maxDesert);
      expect(vegetatedCount / dryLand).toBeGreaterThan(0.55);
    },
  );

  it('the Taklamakan basin, walled off from the rain, has more than 150 cells of desert', () => {
    const state = biomedWorld(createWorldMeta(2026, { targetCellCount: 4000, template: 'taklamakan', climateBand: 'temperate' }));
    let desert = 0;
    for (let c = 0; c < state.mesh.cellCount; c++) {
      if (isDryLand(state, c) && BIOMES[state.cells.biomeId[c]!] === 'desert') desert++;
    }
    expect(desert).toBeGreaterThan(150);
  });
});
