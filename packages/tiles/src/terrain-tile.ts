import { Delaunay } from 'd3-delaunay';
import KDBush from 'kdbush';
import {
  computeCellElevationGradients,
  computeGroundField,
  smoothGroundElevation,
  type GroundField,
  findSurfaceTriangle,
  mercatorNormalizedToLonLat,
  siteStartTriangles,
  surfaceElevationInTriangle,
  type TileCoord,
  type WorldState,
} from '@fantasy-maps/core';

export const TERRAIN_TILE_INNER = 256;
export const TERRAIN_TILE_SIZE = TERRAIN_TILE_INNER + 2; // 258x258 with 1px neighbor skirt

interface StampedKdEntry {
  stamp: string;
  index: KDBush;
}

const indexCache = new WeakMap<WorldState, StampedKdEntry>();

function computeCoordStamp(state: WorldState): string {
  const { meta, mesh } = state;
  const { minLon, minLat, maxLon, maxLat } = meta.bounds;
  const n = mesh.cellCount;
  const last = Math.max(0, n - 1);
  const mid = n >>> 1;
  return `${n}:${minLon}:${minLat}:${maxLon}:${maxLat}:${mesh.cellLon[0] ?? 0}:${mesh.cellLat[0] ?? 0}:${mesh.cellLon[mid] ?? 0}:${mesh.cellLat[mid] ?? 0}:${mesh.cellLon[last] ?? 0}:${mesh.cellLat[last] ?? 0}`;
}

function computeTerrainStamp(state: WorldState): string {
  const { cells, mesh } = state;
  const mid = mesh.cellCount >>> 1;
  return `${computeCoordStamp(state)}:${cells.elevationMeters[0] ?? 0}:${cells.tempMeanC[0] ?? 0}:${cells.precipMm[0] ?? 0}:${cells.tempMeanC[mid] ?? 0}:${cells.precipMm[mid] ?? 0}`;
}

export function invalidateWorldTerrainCache(state: WorldState): void {
  indexCache.delete(state);
  terrainCache.delete(state);
}

export function getCellKdIndex(state: WorldState): KDBush {
  const stamp = computeCoordStamp(state);
  const existing = indexCache.get(state);
  if (existing && existing.stamp === stamp) {
    return existing.index;
  }
  const idx = new KDBush(state.mesh.cellCount);
  for (let c = 0; c < state.mesh.cellCount; c++) {
    idx.add(state.mesh.cellLon[c]!, state.mesh.cellLat[c]!);
  }
  idx.finish();
  indexCache.set(state, { stamp, index: idx });
  return idx;
}

interface CachedDelaunayTerrain {
  realCellCount: number;
  totalSiteCount: number;
  pts: Float64Array;
  elev: Float32Array;
  precip: Float32Array;
  temp: Float32Array;
  gradLon: Float32Array;
  gradLat: Float32Array;
  delaunay: Delaunay<Float64Array>;
  siteStartTri: Int32Array;
  /** The smooth ground's per-cell data (core terrain-surface). */
  ground: GroundField;
  avgSpacing: number;
  decayScale: number;
  lastCell: number;
  lastTri: number;
}

interface StampedTerrainEntry {
  stamp: string;
  terrain: CachedDelaunayTerrain;
}

const terrainCache = new WeakMap<WorldState, StampedTerrainEntry>();

function sampleGhostShepard(
  state: WorldState,
  kd: KDBush,
  gx: number,
  gy: number,
  distFromBounds: number,
  avgSpacing: number,
  span: number,
): [number, number, number] {
  const { mesh, cells } = state;
  const searchR = Math.max(avgSpacing * 3.0, distFromBounds + avgSpacing * 2.5);
  let ids = kd.within(gx, gy, searchR);
  if (ids.length === 0) {
    ids = kd.within(gx, gy, span * 2.5 + distFromBounds);
  }

  const soft = 0.5 * avgSpacing * avgSpacing;
  let wSum = 0;
  let eSum = 0;
  let pSum = 0;
  let tSum = 0;

  if (ids.length > 0) {
    for (let i = 0; i < ids.length; i++) {
      const cid = ids[i]!;
      const dx = mesh.cellLon[cid]! - gx;
      const dy = mesh.cellLat[cid]! - gy;
      const denom = dx * dx + dy * dy + soft;
      const w = 1 / (denom * denom);
      wSum += w;
      eSum += cells.elevationMeters[cid]! * w;
      pSum += cells.precipMm[cid]! * w;
      tSum += cells.tempMeanC[cid]! * w;
    }
  } else {
    for (let cid = 0; cid < mesh.cellCount; cid++) {
      const dx = mesh.cellLon[cid]! - gx;
      const dy = mesh.cellLat[cid]! - gy;
      const denom = dx * dx + dy * dy + soft;
      const w = 1 / (denom * denom);
      wSum += w;
      eSum += cells.elevationMeters[cid]! * w;
      pSum += cells.precipMm[cid]! * w;
      tSum += cells.tempMeanC[cid]! * w;
    }
  }

  if (wSum <= 0) return [-2200, 400, 12];
  return [eSum / wSum, pSum / wSum, tSum / wSum];
}

function getCachedDelaunayTerrain(state: WorldState, kd: KDBush): CachedDelaunayTerrain {
  const stamp = computeTerrainStamp(state);
  const existing = terrainCache.get(state);
  if (existing && existing.stamp === stamp) return existing.terrain;

  const { meta, mesh, cells } = state;
  const n = mesh.cellCount;
  const { minLon, minLat, maxLon, maxLat } = meta.bounds;
  const spanLon = Math.max(1e-3, maxLon - minLon);
  const spanLat = Math.max(1e-3, maxLat - minLat);
  const span = Math.max(spanLon, spanLat);
  const avgSpacing = Math.max(1e-3, Math.sqrt((spanLon * spanLat) / Math.max(1, n)));
  const decayScale = Math.max(0.5, span * 0.25);

  // Build ghost perimeter rings outside meta.bounds so all interior and near-boundary queries
  // fall strictly inside well-shaped Delaunay triangles with zero convex-hull slivers.
  const ghostCoords: Array<[number, number, number]> = [];
  const pushPerimeterRing = (offset: number, step: number): void => {
    const x0 = minLon - offset;
    const x1 = maxLon + offset;
    const y0 = minLat - offset;
    const y1 = maxLat + offset;
    const nx = Math.max(4, Math.ceil((x1 - x0) / step));
    const ny = Math.max(4, Math.ceil((y1 - y0) / step));

    for (let i = 0; i <= nx; i++) {
      const x = x0 + ((x1 - x0) * i) / nx;
      ghostCoords.push([x, y0, offset]);
      ghostCoords.push([x, y1, offset]);
    }
    for (let j = 1; j < ny; j++) {
      const y = y0 + ((y1 - y0) * j) / ny;
      ghostCoords.push([x0, y, offset]);
      ghostCoords.push([x1, y, offset]);
    }
  };

  pushPerimeterRing(avgSpacing * 1.15, avgSpacing * 1.25);
  pushPerimeterRing(avgSpacing * 3.0, avgSpacing * 2.5);
  pushPerimeterRing(decayScale * 4.8, Math.max(avgSpacing * 4.0, (span + decayScale * 9.6) / 6));

  const totalSiteCount = n + ghostCoords.length;
  const pts = new Float64Array(totalSiteCount * 2);
  const elev = new Float32Array(totalSiteCount);
  const precip = new Float32Array(totalSiteCount);
  const temp = new Float32Array(totalSiteCount);
  const gradLon = new Float32Array(totalSiteCount);
  const gradLat = new Float32Array(totalSiteCount);

  for (let c = 0; c < n; c++) {
    const lon = mesh.cellLon[c]!;
    const lat = mesh.cellLat[c]!;
    pts[c * 2] = lon;
    pts[c * 2 + 1] = lat;
    elev[c] = cells.elevationMeters[c]!;
    precip[c] = cells.precipMm[c]!;
    temp[c] = cells.tempMeanC[c]!;
  }
  // Each cell's limited slope: the shared ground (core terrain-surface), so relief and rail grades agree.
  const cellGrad = computeCellElevationGradients(state);
  gradLon.set(cellGrad.gradLon);
  gradLat.set(cellGrad.gradLat);

  for (let g = 0; g < ghostCoords.length; g++) {
    const idx = n + g;
    const [gx, gy, offset] = ghostCoords[g]!;
    pts[idx * 2] = gx;
    pts[idx * 2 + 1] = gy;
    const [ge, gp, gt] = sampleGhostShepard(state, kd, gx, gy, offset, avgSpacing, span);
    elev[idx] = ge;
    precip[idx] = gp;
    temp[idx] = gt;
  }

  const delaunay = new Delaunay(pts);
  const siteStartTri = siteStartTriangles(delaunay, totalSiteCount);

  const cached: CachedDelaunayTerrain = {
    realCellCount: n,
    totalSiteCount,
    pts,
    elev,
    precip,
    temp,
    gradLon,
    gradLat,
    delaunay,
    siteStartTri,
    ground: computeGroundField(state),
    avgSpacing,
    decayScale,
    lastCell: 0,
    lastTri: 0,
  };
  terrainCache.set(state, { stamp, terrain: cached });
  return cached;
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
          ? smoothGroundElevation(state, cache.ground, near, qLon, qLat)
          : surfaceElevationInTriangle(pts, elev, gradLon, gradLat, a, b, c, rawWa, rawWb, rawWc, lon, lat);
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

export function buildTerrainFieldTile(state: WorldState, coord: TileCoord): Float32Array {
  const kd = getCellKdIndex(state);
  const terrain = getCachedDelaunayTerrain(state, kd);
  const out = new Float32Array(TERRAIN_TILE_SIZE * TERRAIN_TILE_SIZE * 4);
  const scale = 2 ** coord.z;
  // A sample's longitude depends on its column alone, its latitude on its row alone.
  const lonOfCol = new Float64Array(TERRAIN_TILE_SIZE);
  for (let col = 0; col < TERRAIN_TILE_SIZE; col++) {
    lonOfCol[col] = mercatorNormalizedToLonLat((coord.x + (col - 0.5) / TERRAIN_TILE_INNER) / scale, 0.5)[0];
  }

  // Row/col 1..256 cover [0..1] inside tile at texel centers ((i - 0.5) / 256).
  // Row/col 0 samples (-0.5 / 256) == neighbor tile's col 256 ((255.5 / 256) - 1), guaranteeing exact skirt equality!
  for (let row = 0; row < TERRAIN_TILE_SIZE; row++) {
    const localV = (row - 0.5) / TERRAIN_TILE_INNER;
    const ny = Math.min(1 - 1e-9, Math.max(1e-9, (coord.y + localV) / scale));

    const lat = mercatorNormalizedToLonLat(0.5, ny)[1];
    for (let col = 0; col < TERRAIN_TILE_SIZE; col++) {
      const lon = lonOfCol[col]!;
      const [elev, precip, temp, landMask] = sampleTerrainWith(state, kd, terrain, lon, lat);

      const base = (row * TERRAIN_TILE_SIZE + col) * 4;
      out[base] = elev;
      out[base + 1] = precip;
      out[base + 2] = temp;
      out[base + 3] = landMask;
    }
  }

  return out;
}
