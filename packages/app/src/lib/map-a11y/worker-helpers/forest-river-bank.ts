// Spatial forest-only major-river bank index for splitting forest tracts cleanly across major rivers.
import { BIOMES, type River, type WorldState } from '@fantasy-maps/core';
import { FOREST_BIOMES, type NaturalLandmarkContext } from './natural-landmark-types.js';

export interface MajorRiverForestBankIndex {
  isForestCell: Uint8Array;
  majorRivers: River[];
  bankRiverId: Int32Array;
  bankSide: Int8Array;
  namedRiverIdx: Int32Array;
}

export function buildMajorRiverForestBankIndex(
  state: WorldState,
  ctx: NaturalLandmarkContext,
): MajorRiverForestBankIndex {
  const { mesh, cells } = state;
  const GW = 64;
  const GH = 36;
  const lonSpan = Math.max(1e-4, ctx.maxLon - ctx.minLon);
  const latSpan = Math.max(1e-4, ctx.maxLat - ctx.minLat);
  const invLonSpan = GW / lonSpan;
  const invLatSpan = GH / latSpan;
  const cellCount = mesh.cellCount;

  const isForestCell = new Uint8Array(cellCount);
  const gridBuckets: number[][] = Array.from({ length: GW * GH }, () => []);
  for (let c = 0; c < cellCount; c++) {
    if ((cells.elevationMeters[c] ?? -1) < 0 || (cells.waterbodyId[c] ?? -1) !== -1) continue;
    const biome = BIOMES[cells.biomeId[c]!];
    if (!biome || !FOREST_BIOMES.has(biome)) continue;
    isForestCell[c] = 1;
    let gx = Math.floor((mesh.cellLon[c]! - ctx.minLon) * invLonSpan);
    let gy = Math.floor((mesh.cellLat[c]! - ctx.minLat) * invLatSpan);
    if (gx < 0) gx = 0;
    else if (gx >= GW) gx = GW - 1;
    if (gy < 0) gy = 0;
    else if (gy >= GH) gy = GH - 1;
    gridBuckets[gy * GW + gx]!.push(c);
  }

  const rankedRivers = (state.rivers ?? [])
    .filter((rv) => rv.coordinates.length >= 4)
    .map((rv) => {
      let maxQ = 0;
      for (let i = 0; i < rv.dischargeAtVertex.length; i++) {
        if (rv.dischargeAtVertex[i]! > maxQ) maxQ = rv.dischargeAtVertex[i]!;
      }
      return { rv, score: maxQ > 0 ? maxQ : rv.coordinates.length };
    })
    .sort((a, b) => b.score - a.score);
  const majorRiverCutoff = Math.max(1, Math.ceil(rankedRivers.length * 0.45));
  const majorRivers = rankedRivers.slice(0, majorRiverCutoff).map((x) => x.rv);

  const bankRiverId = new Int32Array(cellCount);
  const bankSide = new Int8Array(cellCount);
  const bankDist2 = new Float64Array(cellCount);
  bankDist2.fill(Infinity);
  const namedRiverIdx = new Int32Array(cellCount);
  namedRiverIdx.fill(-1);
  const searchDeg = Math.max(lonSpan / GW, latSpan / GH) * 0.9;
  const searchD2 = searchDeg * searchDeg;
  const cellLon = mesh.cellLon;
  const cellLat = mesh.cellLat;

  for (let rIdx = 0; rIdx < majorRivers.length; rIdx++) {
    const rv = majorRivers[rIdx]!;
    const rvId = rv.id;
    const hasName = Boolean(rv.name);
    const coords = rv.coordinates;
    for (let i = 0; i + 3 < coords.length; i += 2) {
      const ax = coords[i]!;
      const ay = coords[i + 1]!;
      const bx = coords[i + 2]!;
      const by = coords[i + 3]!;
      const dx = bx - ax;
      const dy = by - ay;
      if (dx === 0 && dy === 0) continue;
      const mx = (ax + bx) * 0.5;
      const my = (ay + by) * 0.5;
      let gx0 = Math.floor((mx - ctx.minLon) * invLonSpan);
      let gy0 = Math.floor((my - ctx.minLat) * invLatSpan);
      if (gx0 < 0) gx0 = 0;
      else if (gx0 >= GW) gx0 = GW - 1;
      if (gy0 < 0) gy0 = 0;
      else if (gy0 >= GH) gy0 = GH - 1;

      const gyMin = gy0 > 0 ? gy0 - 1 : 0;
      const gyMax = gy0 + 1 < GH ? gy0 + 1 : GH - 1;
      const gxMin = gx0 > 0 ? gx0 - 1 : 0;
      const gxMax = gx0 + 1 < GW ? gx0 + 1 : GW - 1;
      for (let gy = gyMin; gy <= gyMax; gy++) {
        const row = gy * GW;
        for (let gx = gxMin; gx <= gxMax; gx++) {
          const bucket = gridBuckets[row + gx]!;
          for (let bi = 0; bi < bucket.length; bi++) {
            const c = bucket[bi]!;
            const cx = cellLon[c]!;
            const cy = cellLat[c]!;
            const ddx = cx - mx;
            const ddy = cy - my;
            const d2 = ddx * ddx + ddy * ddy;
            if (d2 > searchD2) continue;
            if (hasName && namedRiverIdx[c] === -1) namedRiverIdx[c] = rIdx;
            if (d2 < bankDist2[c]!) {
              bankDist2[c] = d2;
              bankRiverId[c] = rvId;
              bankSide[c] = dx * (cy - ay) - dy * (cx - ax) >= 0 ? 1 : -1;
            }
          }
        }
      }
    }
  }

  return { isForestCell, majorRivers, bankRiverId, bankSide, namedRiverIdx };
}
