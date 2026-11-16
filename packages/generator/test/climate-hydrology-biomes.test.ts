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
      cultures: [],
      religions: [],
      namebases: [],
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
    expect(BIOMES[classifyWhittakerBiome(14, 110, 300, 1, false)]).toBe('desert');
    expect(BIOMES[classifyWhittakerBiome(13.3, 234, 300, 1, false)]).toBe('temperate-grassland');
    expect(BIOMES[classifyWhittakerBiome(15, 650, 300, 1, false)]).toBe('mediterranean-scrub');
    expect(BIOMES[classifyWhittakerBiome(11, 2000, 300, 5, false)]).toBe('temperate-rainforest');
    expect(BIOMES[classifyWhittakerBiome(11, 950, 300, 5, false)]).toBe('temperate-deciduous-forest');
    expect(BIOMES[classifyWhittakerBiome(24, 150, 200, 1, false)]).toBe('desert');
    expect(BIOMES[classifyWhittakerBiome(24, 280, 200, 1, false)]).toBe('savanna');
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
        cultures: [],
        religions: [],
        namebases: [],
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
        cultures: [],
        religions: [],
        namebases: [],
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
      cultures: [],
      religions: [],
      namebases: [],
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
        cultures: [],
        religions: [],
        namebases: [],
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

  it('produces self-intersection-free, non-looping, non-horizontal river polylines', () => {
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

    for (const seed of [2026, 42, 303]) {
      const meta = createWorldMeta(seed, { targetCellCount: 4000, template: 'continents' });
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

      // Flatten a broad alluvial corridor to stress-test flat-plain tie-breaking & Barnes Two-Queue Priority-Flood
      if (seed === 303) {
        for (let c = 0; c < mesh.cellCount; c++) {
          if (state.cells.elevationMeters[c]! > 0) {
            state.cells.elevationMeters[c] = 85;
          }
        }
      }

      generateClimateAndHydrology(state);
      expect(state.rivers.length).toBeGreaterThan(5);

      for (const river of state.rivers) {
        const vCount = river.coordinates.length / 2;
        // 1. Zero 360° self-intersections
        for (let i = 0; i < vCount - 1; i++) {
          const ax = river.coordinates[i * 2]!;
          const ay = river.coordinates[i * 2 + 1]!;
          const bx = river.coordinates[(i + 1) * 2]!;
          const by = river.coordinates[(i + 1) * 2 + 1]!;
          for (let j = i + 2; j < vCount - 1; j++) {
            const cx = river.coordinates[j * 2]!;
            const cy = river.coordinates[j * 2 + 1]!;
            const dx = river.coordinates[(j + 1) * 2]!;
            const dy = river.coordinates[(j + 1) * 2 + 1]!;
            expect(
              segmentsProperlyIntersect(ax, ay, bx, by, cx, cy, dx, dy),
              `river ${river.id} self-intersects at seg ${i} vs ${j}`,
            ).toBe(false);
          }
        }

        // 2. Zero backward 180° folds & non-horizontal flow on multi-cell rivers
        for (let i = 1; i < vCount - 1; i++) {
          const ux = river.coordinates[i * 2]! - river.coordinates[(i - 1) * 2]!;
          const uy = river.coordinates[i * 2 + 1]! - river.coordinates[(i - 1) * 2 + 1]!;
          const vx = river.coordinates[(i + 1) * 2]! - river.coordinates[i * 2]!;
          const vy = river.coordinates[(i + 1) * 2 + 1]! - river.coordinates[i * 2 + 1]!;
          const lu = Math.hypot(ux, uy);
          const lv = Math.hypot(vx, vy);
          if (lu > 1e-6 && lv > 1e-6) {
            const dot = (ux * vx + uy * vy) / (lu * lv);
            expect(dot).toBeGreaterThan(-0.85);
          }
        }

        if (vCount >= 35) {
          let minLat = Infinity;
          let maxLat = -Infinity;
          for (let i = 0; i < vCount; i++) {
            const lat = river.coordinates[i * 2 + 1]!;
            if (lat < minLat) minLat = lat;
            if (lat > maxLat) maxLat = lat;
          }
          expect(maxLat - minLat).toBeGreaterThan(0.03);
        }
      }

      // Verify flat-plain rivers flow organically across directions rather than scanline-horizontally
      if (seed === 303) {
        let sumVertShare = 0;
        for (const river of state.rivers) {
          const nPts = river.coordinates.length / 2;
          const dx = Math.abs(river.coordinates[(nPts - 1) * 2]! - river.coordinates[0]!);
          const dy = Math.abs(river.coordinates[(nPts - 1) * 2 + 1]! - river.coordinates[1]!);
          sumVertShare += dy / Math.max(1e-6, Math.hypot(dx, dy));
        }
        expect(sumVertShare / state.rivers.length).toBeGreaterThan(0.25);
      }
    }
  });

  it('applies temperatureOffsetC, subarctic/polar/summit sub-zero climate, treeline Whittaker biomes, and <4-cell speck absorption', () => {
    // 1. temperatureOffsetC shifts unpinned temperatures accurately
    const metaCold = createWorldMeta(808, { targetCellCount: 1500, temperatureOffsetC: -4 });
    const metaWarm = createWorldMeta(808, { targetCellCount: 1500, temperatureOffsetC: 6 });
    const mesh = buildMesh(metaCold);
    const sCold: WorldState = {
      meta: metaCold,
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
    const sWarm: WorldState = {
      meta: metaWarm,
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
    generateTopology(sCold);
    sWarm.cells.elevationMeters.set(sCold.cells.elevationMeters);
    generateClimate(sCold);
    generateClimate(sWarm);
    expect(sWarm.cells.tempMeanC[20]! - sCold.cells.tempMeanC[20]!).toBeCloseTo(10, 2);

    // 2. Subarctic & Polar worlds reach sub-zero temperatures and generate tundra & ice
    for (const band of ['subarctic', 'polar'] as const) {
      const metaBand = createWorldMeta(2026, { targetCellCount: 2500, template: 'continents', climateBand: band });
      const meshBand = buildMesh(metaBand);
      const sBand: WorldState = {
        meta: metaBand,
        mesh: meshBand,
        cells: createEmptyWorldCells(meshBand.cellCount),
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
      generateTopology(sBand);
      generateClimateAndHydrology(sBand);
      generateBiomes(sBand);

      let minTemp = Infinity;
      let coldBiomes = 0;
      for (let c = 0; c < meshBand.cellCount; c++) {
        if (sBand.cells.elevationMeters[c]! < 0 || sBand.cells.waterbodyId[c] !== -1) continue;
        if (sBand.cells.tempMeanC[c]! < minTemp) minTemp = sBand.cells.tempMeanC[c]!;
        const b = BIOMES[sBand.cells.biomeId[c]!]!;
        if (b === 'tundra' || b === 'ice' || b === 'alpine') coldBiomes++;
      }
      expect(minTemp, `${band} minTemp`).toBeLessThan(0);
      expect(coldBiomes, `${band} tundra/ice/alpine cells`).toBeGreaterThan(50);
    }

    // 3. 2,000m+ mountains NEVER receive temperate-grassland or temperate-deciduous-forest
    for (const elev of [2000, 2400, 2900, 3400]) {
      for (const temp of [-10, -3, 1, 5, 9, 14, 20]) {
        for (const precip of [150, 450, 950, 1600]) {
          const b = BIOMES[classifyWhittakerBiome(temp, precip, elev, 2, false)]!;
          expect(b).not.toBe('temperate-grassland');
          expect(b).not.toBe('temperate-deciduous-forest');
        }
      }
    }
    expect(BIOMES[classifyWhittakerBiome(9, 700, 1450, 2, false)]).toBe('boreal-forest');
    expect(BIOMES[classifyWhittakerBiome(-2, 600, 3200, 1, false)]).toBe('ice');

    // 4. Dry-land biome micro-specks (< 4 cells, non-summit) are absorbed
    const metaWorld = createWorldMeta(2026, { targetCellCount: 3500, template: 'continents' });
    const meshWorld = buildMesh(metaWorld);
    const sWorld: WorldState = {
      meta: metaWorld,
      mesh: meshWorld,
      cells: createEmptyWorldCells(meshWorld.cellCount),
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
    generateTopology(sWorld);
    generateClimateAndHydrology(sWorld);
    generateBiomes(sWorld);

    const visited = new Uint8Array(meshWorld.cellCount);
    let strandedMicroSpecks = 0;
    for (let c = 0; c < meshWorld.cellCount; c++) {
      if (visited[c]) continue;
      if (sWorld.cells.elevationMeters[c]! < 0 || sWorld.cells.waterbodyId[c] !== -1) continue;
      const bId = sWorld.cells.biomeId[c]!;
      const comp: number[] = [];
      const bfs = [c];
      visited[c] = 1;
      let head = 0;
      let hasExternalDryLand = false;
      let minElev = Infinity;

      while (head < bfs.length) {
        const cur = bfs[head++]!;
        comp.push(cur);
        if (sWorld.cells.elevationMeters[cur]! < minElev) minElev = sWorld.cells.elevationMeters[cur]!;
        const s = meshWorld.cellNeighborOffsets[cur]!;
        const e = meshWorld.cellNeighborOffsets[cur + 1]!;
        for (let i = s; i < e; i++) {
          const nb = meshWorld.cellNeighborIds[i]!;
          if (sWorld.cells.elevationMeters[nb]! < 0 || sWorld.cells.waterbodyId[nb] !== -1) continue;
          if (sWorld.cells.biomeId[nb] === bId) {
            if (!visited[nb]) {
              visited[nb] = 1;
              bfs.push(nb);
            }
          } else {
            hasExternalDryLand = true;
          }
        }
      }

      const bName = BIOMES[bId]!;
      const isHighSummit = (bName === 'ice' || bName === 'alpine') && minElev > 2500;
      if (comp.length < 4 && hasExternalDryLand && !isHighSummit) {
        strandedMicroSpecks++;
      }
    }
    expect(strandedMicroSpecks).toBe(0);
  });

  it('prevents desert over-representation on subtropical, tropical, and equatorial Old World & Continents while keeping Taklamakan rain-shadow desert', () => {
    const cases = [
      { template: 'old-world' as const, band: 'subtropical' as const, cells: 8000, maxDesert: 0.25 },
      { template: 'old-world' as const, band: 'subtropical-south' as const, cells: 4000, maxDesert: 0.25 },
      { template: 'old-world' as const, band: 'tropical' as const, cells: 4000, maxDesert: 0.14 },
      { template: 'old-world' as const, band: 'equatorial' as const, cells: 4000, maxDesert: 0.05 },
      { template: 'continents' as const, band: 'subtropical' as const, cells: 4000, maxDesert: 0.22 },
      { template: 'continents' as const, band: 'equatorial' as const, cells: 4000, maxDesert: 0.04 },
    ];

    for (const { template, band, cells, maxDesert } of cases) {
      const meta = createWorldMeta(2026, {
        targetCellCount: cells,
        template,
        climateBand: band,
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
      generateClimateAndHydrology(state);
      generateBiomes(state);

      let dryLand = 0;
      let desertCount = 0;
      let vegetatedCount = 0;
      for (let c = 0; c < mesh.cellCount; c++) {
        if (state.cells.elevationMeters[c]! < 0 || state.cells.waterbodyId[c] !== -1) continue;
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

      const desertShare = desertCount / Math.max(1, dryLand);
      const vegShare = vegetatedCount / Math.max(1, dryLand);
      expect(
        desertShare,
        `${template} @ ${band} desertShare=${desertShare.toFixed(3)}`,
      ).toBeLessThanOrEqual(maxDesert);
      expect(
        vegShare,
        `${template} @ ${band} vegShare=${vegShare.toFixed(3)}`,
      ).toBeGreaterThan(0.55);
    }

    // Conversely, Taklamakan's enclosed rain-shadow basin MUST contain genuine interior desert
    const takMeta = createWorldMeta(2026, {
      targetCellCount: 4000,
      template: 'taklamakan',
      climateBand: 'temperate',
    });
    const takMesh = buildMesh(takMeta);
    const takState: WorldState = {
      meta: takMeta,
      mesh: takMesh,
      cells: createEmptyWorldCells(takMesh.cellCount),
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
    generateTopology(takState);
    generateClimateAndHydrology(takState);
    generateBiomes(takState);

    let takDesert = 0;
    for (let c = 0; c < takMesh.cellCount; c++) {
      if (takState.cells.elevationMeters[c]! >= 0 && takState.cells.waterbodyId[c] === -1) {
        if (BIOMES[takState.cells.biomeId[c]!] === 'desert') takDesert++;
      }
    }
    expect(takDesert).toBeGreaterThan(150);
  });
});
