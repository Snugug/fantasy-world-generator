import { haversineMeters } from '../det-geo.js';
import { generateMunicipalityName } from '../naming.js';
import { assignGreedyTintIndices } from './assign-greedy-tint-indices.js';
import type { GenerateSubdivisionsArgs } from './generate-subdivisions-args.js';
import type { SubdivisionsPreservedMunicipalities } from './preserved-municipalities.js';
import type { SubdivisionsPreservedProvinces } from './preserved-provinces.js';
import { deriveSubdivisionColorHex, PIN_MUNICIPALITY } from '@fantasy-maps/core';

/** Part of `generateSubdivisions`: `muniAdjacency`, `usedMuniNames`. */
export function subdivisionsMuniAdjacency(
  args: GenerateSubdivisionsArgs, preservedProvincesPart: SubdivisionsPreservedProvinces,
  preservedMunicipalitiesPart: SubdivisionsPreservedMunicipalities,
) {
  const { state } = args;
  const {
    cellLat, cellLon, dryMask, muniArr, n, nbIds, nbOffsets, pinArr, polityById, provArr, provinces, radiusM, rng, settlementById,
    settlements,
  } = preservedProvincesPart;
  const { muniSeatCellArr, municipalities, municipalitiesByProv, preservedMunicipalities } = preservedMunicipalitiesPart;
  // Same-province exclave/island fallback + water/unclaimed cleanup
  for (let c = 0; c < n; c++) {
    if ((pinArr[c]! & PIN_MUNICIPALITY) !== 0) continue;
    if (dryMask[c] === 0) {
      muniArr[c] = 0;
      continue;
    }
    const provId = provArr[c]!;
    if (provId === 0) {
      muniArr[c] = 0;
      continue;
    }
    if (muniArr[c] === 0) {
      const pMunis = municipalitiesByProv.get(provId);
      if (!pMunis || pMunis.length === 0) continue;
      let bestId = 0;
      let bestDist = Infinity;
      const lonC = cellLon[c]!;
      const latC = cellLat[c]!;
      for (const muni of pMunis) {
        const sc = muniSeatCellArr[muni.id]!;
        if (sc < 0) continue;
        const d = haversineMeters(lonC, latC, cellLon[sc]!, cellLat[sc]!, radiusM);
        if (d < bestDist || (d === bestDist && muni.id < bestId)) {
          bestDist = d;
          bestId = muni.id;
        }
      }
      if (bestId > 0) {
        muniArr[c] = bestId;
      }
    }
  }
  // Intra-province municipality adjacency & 6-color greedy tinting
  const muniAdjacency = new Map<number, Set<number>>();
  for (const muni of municipalities) muniAdjacency.set(muni.id, new Set());
  for (let c = 0; c < n; c++) {
    if (dryMask[c] === 0) continue;
    const mA = muniArr[c]!;
    if (mA === 0) continue;
    const pA = provArr[c]!;
    const ns = nbOffsets[c]!;
    const ne = nbOffsets[c + 1]!;
    for (let i = ns; i < ne; i++) {
      const nb = nbIds[i]!;
      if (dryMask[nb] === 0 || provArr[nb] !== pA) continue;
      const mB = muniArr[nb]!;
      if (mB > 0 && mB !== mA) {
        muniAdjacency.get(mA)?.add(mB);
        muniAdjacency.get(mB)?.add(mA);
      }
    }
  }
  for (const prov of provinces) {
    const pMunis = municipalitiesByProv.get(prov.id);
    if (!pMunis || pMunis.length === 0) continue;
    const homeMuni = pMunis.find((m) => m.seatSettlementId === prov.seatSettlementId) ?? pMunis[0]!;
    assignGreedyTintIndices(pMunis, muniAdjacency, homeMuni.id);
    for (const muni of pMunis) {
      if (!muni.pinned) {
        muni.colorHex = deriveSubdivisionColorHex(prov.polityId, muni.tintIndex, 'municipality');
      }
    }
  }
  const usedMuniNames = new Set<string>(preservedMunicipalities.map((m) => m.name));
  for (const muni of municipalities) {
    if (muni.pinned) continue;
    const pol = polityById.get(muni.polityId);
    const seat = settlementById.get(muni.seatSettlementId);
    if (!pol || !seat) continue;
    const named = generateMunicipalityName(pol.regime, seat.name, rng, {
      isCapital: seat.administrativeTier === 'capital',
      isProvincialSeat: seat.administrativeTier === 'provincial',
      usedNames: usedMuniNames,
    });
    muni.name = named.name;
    muni.form = named.form;
    muni.fullName = named.fullName;
  }
  // =========================================================================
  // Phase 3 — Settlement Back-Reference Sync
  // =========================================================================
  for (const s of settlements) {
    if (s.polityId > 0) {
      s.provinceId = provArr[s.cellId]!;
      s.municipalityId = muniArr[s.cellId]!;
    } else {
      s.provinceId = 0;
      s.municipalityId = 0;
    }
  }
  state.provinces = provinces;
  state.municipalities = municipalities;
}

export type SubdivisionsMuniAdjacency = ReturnType<typeof subdivisionsMuniAdjacency>;
