// `projectLanguagesToCells`, `generateLanguagesSpread`.
import { buildSettlementGraph } from '../settlement-graph.js';
import { assignLiturgicalLanguages, assignOfficialLanguages } from './assign-official-languages.js';
import { computeSpokenLanguageShares } from './compute-spoken-language-shares.js';
import { seedLanguages } from './seed-languages.js';
import { createPrng, deriveSeed, PIN_LANGUAGE, type WorldState } from '@fantasy-maps/core';

/**
 * Projects settlement `languageShares` onto `WorldCells` CSR typed arrays using Dial's 4-bucket
 * integer Dijkstra + uninhabited-island nearest-settlement fallback. Respects `PIN_LANGUAGE`.
 */
export function projectLanguagesToCells(state: WorldState): void {
  const { mesh, cells, settlements } = state;
  const n = mesh.cellCount;

  const prevOffsets = cells.languageShareOffsets;
  const prevIds = cells.languageShareIds;
  const prevWeights = cells.languageShareWeights;
  const hasPrevCsr = prevOffsets.length === n + 1;

  if (settlements.length === 0 || state.languages.length === 0) {
    const newOffsets = new Uint32Array(n + 1);
    let totalPinned = 0;
    for (let c = 0; c < n; c++) {
      const isDry = cells.elevationMeters[c]! >= 0 && cells.waterbodyId[c] === -1;
      const keep = isDry && (cells.pinnedMask[c]! & PIN_LANGUAGE) !== 0;
      if (!keep) {
        cells.languageId[c] = 0;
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
    cells.languageShareOffsets = newOffsets;
    cells.languageShareIds = newIds;
    cells.languageShareWeights = newWeights;
    return;
  }

  const sCount = settlements.length;
  const sPolity = new Uint16Array(sCount);
  const sOffsets = new Uint32Array(sCount + 1);
  const sIdList: number[] = [];
  const sWeightList: number[] = [];
  const fallbackLangId =
    state.languages.find((l) => l.status === 'living')?.id ?? state.languages[0]!.id;

  for (let i = 0; i < sCount; i++) {
    const s = settlements[i]!;
    sPolity[i] = s.polityId;
    const entries = Object.entries(s.languageShares ?? {})
      .map(([k, v]) => [Number(k), v] as const)
      .filter(([, v]) => v > 0)
      .sort((a, b) => b[1] - a[1] || a[0] - b[0]);

    if (entries.length === 0) {
      sIdList.push(fallbackLangId);
      sWeightList.push(255);
    } else {
      for (const [lid, share] of entries) {
        sIdList.push(lid);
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
  const langArr = cells.languageId;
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
  const radLat = (meanLat * Math.PI) / 180;
  const cosLat = Math.max(0.2, 1 - (radLat * radLat) / 2 + (radLat * radLat * radLat * radLat) / 24);
  const cosLatSq = cosLat * cosLat;

  const newOffsets = new Uint32Array(n + 1);
  let totalEntries = 0;
  for (let c = 0; c < n; c++) {
    if (elevArr[c]! < 0 || wbArr[c] !== -1) {
      langArr[c] = 0;
      newOffsets[c + 1] = totalEntries;
      continue;
    }
    if ((pinArr[c]! & PIN_LANGUAGE) !== 0) {
      if (hasPrevCsr) {
        const cnt = prevOffsets[c + 1]! - prevOffsets[c]!;
        totalEntries += cnt > 0 ? cnt : langArr[c]! > 0 ? 1 : 0;
      } else if (langArr[c]! > 0) {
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
      if (elevArr[c]! < 0 || wbArr[c] !== -1 || (pinArr[c]! & PIN_LANGUAGE) === 0) {
        langArr[c] = 0;
      }
      continue;
    }
    if ((pinArr[c]! & PIN_LANGUAGE) !== 0) {
      if (hasPrevCsr && prevOffsets[c + 1]! - prevOffsets[c]! === dstEnd - dst) {
        const src = prevOffsets[c]!;
        for (let k = 0; k < dstEnd - dst; k++) {
          newIds[dst + k] = prevIds[src + k]!;
          newWeights[dst + k] = prevWeights[src + k]!;
        }
      } else {
        newIds[dst] = langArr[c]!;
        newWeights[dst] = 255;
      }
      continue;
    }
    const ownIdx = owner[c]!;
    const src = sOffsets[ownIdx]!;
    const cnt = dstEnd - dst;
    langArr[c] = sIds[src]!;
    for (let k = 0; k < cnt; k++) {
      newIds[dst + k] = sIds[src + k]!;
      newWeights[dst + k] = sWeights[src + k]!;
    }
  }

  cells.languageShareOffsets = newOffsets;
  cells.languageShareIds = newIds;
  cells.languageShareWeights = newWeights;
}

/**
 * Phase B (Stage 5): Assigns liturgical languages, country official languages, Phase 1 spoken
 * settlement language shares, and cell CSR projections.
 */
export function generateLanguagesSpread(state: WorldState): void {
  if (state.languages.length === 0 && state.cultures.length > 0) {
    seedLanguages(state);
  }
  if (state.languages.length === 0) {
    projectLanguagesToCells(state);
    return;
  }
  const rng = createPrng(deriveSeed(state.meta.worldSeed, 'stage:languages:spread'));
  const graph = buildSettlementGraph(state, false);
  assignLiturgicalLanguages(state);
  assignOfficialLanguages(state, rng);
  computeSpokenLanguageShares(state, graph);
  projectLanguagesToCells(state);
}
