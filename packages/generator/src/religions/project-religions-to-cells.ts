// `projectReligionsToCells`, `runSpreadAndFinalize`.
import type { SettlementGraph } from '../settlement-graph.js';
import { assignCoOfficialReligions } from './assign-state-religions.js';
import { computePilgrimageTraffic } from './compute-pilgrimage-traffic.js';
import { computeRawInfluences } from './compute-raw-influences.js';
import { normalizeSettlementShares } from './normalize-settlement-shares.js';
import { assignHolySites, spawnEmergentReligions } from './spawn-emergent-religions.js';
import { PIN_RELIGION, type Prng, type WorldState } from '@fantasy-maps/core';

/**
 * Projects full, unbounded settlement religion shares onto `WorldCells` using Dial's 4-bucket
 * integer Dijkstra and CSR typed arrays (`religionShareOffsets` / `religionShareIds` /
 * `religionShareWeights`), with an uninhabited-island nearest-settlement fallback so 100% of dry
 * land cells receive valid faiths. Respects `PIN_RELIGION`.
 */
export function projectReligionsToCells(state: WorldState): void {
  const { mesh, cells, settlements } = state;
  const n = mesh.cellCount;

  const prevOffsets = cells.religionShareOffsets;
  const prevIds = cells.religionShareIds;
  const prevWeights = cells.religionShareWeights;
  const hasPrevCsr = prevOffsets.length === n + 1;

  if (settlements.length === 0 || state.religions.length === 0) {
    const newOffsets = new Uint32Array(n + 1);
    let totalPinned = 0;
    for (let c = 0; c < n; c++) {
      const isDry = cells.elevationMeters[c]! >= 0 && cells.waterbodyId[c] === -1;
      const keep = isDry && (cells.pinnedMask[c]! & PIN_RELIGION) !== 0;
      if (!keep) {
        cells.religionId[c] = 0;
      } else if (hasPrevCsr) {
        totalPinned += prevOffsets[c + 1]! - prevOffsets[c]!;
      }
      newOffsets[c + 1] = totalPinned;
    }
    const newIds = new Uint16Array(totalPinned);
    const newWeights = new Uint8Array(totalPinned);
    if (totalPinned > 0 && hasPrevCsr) {
      for (let c = 0; c < n; c++) {
        const dst = newOffsets[c]!;
        const cnt = newOffsets[c + 1]! - dst;
        if (cnt === 0) continue;
        const src = prevOffsets[c]!;
        for (let k = 0; k < cnt; k++) {
          newIds[dst + k] = prevIds[src + k]!;
          newWeights[dst + k] = prevWeights[src + k]!;
        }
      }
    }
    cells.religionShareOffsets = newOffsets;
    cells.religionShareIds = newIds;
    cells.religionShareWeights = newWeights;
    return;
  }

  // Precompute unbounded sorted religion CSR per settlement (all faiths with share > 0)
  const sCount = settlements.length;
  const sOffsets = new Uint32Array(sCount + 1);
  const sIdsList: number[] = [];
  const sWeightsList: number[] = [];
  const sPolity = new Uint16Array(sCount);
  for (let i = 0; i < sCount; i++) {
    const s = settlements[i]!;
    sPolity[i] = s.polityId;
    const sorted = Object.entries(s.religionShares)
      .map(([k, v]) => [Number(k), v] as const)
      .filter(([, v]) => v > 0)
      .sort((a, b) => b[1] - a[1] || a[0] - b[0]);
    for (let k = 0; k < sorted.length; k++) {
      const [rid, share] = sorted[k]!;
      sIdsList.push(rid);
      sWeightsList.push(Math.min(255, Math.max(1, Math.round(share * 255))));
    }
    sOffsets[i + 1] = sIdsList.length;
  }
  const sIds = Uint16Array.from(sIdsList);
  const sWeights = Uint8Array.from(sWeightsList);

  // Dial's 4-bucket integer Dijkstra with pre-allocated Int32Array buckets (zero JS array churn)
  const INF = 0x3fffffff;
  const dist = new Int32Array(n);
  dist.fill(INF);
  const owner = new Int32Array(n);
  owner.fill(-1);
  const bCap = Math.max(256, n);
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
  const relArr = cells.religionId;
  const cellLon = mesh.cellLon;
  const cellLat = mesh.cellLat;

  // Pre-extract settlement coordinates into flat arrays for fast uninhabited-island lookup
  const sLon = new Float64Array(sCount);
  const sLat = new Float64Array(sCount);
  let meanLat = 0;
  for (let i = 0; i < sCount; i++) {
    sLon[i] = settlements[i]!.lon;
    sLat[i] = settlements[i]!.lat;
    meanLat += sLat[i]!;
  }
  meanLat /= Math.max(1, sCount);
  // Cheap deterministic cos(meanLat) approximation (squared equirectangular metric, zero trig per cell)
  const radLat = (meanLat * Math.PI) / 180;
  const cosLat = Math.max(0.2, 1 - (radLat * radLat) / 2 + (radLat * radLat * radLat * radLat) / 24);
  const cosLatSq = cosLat * cosLat;

  // Pass 1: resolve island owners & compute CSR offsets
  const newOffsets = new Uint32Array(n + 1);
  let totalEntries = 0;
  for (let c = 0; c < n; c++) {
    if (elevArr[c]! < 0 || wbArr[c] !== -1) {
      relArr[c] = 0;
      newOffsets[c + 1] = totalEntries;
      continue;
    }
    if ((pinArr[c]! & PIN_RELIGION) !== 0) {
      if (hasPrevCsr) {
        const cnt = prevOffsets[c + 1]! - prevOffsets[c]!;
        totalEntries += cnt > 0 ? cnt : relArr[c]! > 0 ? 1 : 0;
      } else if (relArr[c]! > 0) {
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

  // Pass 2: pack flat CSR arrays
  const newIds = new Uint16Array(totalEntries);
  const newWeights = new Uint8Array(totalEntries);
  for (let c = 0; c < n; c++) {
    const dst = newOffsets[c]!;
    const dstEnd = newOffsets[c + 1]!;
    if (dst === dstEnd) {
      if (elevArr[c]! < 0 || wbArr[c] !== -1 || (pinArr[c]! & PIN_RELIGION) === 0) {
        relArr[c] = 0;
      }
      continue;
    }
    if ((pinArr[c]! & PIN_RELIGION) !== 0) {
      if (hasPrevCsr && prevOffsets[c + 1]! - prevOffsets[c]! === dstEnd - dst) {
        const src = prevOffsets[c]!;
        for (let k = 0; k < dstEnd - dst; k++) {
          newIds[dst + k] = prevIds[src + k]!;
          newWeights[dst + k] = prevWeights[src + k]!;
        }
      } else {
        newIds[dst] = relArr[c]!;
        newWeights[dst] = 255;
      }
      continue;
    }
    const ownIdx = owner[c]!;
    const src = sOffsets[ownIdx]!;
    const cnt = dstEnd - dst;
    relArr[c] = sIds[src]!;
    for (let k = 0; k < cnt; k++) {
      newIds[dst + k] = sIds[src + k]!;
      newWeights[dst + k] = sWeights[src + k]!;
    }
  }

  cells.religionShareOffsets = newOffsets;
  cells.religionShareIds = newIds;
  cells.religionShareWeights = newWeights;
}

export function runSpreadAndFinalize(state: WorldState, graph: SettlementGraph, allowEmergence: boolean, rng: Prng): void {
  const religions = state.religions;
  if (religions.length === 0 || state.settlements.length === 0) return;

  // Pass 1 spread
  const rawPass1 = computeRawInfluences(state, graph, religions);
  const pass1Shares = normalizeSettlementShares(state, religions, rawPass1, false);

  const coOfficialChanged = assignCoOfficialReligions(state, religions, pass1Shares);
  const spawned = allowEmergence
    ? spawnEmergentReligions(state, graph, religions, pass1Shares, rng)
    : false;

  if (spawned || coOfficialChanged) {
    const rawPass2 = computeRawInfluences(state, graph, religions);
    normalizeSettlementShares(state, religions, rawPass2, true);
  } else {
    normalizeSettlementShares(state, religions, rawPass1, true);
  }

  assignHolySites(state, religions);
  computePilgrimageTraffic(state);
  projectReligionsToCells(state);
}
