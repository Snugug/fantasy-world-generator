// `projectCulturesToCells`.
import { detCos } from '../det-math.js';
import { DEG_TO_RAD } from './is-style-biomically-plausible.js';
import { isLivingCulture, PIN_CULTURE, type WorldState } from '@fantasy-maps/core';

/**
 * Projects settlement `cultureShares` onto `WorldCells` CSR typed arrays using a 4-bucket integer
 * Dijkstra (respecting `PIN_CULTURE` untouched).
 */
export function projectCulturesToCells(state: WorldState): void {
  const { mesh, cells, settlements, cultures } = state;
  const n = mesh.cellCount;
  const prevOffsets = cells.cultureShareOffsets;
  const prevIds = cells.cultureShareIds;
  const prevWeights = cells.cultureShareWeights;
  const hasPrevCsr = prevOffsets.length === n + 1;

  const fallbackLivingId =
    cultures.find(isLivingCulture)?.id ?? cultures[0]?.id ?? 0;

  if (settlements.length === 0 || cultures.length === 0) {
    // Emit single-share CSR from existing cells.cultureId so overlays still work on settlement-free maps
    const newOffsets = new Uint32Array(n + 1);
    let total = 0;
    for (let c = 0; c < n; c++) {
      const isDry = cells.elevationMeters[c]! >= 0 && cells.waterbodyId[c] === -1;
      if (isDry && cells.cultureId[c]! > 0) total++;
      newOffsets[c + 1] = total;
    }
    const newIds = new Uint16Array(total);
    const newWeights = new Uint8Array(total);
    let pos = 0;
    for (let c = 0; c < n; c++) {
      const isDry = cells.elevationMeters[c]! >= 0 && cells.waterbodyId[c] === -1;
      if (isDry && cells.cultureId[c]! > 0) {
        newIds[pos] = cells.cultureId[c]!;
        newWeights[pos] = 255;
        pos++;
      }
    }
    cells.cultureShareOffsets = newOffsets;
    cells.cultureShareIds = newIds;
    cells.cultureShareWeights = newWeights;
    return;
  }

  const sCount = settlements.length;
  const sPolity = new Uint16Array(sCount);
  const sOffsets = new Uint32Array(sCount + 1);
  const sIdList: number[] = [];
  const sWeightList: number[] = [];

  for (let i = 0; i < sCount; i++) {
    const s = settlements[i]!;
    sPolity[i] = s.polityId;
    const entries = Object.entries(s.cultureShares ?? {})
      .map(([k, v]) => [Number(k), v] as const)
      .filter(([, v]) => v > 0)
      .sort((a, b) => b[1] - a[1] || a[0] - b[0]);

    if (entries.length === 0) {
      const cid = s.cultureId > 0 ? s.cultureId : fallbackLivingId;
      if (cid > 0) {
        sIdList.push(cid);
        sWeightList.push(255);
      }
    } else {
      for (const [cid, share] of entries) {
        sIdList.push(cid);
        sWeightList.push(Math.max(1, Math.min(255, Math.round(share * 255))));
      }
    }
    sOffsets[i + 1] = sIdList.length;
  }

  const sIds = new Uint16Array(sIdList);
  const sWeights = new Uint8Array(sWeightList);

  const dist = new Int32Array(n);
  dist.fill(0x3fffffff);
  const owner = new Int32Array(n);
  owner.fill(-1);

  const bCap = Math.max(16, n * 2);
  const b0 = new Int32Array(bCap);
  const b1 = new Int32Array(bCap);
  const b2 = new Int32Array(bCap);
  const b3 = new Int32Array(bCap);
  const buckets = [b0, b1, b2, b3] as const;
  const bLen = new Int32Array(4);
  let queued = 0;

  for (let i = 0; i < sCount; i++) {
    const c = settlements[i]!.cellId;
    if (c < 0 || c >= n) continue;
    if (cells.elevationMeters[c]! < 0 || cells.waterbodyId[c] !== -1) continue;
    if (dist[c]! > 0) {
      dist[c] = 0;
      owner[c] = i;
      b0[bLen[0]!] = c;
      bLen[0] = bLen[0]! + 1;
      queued++;
    }
  }

  const elevArr = cells.elevationMeters;
  const wbArr = cells.waterbodyId;
  const polArr = cells.polityId;
  const offsets = mesh.cellNeighborOffsets;
  const nbIds = mesh.cellNeighborIds;

  let curDist = 0;
  while (queued > 0) {
    const slot = curDist & 3;
    const len = bLen[slot]!;
    if (len === 0) {
      curDist++;
      continue;
    }
    const bucket = buckets[slot]!;
    bLen[slot] = 0;
    for (let bi = 0; bi < len; bi++) {
      const c = bucket[bi]!;
      queued--;
      if (dist[c]! < curDist) continue;
      const ownIdx = owner[c]!;
      const ownPol = sPolity[ownIdx]!;
      const start = offsets[c]!;
      const end = offsets[c + 1]!;
      for (let i = start; i < end; i++) {
        const nb = nbIds[i]!;
        if (elevArr[nb]! < 0 || wbArr[nb] !== -1) continue;
        const nd = curDist + (polArr[nb] === ownPol ? 2 : 3);
        if (nd < dist[nb]!) {
          dist[nb] = nd;
          owner[nb] = ownIdx;
          const nSlot = nd & 3;
          const nPos = bLen[nSlot]!;
          if (nPos < bCap) {
            buckets[nSlot]![nPos] = nb;
            bLen[nSlot] = nPos + 1;
            queued++;
          }
        }
      }
    }
    curDist++;
  }

  const pinArr = cells.pinnedMask;
  const cultArr = cells.cultureId;
  const cellLon = mesh.cellLon;
  const cellLat = mesh.cellLat;

  const sLon = new Float64Array(sCount);
  const sLat = new Float64Array(sCount);
  let meanLat = 0;
  for (let i = 0; i < sCount; i++) {
    sLon[i] = settlements[i]!.lon;
    sLat[i] = settlements[i]!.lat;
    meanLat += sLat[i]!;
  }
  meanLat /= Math.max(1, sCount);
  const cosLat = Math.max(0.2, detCos(meanLat * DEG_TO_RAD));
  const cosLatSq = cosLat * cosLat;

  const newOffsets = new Uint32Array(n + 1);
  let totalEntries = 0;
  for (let c = 0; c < n; c++) {
    if (elevArr[c]! < 0 || wbArr[c] !== -1) {
      cultArr[c] = 0;
      newOffsets[c + 1] = totalEntries;
      continue;
    }
    if ((pinArr[c]! & PIN_CULTURE) !== 0) {
      if (hasPrevCsr) {
        const cnt = prevOffsets[c + 1]! - prevOffsets[c]!;
        totalEntries += cnt > 0 ? cnt : cultArr[c]! > 0 ? 1 : 0;
      } else if (cultArr[c]! > 0) {
        totalEntries += 1;
      }
      newOffsets[c + 1] = totalEntries;
      continue;
    }

    let ownIdx = owner[c]!;
    if (ownIdx < 0) {
      const lon = cellLon[c]!;
      const lat = cellLat[c]!;
      let bestDist = Infinity;
      for (let i = 0; i < sCount; i++) {
        const dLon = lon - sLon[i]!;
        const dLat = lat - sLat[i]!;
        const d2 = dLon * dLon * cosLatSq + dLat * dLat;
        if (d2 < bestDist) {
          bestDist = d2;
          ownIdx = i;
        }
      }
      owner[c] = ownIdx;
    }
    if (ownIdx >= 0) {
      totalEntries += sOffsets[ownIdx + 1]! - sOffsets[ownIdx]!;
    }
    newOffsets[c + 1] = totalEntries;
  }

  const newIds = new Uint16Array(totalEntries);
  const newWeights = new Uint8Array(totalEntries);
  for (let c = 0; c < n; c++) {
    const dst = newOffsets[c]!;
    const dstEnd = newOffsets[c + 1]!;
    if (dst === dstEnd) {
      if (elevArr[c]! < 0 || wbArr[c] !== -1 || (pinArr[c]! & PIN_CULTURE) === 0) {
        cultArr[c] = 0;
      }
      continue;
    }
    if ((pinArr[c]! & PIN_CULTURE) !== 0) {
      if (hasPrevCsr && prevOffsets[c + 1]! - prevOffsets[c]! === dstEnd - dst) {
        const src = prevOffsets[c]!;
        for (let k = 0; k < dstEnd - dst; k++) {
          newIds[dst + k] = prevIds[src + k]!;
          newWeights[dst + k] = prevWeights[src + k]!;
        }
      } else {
        newIds[dst] = cultArr[c]!;
        newWeights[dst] = 255;
      }
      continue;
    }
    const ownIdx = owner[c]!;
    const src = sOffsets[ownIdx]!;
    const cnt = dstEnd - dst;
    cultArr[c] = sIds[src]!;
    for (let k = 0; k < cnt; k++) {
      newIds[dst + k] = sIds[src + k]!;
      newWeights[dst + k] = sWeights[src + k]!;
    }
  }

  cells.cultureShareOffsets = newOffsets;
  cells.cultureShareIds = newIds;
  cells.cultureShareWeights = newWeights;
}
