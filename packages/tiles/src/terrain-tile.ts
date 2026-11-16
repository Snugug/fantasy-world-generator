import { Delaunay } from 'd3-delaunay';
import KDBush from 'kdbush';
import { mercatorNormalizedToLonLat, type TileCoord, type WorldState } from '@fantasy-maps/core';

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

function smoothstep01(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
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
  cellStartTri: Int32Array;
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

    const h0 = cells.elevationMeters[c]!;
    const isLand0 = h0 >= 0;
    const ns = mesh.cellNeighborOffsets[c]!;
    const ne = mesh.cellNeighborOffsets[c + 1]!;

    let sxx = 0;
    let sxy = 0;
    let syy = 0;
    let sxz = 0;
    let syz = 0;
    let minDh = 0;
    let maxDh = 0;
    let count = 0;

    for (let i = ns; i < ne; i++) {
      const nb = mesh.cellNeighborIds[i]!;
      const dx = mesh.cellLon[nb]! - lon;
      const dy = mesh.cellLat[nb]! - lat;
      const d2 = dx * dx + dy * dy;
      if (d2 < 1e-12) continue;

      const hNbRaw = cells.elevationMeters[nb]!;
      let hNb = hNbRaw;
      if (isLand0 && hNbRaw < 0) {
        hNb = Math.max(-12, hNbRaw * 0.04);
      } else if (!isLand0 && hNbRaw >= 0) {
        hNb = Math.min(12, hNbRaw * 0.04);
      }

      const dh = hNb - h0;
      if (dh < minDh) minDh = dh;
      if (dh > maxDh) maxDh = dh;

      const w = 1 / Math.max(1e-6, d2);
      sxx += w * dx * dx;
      sxy += w * dx * dy;
      syy += w * dy * dy;
      sxz += w * dx * dh;
      syz += w * dy * dh;
      count++;
    }

    const det = sxx * syy - sxy * sxy;
    if (count >= 2 && det > 1e-12) {
      let gx = ((syy * sxz - sxy * syz) / det) * 0.8;
      let gy = ((sxx * syz - sxy * sxz) / det) * 0.8;

      // Barth-Jespersen style slope limiter at neighbor midpoints to prevent local-extremum overshoots
      // while preserving smooth non-zero C1 slope right through inclined Voronoi cell centers.
      let alpha = 1;
      for (let i = ns; i < ne; i++) {
        const nb = mesh.cellNeighborIds[i]!;
        const mx = (mesh.cellLon[nb]! - lon) * 0.5;
        const my = (mesh.cellLat[nb]! - lat) * 0.5;
        const delta = gx * mx + gy * my;
        if (delta > maxDh && delta > 1e-9) {
          alpha = Math.min(alpha, maxDh / delta);
        } else if (delta < minDh && delta < -1e-9) {
          alpha = Math.min(alpha, minDh / delta);
        }
      }

      gradLon[c] = gx * alpha;
      gradLat[c] = gy * alpha;
    }
  }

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
  const cellStartTri = new Int32Array(totalSiteCount);
  cellStartTri.fill(-1);
  const triangles = delaunay.triangles;
  for (let e = 0; e < triangles.length; e++) {
    const v = triangles[e]!;
    if (cellStartTri[v] === -1) {
      cellStartTri[v] = (e / 3) | 0;
    }
  }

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
    cellStartTri,
    avgSpacing,
    decayScale,
    lastCell: 0,
    lastTri: 0,
  };
  terrainCache.set(state, { stamp, terrain: cached });
  return cached;
}

function computeBarycentric(
  pts: Float64Array,
  a: number,
  b: number,
  c: number,
  px: number,
  py: number,
): [number, number, number] {
  const ax = pts[a * 2]!;
  const ay = pts[a * 2 + 1]!;
  const v0x = pts[b * 2]! - ax;
  const v0y = pts[b * 2 + 1]! - ay;
  const v1x = pts[c * 2]! - ax;
  const v1y = pts[c * 2 + 1]! - ay;
  const den = v0x * v1y - v1x * v0y;
  if (Math.abs(den) <= 1e-18) return [-1, -1, -1];
  const v2x = px - ax;
  const v2y = py - ay;
  const invDen = 1 / den;
  const wb = (v2x * v1y - v1x * v2y) * invDen;
  const wc = (v0x * v2y - v2x * v0y) * invDen;
  const wa = 1 - wb - wc;
  return [wa, wb, wc];
}

function findEnclosingTriangle(
  cache: CachedDelaunayTerrain,
  lon: number,
  lat: number,
): [number, number, number, number, number, number] | null {
  const { pts, delaunay } = cache;
  const { triangles, halfedges } = delaunay;
  const triCount = (triangles.length / 3) | 0;
  if (triCount === 0) return null;

  const tryWalk = (
    startTri: number,
    maxSteps: number,
  ): [number, number, number, number, number, number] | null => {
    let curTri = startTri;
    let prevTri = -1;

    for (let step = 0; step < maxSteps; step++) {
      const e0 = curTri * 3;
      const a = triangles[e0]!;
      const b = triangles[e0 + 1]!;
      const c = triangles[e0 + 2]!;
      const [wa, wb, wc] = computeBarycentric(pts, a, b, c, lon, lat);

      if (wa >= -1e-6 && wb >= -1e-6 && wc >= -1e-6) {
        cache.lastTri = curTri;
        return [a, b, c, wa, wb, wc];
      }

      // Half-edge e0 connects a->b (opp c), e0+1 connects b->c (opp a), e0+2 connects c->a (opp b)
      let bestCoord = 0;
      let bestHalfedge = -1;

      const checkExit = (coord: number, heIdx: number): void => {
        if (coord < bestCoord) {
          const opp = halfedges[heIdx]!;
          if (opp >= 0) {
            const nxtTri = (opp / 3) | 0;
            if (nxtTri !== prevTri) {
              bestCoord = coord;
              bestHalfedge = opp;
            }
          }
        }
      };

      checkExit(wa, e0 + 1);
      checkExit(wb, e0 + 2);
      checkExit(wc, e0);

      if (bestHalfedge < 0) {
        if (wa >= -1e-3 && wb >= -1e-3 && wc >= -1e-3) {
          cache.lastTri = curTri;
          return [a, b, c, wa, wb, wc];
        }
        return null;
      }

      prevTri = curTri;
      curTri = (bestHalfedge / 3) | 0;
    }

    return null;
  };

  if (cache.lastTri >= 0 && cache.lastTri < triCount) {
    const fastHit = tryWalk(cache.lastTri, 6);
    if (fastHit) return fastHit;
  }

  const c0 = delaunay.find(lon, lat, cache.lastCell);
  cache.lastCell = c0;
  const seedTri = cache.cellStartTri[c0]!;
  if (seedTri >= 0) {
    const seededHit = tryWalk(seedTri, 32);
    if (seededHit) return seededHit;
  }

  return null;
}

export function sampleWorldTerrainAt(
  state: WorldState,
  kd: KDBush,
  lon: number,
  lat: number,
): [number, number, number, number] {
  const { meta } = state;
  const dxOut = Math.max(0, meta.bounds.minLon - lon, lon - meta.bounds.maxLon);
  const dyOut = Math.max(0, meta.bounds.minLat - lat, lat - meta.bounds.maxLat);
  const distOut = Math.hypot(dxOut, dyOut);

  const cache = getCachedDelaunayTerrain(state, kd);
  if (distOut >= cache.decayScale * 4.5) {
    return [-2400, 400, 12, 0];
  }

  const { realCellCount, pts, elev, precip, temp, gradLon, gradLat } = cache;
  const hit = findEnclosingTriangle(cache, lon, lat);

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

    const cwa = Math.max(0, rawWa);
    const cwb = Math.max(0, rawWb);
    const cwc = Math.max(0, rawWc);
    const wSum = Math.max(1e-12, cwa + cwb + cwc);
    const wa = cwa / wSum;
    const wb = cwb / wSum;
    const wc = cwc / wSum;

    const sa = wa * wa * (3 - 2 * wa);
    const sb = wb * wb * (3 - 2 * wb);
    const sc = wc * wc * (3 - 2 * wc);
    const sSum = Math.max(1e-12, sa + sb + sc);

    const elevA = elev[a]!;
    const elevB = elev[b]!;
    const elevC = elev[c]!;

    const ha = elevA + gradLon[a]! * (lon - pts[a * 2]!) + gradLat[a]! * (lat - pts[a * 2 + 1]!);
    const hb = elevB + gradLon[b]! * (lon - pts[b * 2]!) + gradLat[b]! * (lat - pts[b * 2 + 1]!);
    const hc = elevC + gradLon[c]! * (lon - pts[c * 2]!) + gradLat[c]! * (lat - pts[c * 2 + 1]!);

    const rawElev = (sa * ha + sb * hb + sc * hc) / sSum;
    finalPrecip = wa * precip[a]! + wb * precip[b]! + wc * precip[c]!;
    finalTemp = wa * temp[a]! + wb * temp[b]! + wc * temp[c]!;

    // Smooth coastal land-shelf preservation across mixed land/ocean triangles
    const landWeightSum = (elevA >= 0 ? wa : 0) + (elevB >= 0 ? wb : 0) + (elevC >= 0 ? wc : 0);
    if (landWeightSum > 0.3) {
      const landNumer =
        (elevA >= 0 ? sa * Math.max(0, ha) : 0) +
        (elevB >= 0 ? sb * Math.max(0, hb) : 0) +
        (elevC >= 0 ? sc * Math.max(0, hc) : 0);
      const landDenom = (elevA >= 0 ? sa : 0) + (elevB >= 0 ? sb : 0) + (elevC >= 0 ? sc : 0);
      const landPlaneAvg = landDenom > 1e-12 ? landNumer / landDenom : 0;
      const coastalFloor =
        landWeightSum > 0.42 ? landPlaneAvg * ((landWeightSum - 0.42) / 0.58) : 0;
      const shelfBlend = smoothstep01((landWeightSum - 0.3) / 0.16);
      const targetLandElev = Math.max(coastalFloor, rawElev);
      finalElev = rawElev + (targetLandElev - rawElev) * shelfBlend;
    } else {
      finalElev = rawElev;
    }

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
  const out = new Float32Array(TERRAIN_TILE_SIZE * TERRAIN_TILE_SIZE * 4);
  const scale = 2 ** coord.z;

  // Row/col 1..256 cover [0..1] inside tile at texel centers ((i - 0.5) / 256).
  // Row/col 0 samples (-0.5 / 256) == neighbor tile's col 256 ((255.5 / 256) - 1), guaranteeing exact skirt equality!
  for (let row = 0; row < TERRAIN_TILE_SIZE; row++) {
    const localV = (row - 0.5) / TERRAIN_TILE_INNER;
    const ny = Math.min(1 - 1e-9, Math.max(1e-9, (coord.y + localV) / scale));

    for (let col = 0; col < TERRAIN_TILE_SIZE; col++) {
      const localU = (col - 0.5) / TERRAIN_TILE_INNER;
      const nx = (coord.x + localU) / scale;
      const [lon, lat] = mercatorNormalizedToLonLat(nx, ny);
      const [elev, precip, temp, landMask] = sampleWorldTerrainAt(state, kd, lon, lat);

      const base = (row * TERRAIN_TILE_SIZE + col) * 4;
      out[base] = elev;
      out[base + 1] = precip;
      out[base + 2] = temp;
      out[base + 3] = landMask;
    }
  }

  return out;
}
