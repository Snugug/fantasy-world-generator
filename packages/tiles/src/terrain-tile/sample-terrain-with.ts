// `exportTerrainCacheSnapshot`, `hydrateTerrainCache`, `sampleWorldTerrainAt`, `sampleTerrainWith`.
import {
  type CachedDelaunayTerrain,
  computeTerrainStamp,
  getCachedDelaunayTerrain,
  getCellKdIndex,
  terrainCache,
  type TerrainCacheSnapshot,
} from './get-cached-delaunay-terrain.js';
import {
  buildVolcanoReliefField,
  evaluateVolcanicReliefAtLonLat,
  findSurfaceTriangle,
  type GroundField,
  siteStartTriangles,
  smoothGroundElevation,
  surfaceElevationInTriangle,
  type WorldState,
} from '@fantasy-maps/core';
import { Delaunay } from 'd3-delaunay';
import type KDBush from 'kdbush';

/** Exports the precomputed terrain arrays so worker-pool peers can skip ghost Shepard & gradient setup. */
export function exportTerrainCacheSnapshot(state: WorldState): TerrainCacheSnapshot {
  const kd = getCellKdIndex(state);
  const terrain = getCachedDelaunayTerrain(state, kd);
  return {
    stamp: computeTerrainStamp(state),
    realCellCount: terrain.realCellCount,
    totalSiteCount: terrain.totalSiteCount,
    pts: terrain.pts,
    elev: terrain.elev,
    baseElev: terrain.baseElev,
    precip: terrain.precip,
    temp: terrain.temp,
    gradLon: terrain.gradLon,
    gradLat: terrain.gradLat,
    reach: terrain.ground.reach,
    avgSpacing: terrain.avgSpacing,
    decayScale: terrain.decayScale,
    minHalfDistSq: terrain.minHalfDistSq,
  };
}

/** Hydrates a worker's terrain cache from a snapshot exported by the coordinator worker. */
export function hydrateTerrainCache(state: WorldState, snap: TerrainCacheSnapshot): void {
  const stamp = computeTerrainStamp(state);
  if (snap.stamp !== stamp) return;
  const delaunay = new Delaunay(snap.pts);
  const siteStartTri = siteStartTriangles(delaunay, snap.totalSiteCount);
  const ground: GroundField = {
    gradLon: snap.gradLon.subarray(0, snap.realCellCount),
    gradLat: snap.gradLat.subarray(0, snap.realCellCount),
    reach: snap.reach,
  };
  terrainCache.set(state, {
    stamp,
    terrain: {
      realCellCount: snap.realCellCount,
      totalSiteCount: snap.totalSiteCount,
      pts: snap.pts,
      elev: snap.elev,
      baseElev: snap.baseElev,
      volcanoRelief: buildVolcanoReliefField(state),
      precip: snap.precip,
      temp: snap.temp,
      gradLon: snap.gradLon,
      gradLat: snap.gradLat,
      delaunay,
      siteStartTri,
      ground,
      avgSpacing: snap.avgSpacing,
      decayScale: snap.decayScale,
      minHalfDistSq: snap.minHalfDistSq,
      lastCell: 0,
      lastTri: 0,
    },
  });
}

export function sampleWorldTerrainAt(
  state: WorldState,
  kd: KDBush,
  lon: number,
  lat: number,
): [number, number, number, number] {
  return sampleTerrainWith(state, kd, getCachedDelaunayTerrain(state, kd), lon, lat);
}

/** sampleWorldTerrainAt with the world's terrain cache already in hand (a tile looks it up once, not per sample). */
function sampleTerrainWith(
  state: WorldState,
  kd: KDBush,
  cache: CachedDelaunayTerrain,
  lon: number,
  lat: number,
): [number, number, number, number] {
  const { meta } = state;
  const dxOut = Math.max(0, meta.bounds.minLon - lon, lon - meta.bounds.maxLon);
  const dyOut = Math.max(0, meta.bounds.minLat - lat, lat - meta.bounds.maxLat);
  const distOut = Math.hypot(dxOut, dyOut);

  if (distOut >= cache.decayScale * 4.5) {
    return [-2400, 400, 12, 0];
  }

  const { realCellCount, pts, elev, precip, temp, gradLon, gradLat } = cache;
  const hit = findSurfaceTriangle(cache, lon, lat);

  let finalElev = -2200;
  let finalPrecip = 400;
  let finalTemp = 12;
  let nearestRealIsLand = 0;

  if (hit) {
    const [a, b, c, rawWa, rawWb, rawWc] = hit;

    // Exact Voronoi cell-center fast path
    if (distOut === 0) {
      if (a < realCellCount) {
        const dxa = pts[a * 2]! - lon;
        const dya = pts[a * 2 + 1]! - lat;
        if (dxa * dxa + dya * dya < 1e-11) {
          const h = elev[a]!;
          return [h, precip[a]!, temp[a]!, h >= 0 ? 1 : 0];
        }
      }
      if (b < realCellCount) {
        const dxb = pts[b * 2]! - lon;
        const dyb = pts[b * 2 + 1]! - lat;
        if (dxb * dxb + dyb * dyb < 1e-11) {
          const h = elev[b]!;
          return [h, precip[b]!, temp[b]!, h >= 0 ? 1 : 0];
        }
      }
      if (c < realCellCount) {
        const dxc = pts[c * 2]! - lon;
        const dyc = pts[c * 2 + 1]! - lat;
        if (dxc * dxc + dyc * dyc < 1e-11) {
          const h = elev[c]!;
          return [h, precip[c]!, temp[c]!, h >= 0 ? 1 : 0];
        }
      }
    }

    // Inside the map the ground is the smooth one the railway reads too (no triangle facets); beyond
    // its edge the fade to the deep sea starts from that ground at the nearest point of the edge.
    {
      const qLon = Math.min(meta.bounds.maxLon, Math.max(meta.bounds.minLon, lon));
      const qLat = Math.min(meta.bounds.maxLat, Math.max(meta.bounds.minLat, lat));
      let near = cache.delaunay.find(qLon, qLat, cache.lastCell);
      if (near >= realCellCount) {
        const ids = kd.within(qLon, qLat, cache.avgSpacing * 3);
        let best = Infinity;
        for (const id of ids) {
          const d = (pts[id * 2]! - qLon) ** 2 + (pts[id * 2 + 1]! - qLat) ** 2;
          if (d < best) (best = d), (near = id);
        }
      } else cache.lastCell = near;
      // The triangle's own surface only where no real cell is near (it is not read otherwise).
      finalElev =
        near < realCellCount
          ? smoothGroundElevation(state, cache.ground, near, qLon, qLat, cache.baseElev)
          : surfaceElevationInTriangle(pts, elev, gradLon, gradLat, a, b, c, rawWa, rawWb, rawWc, lon, lat);
      if (cache.volcanoRelief.specs.length > 0 && near < realCellCount) {
        finalElev += evaluateVolcanicReliefAtLonLat(cache.volcanoRelief, qLon, qLat);
      }
    }
    const cwa = Math.max(0, rawWa);
    const cwb = Math.max(0, rawWb);
    const cwc = Math.max(0, rawWc);
    const wSum = Math.max(1e-12, cwa + cwb + cwc);
    const wa = cwa / wSum;
    const wb = cwb / wSum;
    const wc = cwc / wSum;
    finalPrecip = wa * precip[a]! + wb * precip[b]! + wc * precip[c]!;
    finalTemp = wa * temp[a]! + wb * temp[b]! + wc * temp[c]!;

    if (distOut <= cache.avgSpacing * 1.65 && finalElev >= 0) {
      nearestRealIsLand = 1;
    }
  } else {
    const c0 = cache.delaunay.find(lon, lat, cache.lastCell);
    cache.lastCell = c0;
    finalElev = elev[c0]!;
    finalPrecip = precip[c0]!;
    finalTemp = temp[c0]!;
    nearestRealIsLand = distOut <= cache.avgSpacing * 1.65 && finalElev >= 0 ? 1 : 0;
  }

  // Smooth C1 abyssal decay outside world bounds (zero value & zero derivative at distOut == 0)
  if (distOut > 0) {
    const ratio = distOut / cache.decayScale;
    const abyssMix = 1 - Math.exp(-ratio * ratio);
    finalElev = finalElev + (-2400 - finalElev) * abyssMix;
    finalPrecip = finalPrecip + (400 - finalPrecip) * abyssMix;
    finalTemp = finalTemp + (12 - finalTemp) * abyssMix;
  }

  return [finalElev, finalPrecip, finalTemp, nearestRealIsLand];
}
