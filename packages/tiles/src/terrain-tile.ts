import { Delaunay } from 'd3-delaunay';
import KDBush from 'kdbush';
import {
  computeGroundField,
  filterGroundCandidatesForBox,
  findSurfaceTriangle,
  getGroundCandidatesTable,
  groundCandidatesOf,
  mercatorNormalizedToLonLat,
  siteStartTriangles,
  smoothGroundElevation,
  smoothGroundElevationWithCandidates,
  surfaceElevationInTriangle,
  type GroundCandidates,
  type GroundField,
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

export interface TerrainCacheSnapshot {
  stamp: string;
  realCellCount: number;
  totalSiteCount: number;
  pts: Float64Array;
  elev: Float32Array;
  precip: Float32Array;
  temp: Float32Array;
  gradLon: Float32Array;
  gradLat: Float32Array;
  reach: Float32Array;
  avgSpacing: number;
  decayScale: number;
  minHalfDistSq: Float64Array;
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
  /** Squared half-distance to the nearest Delaunay neighbor for each real cell (guaranteed Voronoi interior). */
  minHalfDistSq: Float64Array;
  lastCell: number;
  lastTri: number;
}

interface StampedTerrainEntry {
  stamp: string;
  terrain: CachedDelaunayTerrain;
}

const terrainCache = new WeakMap<WorldState, StampedTerrainEntry>();

function computeMinHalfDistSq(delaunay: Delaunay<Float64Array>, pts: Float64Array, realCellCount: number): Float64Array {
  const minD2 = new Float64Array(realCellCount);
  minD2.fill(Infinity);
  const triangles = delaunay.triangles;
  for (let e = 0; e < triangles.length; e += 3) {
    const a = triangles[e]!;
    const b = triangles[e + 1]!;
    const c = triangles[e + 2]!;
    const ax = pts[a * 2]!;
    const ay = pts[a * 2 + 1]!;
    const bx = pts[b * 2]!;
    const by = pts[b * 2 + 1]!;
    const cx = pts[c * 2]!;
    const cy = pts[c * 2 + 1]!;

    const dab = (ax - bx) * (ax - bx) + (ay - by) * (ay - by);
    if (a < realCellCount && dab < minD2[a]!) minD2[a] = dab;
    if (b < realCellCount && dab < minD2[b]!) minD2[b] = dab;

    const dbc = (bx - cx) * (bx - cx) + (by - cy) * (by - cy);
    if (b < realCellCount && dbc < minD2[b]!) minD2[b] = dbc;
    if (c < realCellCount && dbc < minD2[c]!) minD2[c] = dbc;

    const dca = (cx - ax) * (cx - ax) + (cy - ay) * (cy - ay);
    if (c < realCellCount && dca < minD2[c]!) minD2[c] = dca;
    if (a < realCellCount && dca < minD2[a]!) minD2[a] = dca;
  }
  for (let i = 0; i < realCellCount; i++) {
    const v = minD2[i]!;
    // Slightly below 0.25 (= 0.5^2) to guard against floating-point edge ties
    minD2[i] = Number.isFinite(v) ? v * 0.249999 : 0;
  }
  return minD2;
}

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
  // Each cell's limited slope & reach: computed once and reused for both Delaunay and smooth ground.
  const ground = computeGroundField(state);
  gradLon.set(ground.gradLon);
  gradLat.set(ground.gradLat);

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
  const minHalfDistSq = computeMinHalfDistSq(delaunay, pts, n);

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
    ground,
    avgSpacing,
    decayScale,
    minHalfDistSq,
    lastCell: 0,
    lastTri: 0,
  };
  terrainCache.set(state, { stamp, terrain: cached });
  return cached;
}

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
  const latOfRow = new Float64Array(TERRAIN_TILE_SIZE);
  for (let row = 0; row < TERRAIN_TILE_SIZE; row++) {
    const localV = (row - 0.5) / TERRAIN_TILE_INNER;
    const ny = Math.min(1 - 1e-9, Math.max(1e-9, (coord.y + localV) / scale));
    latOfRow[row] = mercatorNormalizedToLonLat(0.5, ny)[1];
  }

  const { minLon, minLat, maxLon, maxLat } = state.meta.bounds;
  const tileMinLon = lonOfCol[0]!;
  const tileMaxLon = lonOfCol[TERRAIN_TILE_SIZE - 1]!;
  const tileMaxLat = latOfRow[0]!;
  const tileMinLat = latOfRow[TERRAIN_TILE_SIZE - 1]!;

  const decayScale = terrain.decayScale;
  const decayCutoff = decayScale * 4.5;

  // Fast path 1: entire tile is strictly past the abyssal decay cutoff (constant deep ocean)
  const tileDxOut = Math.max(0, minLon - tileMaxLon, tileMinLon - maxLon);
  const tileDyOut = Math.max(0, minLat - tileMaxLat, tileMinLat - maxLat);
  if (Math.hypot(tileDxOut, tileDyOut) >= decayCutoff) {
    for (let i = 0; i < out.length; i += 4) {
      out[i] = -2400;
      out[i + 1] = 400;
      out[i + 2] = 12;
      out[i + 3] = 0;
    }
    return out;
  }

  const fullyInside =
    tileMinLon >= minLon &&
    tileMaxLon <= maxLon &&
    tileMinLat >= minLat &&
    tileMaxLat <= maxLat;

  const qBoxMinLon = Math.min(maxLon, Math.max(minLon, tileMinLon));
  const qBoxMaxLon = Math.min(maxLon, Math.max(minLon, tileMaxLon));
  const qBoxMinLat = Math.min(maxLat, Math.max(minLat, tileMinLat));
  const qBoxMaxLat = Math.min(maxLat, Math.max(minLat, tileMaxLat));

  const {
    realCellCount,
    pts,
    elev,
    precip,
    temp,
    gradLon,
    gradLat,
    delaunay,
    siteStartTri,
    ground,
    avgSpacing,
    minHalfDistSq,
  } = terrain;
  const triangles = delaunay.triangles;
  const halfedges = delaunay.halfedges;
  const triCount = (triangles.length / 3) | 0;
  const landEdgeMaxDist = avgSpacing * 1.65;
  const invDecayScale = 1 / decayScale;
  const cellLon = state.mesh.cellLon;
  const cellLat = state.mesh.cellLat;
  const cellElev = state.cells.elevationMeters;
  const candTable = getGroundCandidatesTable(state, ground);
  const useBoxFilter = coord.z >= 5;
  const tileCandMap = useBoxFilter ? new Map<number, GroundCandidates>() : null;

  // Cached active triangle geometry (reused across consecutive pixels inside the same triangle)
  let curTri = terrain.lastTri >= 0 && terrain.lastTri < triCount ? terrain.lastTri : -1;
  let ta = 0;
  let tb = 0;
  let tc = 0;
  let tax = 0;
  let tay = 0;
  let tv0x = 0;
  let tv0y = 0;
  let tv1x = 0;
  let tv1y = 0;
  let tinvDen = 0;
  let tValid = false;
  let tpa = 0;
  let tpb = 0;
  let tpc = 0;
  let tta = 0;
  let ttb = 0;
  let ttc = 0;

  const loadTri = (triIdx: number): void => {
    curTri = triIdx;
    const e0 = triIdx * 3;
    ta = triangles[e0]!;
    tb = triangles[e0 + 1]!;
    tc = triangles[e0 + 2]!;
    tax = pts[ta * 2]!;
    tay = pts[ta * 2 + 1]!;
    tv0x = pts[tb * 2]! - tax;
    tv0y = pts[tb * 2 + 1]! - tay;
    tv1x = pts[tc * 2]! - tax;
    tv1y = pts[tc * 2 + 1]! - tay;
    const den = tv0x * tv1y - tv1x * tv0y;
    if (Math.abs(den) <= 1e-18) {
      tValid = false;
      tinvDen = 0;
    } else {
      tValid = true;
      tinvDen = 1 / den;
    }
    tpa = precip[ta]!;
    tpb = precip[tb]!;
    tpc = precip[tc]!;
    tta = temp[ta]!;
    ttb = temp[tb]!;
    ttc = temp[tc]!;
  };

  if (curTri >= 0) loadTri(curTri);

  // Zero-allocation walk matching `findSurfaceTriangle` exactly
  let hitWa = 0;
  let hitWb = 0;
  let hitWc = 0;
  let lastCell = terrain.lastCell;

  // Convexity fast path for interior high-zoom tiles (z >= 8):
  // Both Voronoi cells and Delaunay triangles are convex, so if all 4 tile corners share the
  // exact same enclosing triangle and nearest real cell (and none of the triangle's 3 vertices
  // falls inside the tile), every single pixel in the 258x258 tile has the same triangle & cell!
  if (fullyInside && coord.z >= 8 && triCount > 0) {
    const c00 = delaunay.find(tileMinLon, tileMinLat, lastCell);
    if (c00 < realCellCount) {
      const c10 = delaunay.find(tileMaxLon, tileMinLat, c00);
      const c01 = delaunay.find(tileMinLon, tileMaxLat, c00);
      const c11 = delaunay.find(tileMaxLon, tileMaxLat, c00);
      if (c10 === c00 && c01 === c00 && c11 === c00) {
        // Check if all 4 corners lie strictly inside the same Delaunay triangle
        const seedTri = siteStartTri[c00]!;
        let sameTri = -1;
        if (seedTri >= 0) {
          const corners: ReadonlyArray<[number, number]> = [
            [tileMinLon, tileMinLat],
            [tileMaxLon, tileMinLat],
            [tileMinLon, tileMaxLat],
            [tileMaxLon, tileMaxLat],
          ];
          const firstHit = findSurfaceTriangle(terrain, corners[0]![0], corners[0]![1]);
          if (firstHit) {
            const triIdx = terrain.lastTri;
            loadTri(triIdx);
            if (tValid) {
              let allIn = true;
              for (let ci = 0; ci < 4; ci++) {
                const [clon, clat] = corners[ci]!;
                const v2x = clon - tax;
                const v2y = clat - tay;
                const wb = (v2x * tv1y - tv1x * v2y) * tinvDen;
                const wc = (tv0x * v2y - v2x * tv0y) * tinvDen;
                const wa = 1 - wb - wc;
                if (wa < 1e-5 || wb < 1e-5 || wc < 1e-5) {
                  allIn = false;
                  break;
                }
              }
              if (allIn) sameTri = triIdx;
            }
          }
        }

        if (sameTri >= 0) {
          // Ensure none of the 3 vertices is within exact-center tolerance of the tile
          const eps = 4e-6;
          const vNearTile = (vi: number): boolean => {
            if (vi >= realCellCount) return false;
            const vx = pts[vi * 2]!;
            const vy = pts[vi * 2 + 1]!;
            return (
              vx >= tileMinLon - eps &&
              vx <= tileMaxLon + eps &&
              vy >= tileMinLat - eps &&
              vy <= tileMaxLat + eps
            );
          };
          if (!vNearTile(ta) && !vNearTile(tb) && !vNearTile(tc)) {
            const fullCands = groundCandidatesOf(state, ground, c00, candTable);
            const filtered = filterGroundCandidatesForBox(
              fullCands,
              tileMinLon,
              tileMaxLon,
              tileMinLat,
              tileMaxLat,
            );
            const nearLon = cellLon[c00]!;
            const nearLat = cellLat[c00]!;
            const nearElev = cellElev[c00]!;
            const data = filtered.data;
            const end = filtered.count * 7;

            for (let row = 0; row < TERRAIN_TILE_SIZE; row++) {
              const lat = latOfRow[row]!;
              const v2y = lat - tay;
              const nearDy = lat - nearLat;
              const nearDySq = nearDy * nearDy;
              const rowBase = row * TERRAIN_TILE_SIZE;
              for (let col = 0; col < TERRAIN_TILE_SIZE; col++) {
                const lon = lonOfCol[col]!;
                const base = (rowBase + col) * 4;
                const v2x = lon - tax;
                const wb = (v2x * tv1y - tv1x * v2y) * tinvDen;
                const wc = (tv0x * v2y - v2x * tv0y) * tinvDen;
                const wa = 1 - wb - wc;

                // Inline Renka-Shepard smooth ground evaluation
                const nearDx = lon - nearLon;
                const nearD = Math.sqrt(nearDx * nearDx + nearDySq) * 1.000001 + 1e-9;
                let wSum = 0;
                let hSum = 0;
                let landW = 0;
                let landH = 0;
                let exactHit = false;
                let finalElev = nearElev;
                for (let off = 0; off < end; off += 7) {
                  if (data[off]! > nearD) continue;
                  const dx = lon - data[off + 1]!;
                  const dy = lat - data[off + 2]!;
                  const R = data[off + 3]!;
                  const d2 = dx * dx + dy * dy;
                  if (d2 > R * R * 1.000001) continue;
                  const d = Math.sqrt(d2);
                  const h0 = data[off + 4]!;
                  if (d < 1e-9) {
                    finalElev = h0;
                    exactHit = true;
                    break;
                  }
                  if (d >= R) continue;
                  const t = (R - d) / (R * d);
                  const w = t * t;
                  const plane = h0 + data[off + 5]! * dx + data[off + 6]! * dy;
                  wSum += w;
                  hSum += w * plane;
                  if (h0 >= 0) {
                    landW += w;
                    landH += w * (plane > 0 ? plane : 0);
                  }
                }
                if (!exactHit && wSum > 0) {
                  const raw = hSum / wSum;
                  const landShare = landW / wSum;
                  if (landShare <= 0.3) {
                    finalElev = raw;
                  } else {
                    const landAvg = landW > 0 ? landH / landW : 0;
                    const coastalFloor = landShare > 0.42 ? landAvg * ((landShare - 0.42) / 0.58) : 0;
                    const u = Math.max(0, Math.min(1, (landShare - 0.3) / 0.16));
                    const shelfBlend = u * u * (3 - 2 * u);
                    finalElev = raw + (Math.max(coastalFloor, raw) - raw) * shelfBlend;
                  }
                }

                out[base] = finalElev;
                out[base + 1] = wa * tpa + wb * tpb + wc * tpc;
                out[base + 2] = wa * tta + wb * ttb + wc * ttc;
                out[base + 3] = finalElev >= 0 ? 1 : 0;
              }
            }

            terrain.lastTri = sameTri;
            terrain.lastCell = c00;
            return out;
          }
        }
      }
    }
  }

  const tryWalkTri = (startTri: number, maxSteps: number, lon: number, lat: number): boolean => {
    let walkTri = startTri;
    let prevTri = -1;
    for (let step = 0; step < maxSteps; step++) {
      const e0 = walkTri * 3;
      const a = triangles[e0]!;
      const b = triangles[e0 + 1]!;
      const c = triangles[e0 + 2]!;
      const ax = pts[a * 2]!;
      const ay = pts[a * 2 + 1]!;
      const v0x = pts[b * 2]! - ax;
      const v0y = pts[b * 2 + 1]! - ay;
      const v1x = pts[c * 2]! - ax;
      const v1y = pts[c * 2 + 1]! - ay;
      const den = v0x * v1y - v1x * v0y;
      let wa = -1;
      let wb = -1;
      let wc = -1;
      if (Math.abs(den) > 1e-18) {
        const v2x = lon - ax;
        const v2y = lat - ay;
        const invDen = 1 / den;
        wb = (v2x * v1y - v1x * v2y) * invDen;
        wc = (v0x * v2y - v2x * v0y) * invDen;
        wa = 1 - wb - wc;
      }
      if (wa >= -1e-6 && wb >= -1e-6 && wc >= -1e-6) {
        if (walkTri !== curTri) loadTri(walkTri);
        hitWa = wa;
        hitWb = wb;
        hitWc = wc;
        return true;
      }
      let bestCoord = 0;
      let bestHalfedge = -1;
      if (wa < bestCoord) {
        const opp = halfedges[e0 + 1]!;
        if (opp >= 0 && ((opp / 3) | 0) !== prevTri) {
          bestCoord = wa;
          bestHalfedge = opp;
        }
      }
      if (wb < bestCoord) {
        const opp = halfedges[e0 + 2]!;
        if (opp >= 0 && ((opp / 3) | 0) !== prevTri) {
          bestCoord = wb;
          bestHalfedge = opp;
        }
      }
      if (wc < bestCoord) {
        const opp = halfedges[e0]!;
        if (opp >= 0 && ((opp / 3) | 0) !== prevTri) {
          bestCoord = wc;
          bestHalfedge = opp;
        }
      }
      if (bestHalfedge < 0) {
        if (wa >= -1e-3 && wb >= -1e-3 && wc >= -1e-3) {
          if (walkTri !== curTri) loadTri(walkTri);
          hitWa = wa;
          hitWb = wb;
          hitWc = wc;
          return true;
        }
        return false;
      }
      prevTri = walkTri;
      walkTri = (bestHalfedge / 3) | 0;
    }
    return false;
  };

  let rowStartTri = curTri;
  let rowStartCell = lastCell;
  let lastCandCell = -1;
  let lastCandObj: GroundCandidates | null = null;
  let lastCandLon = 0;
  let lastCandLat = 0;
  let lastCandElev = 0;

  // Row/col 1..256 cover [0..1] inside tile at texel centers ((i - 0.5) / 256).
  // Row/col 0 samples (-0.5 / 256) == neighbor tile's col 256 ((255.5 / 256) - 1), guaranteeing exact skirt equality!
  for (let row = 0; row < TERRAIN_TILE_SIZE; row++) {
    const lat = latOfRow[row]!;
    const dyOut = fullyInside ? 0 : Math.max(0, minLat - lat, lat - maxLat);
    const qLat = fullyInside ? lat : Math.min(maxLat, Math.max(minLat, lat));

    // Seed each row from col=0 of the previous row (1 texel away instead of 257!)
    if (row > 0 && rowStartTri >= 0 && rowStartTri !== curTri) {
      loadTri(rowStartTri);
    }
    if (row > 0) {
      lastCell = rowStartCell;
    }

    const rowBase = row * TERRAIN_TILE_SIZE;

    for (let col = 0; col < TERRAIN_TILE_SIZE; col++) {
      const lon = lonOfCol[col]!;
      const base = (rowBase + col) * 4;

      let distOut = 0;
      if (!fullyInside) {
        const dxOut = Math.max(0, minLon - lon, lon - maxLon);
        if (dxOut > 0 || dyOut > 0) {
          distOut = Math.sqrt(dxOut * dxOut + dyOut * dyOut);
          if (distOut >= decayCutoff) {
            out[base] = -2400;
            out[base + 1] = 400;
            out[base + 2] = 12;
            out[base + 3] = 0;
            continue;
          }
        }
      }

      // 1. Locate enclosing Delaunay triangle (fast path checks current cached triangle first)
      let foundHit = false;
      if (tValid) {
        const v2x = lon - tax;
        const v2y = lat - tay;
        const wb = (v2x * tv1y - tv1x * v2y) * tinvDen;
        const wc = (tv0x * v2y - v2x * tv0y) * tinvDen;
        const wa = 1 - wb - wc;
        if (wa >= -1e-6 && wb >= -1e-6 && wc >= -1e-6) {
          hitWa = wa;
          hitWb = wb;
          hitWc = wc;
          foundHit = true;
        }
      }
      if (!foundHit && triCount > 0) {
        if (curTri >= 0) {
          foundHit = tryWalkTri(curTri, 6, lon, lat);
        }
        if (!foundHit) {
          const c0 = delaunay.find(lon, lat, lastCell);
          lastCell = c0;
          const seedTri = siteStartTri[c0]!;
          if (seedTri >= 0) {
            foundHit = tryWalkTri(seedTri, 32, lon, lat);
          }
        }
      }

      let finalElev = -2200;
      let finalPrecip = 400;
      let finalTemp = 12;
      let nearestRealIsLand = 0;

      if (foundHit) {
        // Exact Voronoi cell-center fast path
        if (distOut === 0) {
          let exactCell = -1;
          if (ta < realCellCount) {
            const dx = tax - lon;
            const dy = tay - lat;
            if (dx * dx + dy * dy < 1e-11) exactCell = ta;
          }
          if (exactCell < 0 && tb < realCellCount) {
            const dx = pts[tb * 2]! - lon;
            const dy = pts[tb * 2 + 1]! - lat;
            if (dx * dx + dy * dy < 1e-11) exactCell = tb;
          }
          if (exactCell < 0 && tc < realCellCount) {
            const dx = pts[tc * 2]! - lon;
            const dy = pts[tc * 2 + 1]! - lat;
            if (dx * dx + dy * dy < 1e-11) exactCell = tc;
          }
          if (exactCell >= 0) {
            const h = elev[exactCell]!;
            out[base] = h;
            out[base + 1] = precip[exactCell]!;
            out[base + 2] = temp[exactCell]!;
            out[base + 3] = h >= 0 ? 1 : 0;
            if (col === 0) {
              rowStartTri = curTri;
              rowStartCell = lastCell;
            }
            continue;
          }
        }

        const qLon = fullyInside ? lon : Math.min(maxLon, Math.max(minLon, lon));

        // Fast exact inscribed-circle Voronoi test avoids halfedge traversal for ~65-95% of pixels
        let near = lastCell;
        let knownNearest = false;
        if (near >= 0 && near < realCellCount) {
          const ndx = qLon - cellLon[near]!;
          const ndy = qLat - cellLat[near]!;
          if (ndx * ndx + ndy * ndy < minHalfDistSq[near]!) {
            knownNearest = true;
          }
        }
        if (!knownNearest) {
          near = delaunay.find(qLon, qLat, lastCell);
          if (near >= realCellCount) {
            const ids = kd.within(qLon, qLat, avgSpacing * 3);
            let best = Infinity;
            for (let i = 0; i < ids.length; i++) {
              const id = ids[i]!;
              const d = (pts[id * 2]! - qLon) ** 2 + (pts[id * 2 + 1]! - qLat) ** 2;
              if (d < best) {
                best = d;
                near = id;
              }
            }
          } else {
            lastCell = near;
          }
        }

        if (near < realCellCount) {
          if (near !== lastCandCell) {
            lastCandCell = near;
            lastCandLon = cellLon[near]!;
            lastCandLat = cellLat[near]!;
            lastCandElev = cellElev[near]!;
            if (tileCandMap) {
              let filtered = tileCandMap.get(near);
              if (!filtered) {
                const full = groundCandidatesOf(state, ground, near, candTable);
                filtered = filterGroundCandidatesForBox(full, qBoxMinLon, qBoxMaxLon, qBoxMinLat, qBoxMaxLat);
                tileCandMap.set(near, filtered);
              }
              lastCandObj = filtered;
            } else {
              lastCandObj = groundCandidatesOf(state, ground, near, candTable);
            }
          }
          finalElev = smoothGroundElevationWithCandidates(
            lastCandObj!,
            lastCandLon,
            lastCandLat,
            lastCandElev,
            qLon,
            qLat,
          );
        } else {
          finalElev = surfaceElevationInTriangle(
            pts,
            elev,
            gradLon,
            gradLat,
            ta,
            tb,
            tc,
            hitWa,
            hitWb,
            hitWc,
            lon,
            lat,
          );
        }

        const cwa = hitWa > 0 ? hitWa : 0;
        const cwb = hitWb > 0 ? hitWb : 0;
        const cwc = hitWc > 0 ? hitWc : 0;
        const wSumRaw = cwa + cwb + cwc;
        const invWSum = 1 / (wSumRaw > 1e-12 ? wSumRaw : 1e-12);
        const wa = cwa * invWSum;
        const wb = cwb * invWSum;
        const wc = cwc * invWSum;
        finalPrecip = wa * tpa + wb * tpb + wc * tpc;
        finalTemp = wa * tta + wb * ttb + wc * ttc;

        if (distOut <= landEdgeMaxDist && finalElev >= 0) {
          nearestRealIsLand = 1;
        }
      } else {
        const c0 = delaunay.find(lon, lat, lastCell);
        lastCell = c0;
        finalElev = elev[c0]!;
        finalPrecip = precip[c0]!;
        finalTemp = temp[c0]!;
        nearestRealIsLand = distOut <= landEdgeMaxDist && finalElev >= 0 ? 1 : 0;
      }

      if (distOut > 0) {
        const ratio = distOut * invDecayScale;
        const abyssMix = 1 - Math.exp(-ratio * ratio);
        finalElev = finalElev + (-2400 - finalElev) * abyssMix;
        finalPrecip = finalPrecip + (400 - finalPrecip) * abyssMix;
        finalTemp = finalTemp + (12 - finalTemp) * abyssMix;
      }

      out[base] = finalElev;
      out[base + 1] = finalPrecip;
      out[base + 2] = finalTemp;
      out[base + 3] = nearestRealIsLand;

      if (col === 0) {
        rowStartTri = curTri;
        rowStartCell = lastCell;
      }
    }
  }

  terrain.lastTri = curTri >= 0 ? curTri : 0;
  terrain.lastCell = lastCell;
  return out;
}
