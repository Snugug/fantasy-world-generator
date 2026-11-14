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
});
