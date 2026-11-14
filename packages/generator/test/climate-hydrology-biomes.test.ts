import { describe, expect, it } from 'vitest';
import {
  BIOMES,
  createEmptyWorldCells,
  createWorldMeta,
  PIN_BIOME,
  PIN_CLIMATE,
  type River,
  type WorldState,
} from '@fantasy-maps/core';
import {
  buildMesh,
  classifyWhittakerBiome,
  generateBiomes,
  generateClimate,
  generateClimateAndHydrology,
  generateHydrology,
  generateTopology,
} from '../src/index.js';

describe('Stage 2 Climate/Hydrology & Stage 3 Biomes', () => {
  it('computes realistic latitude/elevation climate, monotonic rivers, coastlines, and biomes', () => {
    const meta = createWorldMeta(101, {
      targetCellCount: 3000,
      template: 'continent',
      bounds: { minLon: -12, minLat: 20, maxLon: 18, maxLat: 62 },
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
    generateClimateAndHydrology(state);
    generateBiomes(state);

    // Latitude gradient check: southern low-elevation cells warmer than northern low-elevation cells
    let southTempSum = 0, southCount = 0;
    let northTempSum = 0, northCount = 0;
    for (let c = 0; c < mesh.cellCount; c++) {
      const elev = state.cells.elevationMeters[c]!;
      if (elev > 0 && elev < 500) {
        if (mesh.cellLat[c]! < 32) {
          southTempSum += state.cells.tempMeanC[c]!;
          southCount++;
        } else if (mesh.cellLat[c]! > 50) {
          northTempSum += state.cells.tempMeanC[c]!;
          northCount++;
        }
      }
    }
    if (southCount > 0 && northCount > 0) {
      expect(southTempSum / southCount).toBeGreaterThan(northTempSum / northCount);
    }

    expect(state.rivers.length).toBeGreaterThan(3);
    expect(state.landmassPolygons.length).toBeGreaterThan(0);

    // River discharge increases or stays equal downstream from source to mouth
    for (const river of state.rivers) {
      expect(river.coordinates.length).toBeGreaterThanOrEqual(4);
      for (let i = 1; i < river.dischargeAtVertex.length; i++) {
        expect(river.dischargeAtVertex[i]!).toBeGreaterThanOrEqual(river.dischargeAtVertex[i - 1]!);
      }
    }

    // Biomes valid and land cells never get 'ocean'
    const seenLandBiomes = new Set<string>();
    for (let c = 0; c < mesh.cellCount; c++) {
      const b = BIOMES[state.cells.biomeId[c]!]!;
      expect(b).toBeDefined();
      if (state.cells.elevationMeters[c]! >= 0 && state.cells.waterbodyId[c] === -1) {
        expect(b).not.toBe('ocean');
        seenLandBiomes.add(b);
      }
    }
    expect(seenLandBiomes.size).toBeGreaterThanOrEqual(3);
  });

  it('classifies Whittaker biomes across elevation, lake, polar, temperate, and tropical regimes', () => {
    expect(BIOMES[classifyWhittakerBiome(15, 800, -100, 0, false)]).toBe('ocean');
    expect(BIOMES[classifyWhittakerBiome(15, 800, 120, 10, true)]).toBe('lake');
    expect(BIOMES[classifyWhittakerBiome(-10, 400, 300, 1, false)]).toBe('ice');
    expect(BIOMES[classifyWhittakerBiome(1, 700, 3000, 2, false)]).toBe('alpine');
    expect(BIOMES[classifyWhittakerBiome(-2, 400, 200, 2, false)]).toBe('tundra');
    expect(BIOMES[classifyWhittakerBiome(12, 900, 80, 50, false)]).toBe('wetland');
    expect(BIOMES[classifyWhittakerBiome(4, 250, 300, 1, false)]).toBe('temperate-grassland');
    expect(BIOMES[classifyWhittakerBiome(4, 600, 300, 1, false)]).toBe('boreal-forest');
    expect(BIOMES[classifyWhittakerBiome(14, 200, 300, 1, false)]).toBe('desert');
    expect(BIOMES[classifyWhittakerBiome(15, 650, 300, 1, false)]).toBe('mediterranean-scrub');
    expect(BIOMES[classifyWhittakerBiome(11, 2000, 300, 5, false)]).toBe('temperate-rainforest');
    expect(BIOMES[classifyWhittakerBiome(11, 950, 300, 5, false)]).toBe('temperate-deciduous-forest');
    expect(BIOMES[classifyWhittakerBiome(24, 200, 200, 1, false)]).toBe('desert');
    expect(BIOMES[classifyWhittakerBiome(24, 600, 200, 2, false)]).toBe('savanna');
    expect(BIOMES[classifyWhittakerBiome(24, 1400, 200, 5, false)]).toBe('tropical-seasonal-forest');
    expect(BIOMES[classifyWhittakerBiome(26, 2400, 100, 10, false)]).toBe('tropical-rainforest');
  });

  it('preserves PIN_CLIMATE, PIN_BIOME, and pinned rivers while remaining deterministic', () => {
    const makeState = (): WorldState => {
      const meta = createWorldMeta(202, { targetCellCount: 1500, template: 'continent' });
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
    };

    const s1 = makeState();
    const s2 = makeState();
    generateTopology(s1);
    generateTopology(s2);

    generateClimate(s1);
    generateClimate(s2);
    generateHydrology(s1);
    generateHydrology(s2);
    generateBiomes(s1);
    generateBiomes(s2);

    expect(Array.from(s1.cells.tempMeanC)).toEqual(Array.from(s2.cells.tempMeanC));
    expect(Array.from(s1.cells.precipMm)).toEqual(Array.from(s2.cells.precipMm));
    expect(Array.from(s1.cells.biomeId)).toEqual(Array.from(s2.cells.biomeId));
    expect(s1.rivers.map((r) => r.name)).toEqual(s2.rivers.map((r) => r.name));

    // Verify pins are respected
    s1.cells.tempMeanC[5] = 42.5;
    s1.cells.precipMm[5] = 1234.5;
    s1.cells.pinnedMask[5] = s1.cells.pinnedMask[5]! | PIN_CLIMATE;

    const desertIdx = BIOMES.indexOf('desert');
    s1.cells.biomeId[6] = desertIdx;
    s1.cells.pinnedMask[6] = s1.cells.pinnedMask[6]! | PIN_BIOME;

    const pinnedRiver: River = {
      id: 999,
      name: 'Pinned Custom River',
      coordinates: Float32Array.from([0, 45, 0.5, 45.5]),
      dischargeAtVertex: Float32Array.from([12, 24]),
      mouthWaterbodyId: 0,
      pinned: true,
    };
    s1.rivers.push(pinnedRiver);

    generateClimateAndHydrology(s1);
    generateBiomes(s1);

    expect(s1.cells.tempMeanC[5]).toBe(42.5);
    expect(s1.cells.precipMm[5]).toBe(1234.5);
    expect(s1.cells.biomeId[6]).toBe(desertIdx);
    expect(s1.rivers.some((r) => r.id === 999 && r.name === 'Pinned Custom River')).toBe(true);
  });

  it('prevents swiss-cheese lakes (<= 8 lakes) and produces realistic river counts on continents', () => {
    for (const seed of [2026, 42]) {
      const meta = createWorldMeta(seed, { targetCellCount: 8000, template: 'continent' });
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
      generateClimateAndHydrology(state);

      const lakes = state.waterbodies.filter((w) => w.kind !== 'ocean');
      expect(lakes.length).toBeLessThanOrEqual(8);

      // Reasonable dendritic river count on an 8,000-cell continent (not ~388!)
      expect(state.rivers.length).toBeGreaterThanOrEqual(18);
      expect(state.rivers.length).toBeLessThanOrEqual(95);

      // Every negative-elevation cell is ocean (waterbodyId === 0), no disconnected inland ocean pits
      for (let c = 0; c < mesh.cellCount; c++) {
        if (state.cells.elevationMeters[c]! < 0) {
          expect(state.cells.waterbodyId[c]).toBe(0);
        }
      }

      // Closed smooth contour rings
      for (const ring of state.landmassPolygons) {
        expect(ring.length).toBeGreaterThanOrEqual(4);
        expect(ring[0]).toEqual(ring[ring.length - 1]);
      }
      for (const lake of lakes) {
        for (const ring of lake.polygonRings) {
          expect(ring.length).toBeGreaterThanOrEqual(4);
          expect(ring[0]).toEqual(ring[ring.length - 1]);
        }
      }
    }
  });

  it('despikes isolated 1-cell non-pinned biome speckles while preserving PIN_BIOME and alpine peaks', () => {
    const meta = createWorldMeta(505, { targetCellCount: 1500, template: 'continents' });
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
    generateClimateAndHydrology(state);

    // Find an interior dry-land cell surrounded exclusively by dry-land neighbors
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

    // Make targetSpeckle a single-cell dry desert anomaly (temp=14, precip=200) inside forest
    state.cells.tempMeanC[targetSpeckle] = 14;
    state.cells.precipMm[targetSpeckle] = 200;

    // Make pinnedSpeckle a pinned savanna cell inside forest
    const savannaIdx = BIOMES.indexOf('savanna');
    state.cells.biomeId[pinnedSpeckle] = savannaIdx;
    state.cells.pinnedMask[pinnedSpeckle] |= PIN_BIOME;

    // Make alpinePeak > 2500m and cold so Whittaker classifies it as alpine despite forest foothills
    state.cells.elevationMeters[alpinePeak] = 2900;
    state.cells.tempMeanC[alpinePeak] = 1;
    state.cells.precipMm[alpinePeak] = 900;

    generateBiomes(state);

    const deciduousIdx = BIOMES.indexOf('temperate-deciduous-forest');
    const alpineIdx = BIOMES.indexOf('alpine');
    expect(state.cells.biomeId[targetSpeckle]).toBe(deciduousIdx);
    expect(state.cells.biomeId[pinnedSpeckle]).toBe(savannaIdx);
    expect(state.cells.biomeId[alpinePeak]).toBe(alpineIdx);
  });

  it('never generates or routes river interior vertices inside lakes or ocean and produces smooth spline density', () => {
    const nearestCell = (state: WorldState, lon: number, lat: number): number => {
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
    };

    for (const seed of [2026, 42, 101]) {
      const meta = createWorldMeta(seed, { targetCellCount: 4000, template: 'continents' });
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

      // Carve a guaranteed deep interior lake basin on seed 101 so lake-shoreline termination is always exercised
      if (seed === 101) {
        const { minLon, minLat, maxLon, maxLat } = meta.bounds;
        const midLon = (minLon + maxLon) * 0.5;
        const midLat = (minLat + maxLat) * 0.5;
        let center = 0;
        let bestD = Infinity;
        for (let c = 0; c < mesh.cellCount; c++) {
          if (state.cells.elevationMeters[c]! > 220) {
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
          if (state.cells.elevationMeters[nb]! > 100) {
            state.cells.elevationMeters[nb] = 30;
          }
        }
      }

      generateClimateAndHydrology(state);

      if (seed === 101) {
        expect(state.waterbodies.filter((w) => w.kind !== 'ocean').length).toBeGreaterThanOrEqual(1);
      }

      let maxRiverVerts = 0;
      for (const river of state.rivers) {
        const vCount = river.coordinates.length / 2;
        if (vCount > maxRiverVerts) maxRiverVerts = vCount;
        expect(vCount).toBeGreaterThanOrEqual(5);
        expect(river.dischargeAtVertex.length).toBe(vCount);
        for (let vi = 1; vi < vCount; vi++) {
          expect(river.dischargeAtVertex[vi]!).toBeGreaterThanOrEqual(river.dischargeAtVertex[vi - 1]!);
        }
        // Every vertex from source (0) through penultimate vertex (vCount - 2) must sit strictly on dry land
        for (let vi = 0; vi < vCount - 1; vi++) {
          const lon = river.coordinates[vi * 2]!;
          const lat = river.coordinates[vi * 2 + 1]!;
          const cid = nearestCell(state, lon, lat);
          expect(state.cells.waterbodyId[cid]).toBe(-1);
          expect(state.cells.elevationMeters[cid]!).toBeGreaterThanOrEqual(0);
        }
      }
      expect(maxRiverVerts).toBeGreaterThanOrEqual(20);
    }
  });
});
