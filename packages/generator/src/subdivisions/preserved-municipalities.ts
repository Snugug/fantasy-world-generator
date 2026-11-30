import { haversineMeters } from '../det-geo.js';
import { resolveCultureLanguageNamebase } from '../languages.js';
import { generateProvinceName } from '../naming.js';
import { assignGreedyTintIndices } from './assign-greedy-tint-indices.js';
import type { GenerateSubdivisionsArgs } from './generate-subdivisions-args.js';
import type { SubdivisionsPreservedProvinces } from './preserved-provinces.js';
import { deriveSubdivisionColorHex, type Municipality, PIN_MUNICIPALITY, PIN_PROVINCE, type Settlement } from '@fantasy-maps/core';

/**
 * Part of `generateSubdivisions`: `isBorderProv`, `provAdjacency`, `usedProvinceNames`, `preservedMunicipalities`, `preservedMuniSeatIds`, `nextMuniId` and what goes with them.
 */
export function subdivisionsPreservedMunicipalities(args: GenerateSubdivisionsArgs, preservedProvincesPart: SubdivisionsPreservedProvinces) {
  const { state } = args;
  const {
    bestCost, cachedEdgeCost, cellLat, cellLon, cellStaticMult, cosLatArr, cultArr, degToMeters, dryMask, elevArr, heap, maxProvId,
    maxReservedMuniId, muniArr, n, nbIds, nbOffsets, pinArr, polArr, polities, polityById, preservedProvinces, provArr, provById,
    provSeatCellArr, provinces, provincesByPolity, radiusM, rng, settlementById, settlements,
  } = preservedProvincesPart;
  // Island / exclave fallback + water/unclaimed cleanup
  for (let c = 0; c < n; c++) {
    if ((pinArr[c]! & PIN_PROVINCE) !== 0) continue;
    if (dryMask[c] === 0) {
      provArr[c] = 0;
      continue;
    }
    const pid = polArr[c]!;
    if (pid === 0) {
      provArr[c] = 0;
      continue;
    }
    if (provArr[c] === 0) {
      const pProvs = provincesByPolity.get(pid);
      if (!pProvs || pProvs.length === 0) continue;
      let bestId = 0;
      let bestDist = Infinity;
      const lonC = cellLon[c]!;
      const latC = cellLat[c]!;
      for (const prov of pProvs) {
        const sc = provSeatCellArr[prov.id]!;
        if (sc < 0) continue;
        const d = haversineMeters(lonC, latC, cellLon[sc]!, cellLat[sc]!, radiusM);
        if (d < bestDist || (d === bestDist && prov.id < bestId)) {
          bestDist = d;
          bestId = prov.id;
        }
      }
      if (bestId > 0) {
        provArr[c] = bestId;
      }
    }
  }
  // Border detection + intra-polity province adjacency
  const isBorderProv = new Uint8Array(maxProvId + 1);
  const provAdjacency = new Map<number, Set<number>>();
  for (const prov of provinces) provAdjacency.set(prov.id, new Set());
  for (let c = 0; c < n; c++) {
    if (dryMask[c] === 0) continue;
    const pA = provArr[c]!;
    if (pA === 0) continue;
    const polA = polArr[c]!;
    const ns = nbOffsets[c]!;
    const ne = nbOffsets[c + 1]!;
    for (let i = ns; i < ne; i++) {
      const nb = nbIds[i]!;
      if (dryMask[nb] === 0) continue;
      const polB = polArr[nb]!;
      if (polB > 0 && polB !== polA) {
        if (pA <= maxProvId) isBorderProv[pA] = 1;
      } else if (polB === polA) {
        const pB = provArr[nb]!;
        if (pB > 0 && pB !== pA) {
          provAdjacency.get(pA)?.add(pB);
          provAdjacency.get(pB)?.add(pA);
        }
      }
    }
  }
  for (const [pid, pProvs] of provincesByPolity.entries()) {
    const capProv = pProvs.find((p) => p.isCapitalProvince) ?? pProvs[0] ?? null;
    assignGreedyTintIndices(pProvs, provAdjacency, capProv ? capProv.id : null);
    for (const prov of pProvs) {
      if (!prov.pinned) {
        prov.colorHex = deriveSubdivisionColorHex(pid, prov.tintIndex, 'province');
      }
    }
  }
  const usedProvinceNames = new Set<string>(polities.map((p) => p.name));
  for (const prov of preservedProvinces) {
    usedProvinceNames.add(prov.name);
  }
  for (const prov of provinces) {
    if (prov.pinned) continue;
    const pol = polityById.get(prov.polityId);
    const seat = settlementById.get(prov.seatSettlementId);
    if (!pol || !seat) continue;
    const seatCulture = seat.cultureId > 0 ? seat.cultureId : cultArr[seat.cellId]!;
    const namebase = resolveCultureLanguageNamebase(state, seatCulture);
    const isCityState =
      pol.name.startsWith('Free City') && (provincesByPolity.get(pol.id)?.length ?? 0) === 1;
    const named = generateProvinceName(namebase, pol.regime, seat.name, rng, {
      isCapitalProvince: prov.isCapitalProvince,
      isBorderProvince: isBorderProv[prov.id] === 1,
      isCityState,
      usedNames: usedProvinceNames,
    });
    prov.name = named.name;
    prov.form = named.form;
    prov.fullName = named.fullName;
  }
  // =========================================================================
  // Phase 2 — Unified Multi-Source Municipality Partition (strictly within province)
  // =========================================================================
  const preservedMunicipalities: Municipality[] = [];
  const preservedMuniSeatIds = new Set<number>();
  for (const prev of state.municipalities ?? []) {
    if (!prev.pinned) continue;
    const parentProv = provById.get(prev.provinceId);
    const seat = settlementById.get(prev.seatSettlementId);
    if (!parentProv || !seat || provArr[seat.cellId] !== parentProv.id) continue;
    preservedMunicipalities.push(prev);
    preservedMuniSeatIds.add(prev.seatSettlementId);
    if (prev.id > maxReservedMuniId.now) maxReservedMuniId.now = prev.id;
  }
  let nextMuniId = maxReservedMuniId.now + 1;
  const municipalSeatsByProv = new Map<number, Settlement[]>();
  for (const s of settlements) {
    if (s.administrativeTier !== 'municipal' || s.polityId <= 0) continue;
    const pId = provArr[s.cellId]!;
    if (pId === 0) continue;
    let list = municipalSeatsByProv.get(pId);
    if (!list) {
      list = [];
      municipalSeatsByProv.set(pId, list);
    }
    list.push(s);
  }
  const municipalities: Municipality[] = [...preservedMunicipalities];
  const municipalitiesByProv = new Map<number, Municipality[]>();
  for (const m of preservedMunicipalities) {
    let list = municipalitiesByProv.get(m.provinceId);
    if (!list) {
      list = [];
      municipalitiesByProv.set(m.provinceId, list);
    }
    list.push(m);
  }
  for (const prov of provinces) {
    let list = municipalitiesByProv.get(prov.id);
    if (!list) {
      list = [];
      municipalitiesByProv.set(prov.id, list);
    }
    const usedSeatIds = new Set<number>(list.map((m) => m.seatSettlementId));
    const usedSeatCells = new Set<number>();
    for (const m of list) {
      const s = settlementById.get(m.seatSettlementId);
      if (s) usedSeatCells.add(s.cellId);
    }

    const anchors: Settlement[] = [];
    const pushMuniAnchor = (s: Settlement | undefined): void => {
      if (!s || usedSeatIds.has(s.id) || usedSeatCells.has(s.cellId)) return;
      if (provArr[s.cellId] !== prov.id && s.id !== prov.seatSettlementId) return;
      usedSeatIds.add(s.id);
      usedSeatCells.add(s.cellId);
      anchors.push(s);
    };

    const provSeat = settlementById.get(prov.seatSettlementId);
    pushMuniAnchor(provSeat);
    const localMunicipals = (municipalSeatsByProv.get(prov.id) ?? []).sort((a, b) => a.id - b.id);
    for (const s of localMunicipals) {
      pushMuniAnchor(s);
    }

    for (const seat of anchors) {
      if (preservedMuniSeatIds.has(seat.id)) continue;
      const muni: Municipality = {
        id: nextMuniId++,
        polityId: prov.polityId,
        provinceId: prov.id,
        seatSettlementId: seat.id,
        name: '',
        form: '',
        fullName: '',
        colorHex: deriveSubdivisionColorHex(prov.polityId, 0, 'municipality'),
        tintIndex: 0,
        pinned: false,
      };
      municipalities.push(muni);
      list.push(muni);
    }
  }
  municipalities.sort((a, b) => a.id - b.id);
  const maxMuniId = municipalities.length > 0 ? municipalities[municipalities.length - 1]!.id : 0;
  const muniProvArr = new Uint16Array(maxMuniId + 1);
  const muniSeatCellArr = new Int32Array(maxMuniId + 1);
  muniSeatCellArr.fill(-1);
  for (const muni of municipalities) {
    muniProvArr[muni.id] = muni.provinceId;
    const seat = settlementById.get(muni.seatSettlementId);
    if (seat) {
      muniSeatCellArr[muni.id] = seat.cellId;
    }
  }
  for (let c = 0; c < n; c++) {
    if ((pinArr[c]! & PIN_MUNICIPALITY) === 0) {
      muniArr[c] = 0;
    }
  }
  bestCost.fill(1e15);
  const ownerMuni = new Uint16Array(n);
  for (const muni of municipalities) {
    const seatCell = muniSeatCellArr[muni.id]!;
    if (
      seatCell < 0 ||
      dryMask[seatCell] === 0 ||
      provArr[seatCell] !== muni.provinceId ||
      (pinArr[seatCell]! & PIN_MUNICIPALITY) !== 0 ||
      ownerMuni[seatCell] !== 0
    ) {
      continue;
    }
    bestCost[seatCell] = 0;
    ownerMuni[seatCell] = muni.id;
    muniArr[seatCell] = muni.id;
    heap.push(seatCell, 0);
  }
  while (heap.size > 0) {
    const curCost = heap.peekKey();
    const cur = heap.popId();
    if (curCost > bestCost[cur]! + 1e-4) continue;

    const muniId = ownerMuni[cur]!;
    const provId = muniProvArr[muniId]!;
    if (provId === 0) continue;

    const ns = nbOffsets[cur]!;
    const ne = nbOffsets[cur + 1]!;
    const lonCur = cellLon[cur]!;
    const latCur = cellLat[cur]!;
    const cosCur = cosLatArr[cur]!;
    const elevFrom = elevArr[cur]! > 0 ? elevArr[cur]! : 0;

    for (let i = ns; i < ne; i++) {
      const nb = nbIds[i]!;
      if (dryMask[nb] === 0 || provArr[nb] !== provId || (pinArr[nb]! & PIN_MUNICIPALITY) !== 0) {
        continue;
      }

      let baseCost = cachedEdgeCost[i]!;
      if (baseCost === 0) {
        const dLatM = (cellLat[nb]! - latCur) * degToMeters;
        const dLonM = (cellLon[nb]! - lonCur) * degToMeters * (cosCur + cosLatArr[nb]!) * 0.5;
        const stepDist = Math.sqrt(dLonM * dLonM + dLatM * dLatM);
        const elevTo = elevArr[nb]!;
        const climb = elevTo >= elevFrom ? elevTo - elevFrom : elevFrom - elevTo;
        let elevFactor: number;
        if (elevTo <= 550) {
          elevFactor = 0.85 + climb / 900;
        } else if (elevTo <= 1300) {
          elevFactor = 1.15 + (elevTo - 550) / 650 + climb / 750;
        } else {
          elevFactor = Math.min(8.0, 3.6 + (elevTo - 1300) / 360 + climb / 500);
        }
        baseCost = Math.max(1e-3, stepDist * elevFactor * cellStaticMult[nb]!);
        cachedEdgeCost[i] = baseCost;
      }

      const nextCost = curCost + baseCost;
      if (nextCost < bestCost[nb]!) {
        bestCost[nb] = nextCost;
        ownerMuni[nb] = muniId;
        muniArr[nb] = muniId;
        heap.push(nb, nextCost);
      }
    }
  }
  return { muniSeatCellArr, municipalities, municipalitiesByProv, preservedMunicipalities };
}

export type SubdivisionsPreservedMunicipalities = ReturnType<typeof subdivisionsPreservedMunicipalities>;
