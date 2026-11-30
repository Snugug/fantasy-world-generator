// `lastSpatialState`, `lastSpatialCache`, `sameNumber`, `getRouteSpatialCache`.
import { haversineMeters } from '../../det-geo.js';
import { isDryLandCell, isOceanCell, routeSpatialCache, type RouteSpatialCache } from './find-terrain-deflected-land-crossing.js';
import type { WorldState } from '@fantasy-maps/core';

let lastSpatialState: WorldState | null = null;

let lastSpatialCache: RouteSpatialCache | undefined;

/** Object.is for two numbers: equal, with +0 and -0 apart and NaN equal to NaN. */
function sameNumber(a: number, b: number): boolean {
  return a === b ? a !== 0 || 1 / a === 1 / b : a !== a && b !== b;
}

export function getRouteSpatialCache(state: WorldState): RouteSpatialCache {
  const { meta, mesh, cells } = state;
  const n = mesh.cellCount;
  const last = Math.max(0, n - 1);
  // Asked for at every step of the road searches: the state last asked about is kept at hand, and
  // its stamp compared without Object.is (`sameNumber` is the same test).
  const cached = state === lastSpatialState ? lastSpatialCache : routeSpatialCache.get(state);
  if (cached) {
    const sv = cached.stampValues;
    if (
      sv[0] === n &&
      sameNumber(sv[1]!, mesh.cellLon[0] ?? 0) &&
      sameNumber(sv[2]!, mesh.cellLat[0] ?? 0) &&
      sameNumber(sv[3]!, mesh.cellLon[last] ?? 0) &&
      sameNumber(sv[4]!, mesh.cellLat[last] ?? 0) &&
      sameNumber(sv[5]!, cells.waterbodyId[0] ?? -2) &&
      sameNumber(sv[6]!, cells.waterbodyId[last] ?? -2)
    ) {
      lastSpatialState = state;
      lastSpatialCache = cached;
      return cached;
    }
  }
  const stampValues = [
    n,
    mesh.cellLon[0] ?? 0,
    mesh.cellLat[0] ?? 0,
    mesh.cellLon[last] ?? 0,
    mesh.cellLat[last] ?? 0,
    cells.waterbodyId[0] ?? -2,
    cells.waterbodyId[last] ?? -2,
  ];
  const stamp = stampValues.join(':');

  const ocean1Ring = new Uint8Array(n);
  const dry1Ring = new Uint8Array(n);
  const isCoastalLand = new Uint8Array(n);
  const peakClass = new Uint8Array(n);
  const cellVisualElev = new Float32Array(n);
  const halfEdgeDistMeters = new Float32Array(mesh.cellNeighborIds.length);
  for (let c = 0; c < n; c++) {
    const lonC = mesh.cellLon[c]!;
    const latC = mesh.cellLat[c]!;
    const s = mesh.cellNeighborOffsets[c]!;
    const e = mesh.cellNeighborOffsets[c + 1]!;
    for (let i = s; i < e; i++) {
      const nb = mesh.cellNeighborIds[i]!;
      halfEdgeDistMeters[i] = haversineMeters(
        lonC,
        latC,
        mesh.cellLon[nb]!,
        mesh.cellLat[nb]!,
        meta.planetRadiusMeters,
      );
    }

    if (isDryLandCell(state, c)) {
      const elev = cells.elevationMeters[c]!;
      let higherCount = 0;
      let drySum = 0;
      let dryCnt = 0;
      let minDryNbElev = Infinity;
      let maxDryNbElev = Math.max(0, elev);
      for (let i = s; i < e; i++) {
        const nb = mesh.cellNeighborIds[i]!;
        if (cells.waterbodyId[nb] === 0) {
          isCoastalLand[c] = 1;
        }
        const nbElev = cells.elevationMeters[nb]!;
        if (nbElev > elev) higherCount++;
        if (isDryLandCell(state, nb)) {
          drySum += nbElev;
          dryCnt++;
          if (nbElev < minDryNbElev) minDryNbElev = nbElev;
          if (nbElev > maxDryNbElev) maxDryNbElev = nbElev;
        }
      }
      cellVisualElev[c] = Math.max(elev, elev * 0.82 + maxDryNbElev * 0.18);
      if (elev >= 500) {
        const meanNbElev = dryCnt > 0 ? drySum / dryCnt : 0;
        const maxDrop = elev - (Number.isFinite(minDryNbElev) ? minDryNbElev : 0);
        if (higherCount === 0 && maxDrop >= 65) {
          peakClass[c] = 4;
        } else if (higherCount === 1 && (elev > meanNbElev + 55 || maxDrop >= 110)) {
          peakClass[c] = 3;
        } else if (higherCount >= 2 && elev <= meanNbElev + 25) {
          peakClass[c] = 1;
        } else {
          peakClass[c] = 2;
        }
      }
    }

    if (mesh.cellBoundaryFlags[c] !== 0) continue;
    if (isOceanCell(state, c)) {
      let ok = true;
      for (let i = s; i < e; i++) {
        if (!isOceanCell(state, mesh.cellNeighborIds[i]!)) {
          ok = false;
          break;
        }
      }
      if (ok) ocean1Ring[c] = 1;
    } else if (isDryLandCell(state, c)) {
      let ok = true;
      for (let i = s; i < e; i++) {
        if (!isDryLandCell(state, mesh.cellNeighborIds[i]!)) {
          ok = false;
          break;
        }
      }
      if (ok) dry1Ring[c] = 1;
    }
  }

  const halfEdgeEffElev = new Float32Array(mesh.cellNeighborIds.length);
  for (let c = 0; c < n; c++) {
    if (!isDryLandCell(state, c)) continue;
    const visC = cellVisualElev[c]!;
    const s = mesh.cellNeighborOffsets[c]!;
    const e = mesh.cellNeighborOffsets[c + 1]!;
    for (let i = s; i < e; i++) {
      const nb = mesh.cellNeighborIds[i]!;
      if (!isDryLandCell(state, nb)) continue;
      const baseE = Math.max(visC, cellVisualElev[nb]!);
      let maxFlank = baseE;
      let minFlank = baseE;
      const sNb = mesh.cellNeighborOffsets[nb]!;
      const eNb = mesh.cellNeighborOffsets[nb + 1]!;
      for (let a = s; a < e; a++) {
        const w = mesh.cellNeighborIds[a]!;
        if (w === nb || !isDryLandCell(state, w)) continue;
        let common = false;
        for (let b = sNb; b < eNb; b++) {
          if (mesh.cellNeighborIds[b] === w) {
            common = true;
            break;
          }
        }
        if (!common) continue;
        const wElev = Math.max(0, cells.elevationMeters[w]!);
        if (wElev > maxFlank) maxFlank = wElev;
        if (wElev < minFlank) minFlank = wElev;
      }
      halfEdgeEffElev[i] = Math.max(baseE, baseE * 0.65 + maxFlank * 0.25 + minFlank * 0.1);
    }
  }

  const deepOcean = new Uint8Array(n);
  const deepDry = new Uint8Array(n);
  for (let c = 0; c < n; c++) {
    if (ocean1Ring[c] === 1) {
      let ok = true;
      const s = mesh.cellNeighborOffsets[c]!;
      const e = mesh.cellNeighborOffsets[c + 1]!;
      for (let i = s; i < e; i++) {
        if (ocean1Ring[mesh.cellNeighborIds[i]!] !== 1) {
          ok = false;
          break;
        }
      }
      if (ok) deepOcean[c] = 1;
    } else if (dry1Ring[c] === 1) {
      let ok = true;
      const s = mesh.cellNeighborOffsets[c]!;
      const e = mesh.cellNeighborOffsets[c + 1]!;
      for (let i = s; i < e; i++) {
        if (dry1Ring[mesh.cellNeighborIds[i]!] !== 1) {
          ok = false;
          break;
        }
      }
      if (ok) deepDry[c] = 1;
    }
  }

  const built: RouteSpatialCache = {
    stamp,
    stampValues,
    oceanCrossings: new Map(),
    deepOcean,
    deepDry,
    isCoastalLand,
    peakClass,
    cellVisualElev,
    halfEdgeDistMeters,
    halfEdgeEffElev,
  };
  routeSpatialCache.set(state, built);
  lastSpatialState = state;
  lastSpatialCache = built;
  return built;
}
