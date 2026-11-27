import {
  BIOMES,
  PIN_MUNICIPALITY,
  PIN_PROVINCE,
  SUBDIVISION_TINT_COUNT,
  createPrng,
  degToRad,
  deriveSeed,
  deriveSubdivisionColorHex,
  type Municipality,
  type Polity,
  type Province,
  type Settlement,
  type WorldState,
} from '@fantasy-maps/core';
import { haversineMeters } from './det-geo.js';
import { detCos, detPow } from './det-math.js';
import { resolveCultureLanguageNamebase } from './languages.js';
import { MinHeap } from './min-heap.js';
import { cloneBuiltInNamebases } from './namebases.js';
import { generateMunicipalityName, generateProvinceName } from './naming.js';

const BIOME_MULT_TABLE: Float32Array = (() => {
  const arr = new Float32Array(BIOMES.length);
  for (let i = 0; i < BIOMES.length; i++) {
    const b = BIOMES[i]!;
    if (
      b === 'temperate-grassland' ||
      b === 'temperate-deciduous-forest' ||
      b === 'mediterranean-scrub' ||
      b === 'savanna'
    ) {
      arr[i] = 0.9;
    } else if (b === 'desert' || b === 'tundra' || b === 'wetland') {
      arr[i] = 1.75;
    } else if (b === 'ice' || b === 'alpine') {
      arr[i] = 3.2;
    } else {
      arr[i] = 1.0;
    }
  }
  return arr;
})();

function assignGreedyTintIndices<T extends { id: number; tintIndex: number; pinned: boolean }>(
  entities: readonly T[],
  adjacency: ReadonlyMap<number, ReadonlySet<number>>,
  anchorEntityId: number | null,
): void {
  const tintById = new Map<number, number>();
  for (const e of entities) {
    if (e.pinned) {
      tintById.set(e.id, e.tintIndex);
    }
  }
  if (anchorEntityId !== null && !tintById.has(anchorEntityId)) {
    const anchor = entities.find((e) => e.id === anchorEntityId);
    if (anchor) {
      anchor.tintIndex = 0;
      tintById.set(anchor.id, 0);
    }
  }

  const uncolored = entities
    .filter((e) => !tintById.has(e.id))
    .sort((a, b) => {
      const degDiff = (adjacency.get(b.id)?.size ?? 0) - (adjacency.get(a.id)?.size ?? 0);
      return degDiff !== 0 ? degDiff : a.id - b.id;
    });

  const neighborCounts = new Uint16Array(SUBDIVISION_TINT_COUNT);
  for (const e of uncolored) {
    neighborCounts.fill(0);
    const nbs = adjacency.get(e.id);
    if (nbs) {
      for (const nbId of nbs) {
        const nbTint = tintById.get(nbId);
        if (nbTint !== undefined && nbTint >= 0 && nbTint < SUBDIVISION_TINT_COUNT) {
          neighborCounts[nbTint] = neighborCounts[nbTint]! + 1;
        }
      }
    }

    let bestSlot = 0;
    let bestCount = neighborCounts[0]!;
    for (let slot = 0; slot < SUBDIVISION_TINT_COUNT; slot++) {
      const cnt = neighborCounts[slot]!;
      if (cnt === 0) {
        bestSlot = slot;
        break;
      }
      if (cnt < bestCount) {
        bestCount = cnt;
        bestSlot = slot;
      }
    }
    e.tintIndex = bestSlot;
    tintById.set(e.id, bestSlot);
  }
}

/**
 * Deterministically partitions every polity into nested `Province` (capital + provincial seats)
 * and `Municipality` (province seat + municipal seats) subdivisions, populating
 * `WorldCells.provinceId`, `WorldCells.municipalityId`, `WorldState.provinces`,
 * `WorldState.municipalities`, and settlement back-references.
 *
 * Uses two unified single-pass multi-source Dijkstras (`O(N log N)` total), engine-independent
 * `det-geo`/`det-math`, precomputed per-cell terrain/cosLat tables, and a dedicated
 * `stage:subdivisions` PRNG without perturbing prior stages.
 */
export function generateSubdivisions(state: WorldState): void {
  const { meta, mesh, cells, polities, settlements } = state;
  const n = mesh.cellCount;

  if (state.namebases.length === 0) {
    state.namebases = cloneBuiltInNamebases();
  }

  const rng = createPrng(deriveSeed(meta.worldSeed, 'stage:subdivisions'));
  const elevArr = cells.elevationMeters;
  const wbArr = cells.waterbodyId;
  const polArr = cells.polityId;
  const provArr = cells.provinceId;
  const muniArr = cells.municipalityId;
  const cultArr = cells.cultureId;
  const biomeArr = cells.biomeId;
  const fluxArr = cells.runoffFlux;
  const pinArr = cells.pinnedMask;
  const cellLon = mesh.cellLon;
  const cellLat = mesh.cellLat;
  const nbOffsets = mesh.cellNeighborOffsets;
  const nbIds = mesh.cellNeighborIds;
  const radiusM = meta.planetRadiusMeters;
  const degToMeters = (Math.PI / 180) * radiusM;

  const polityById = new Map<number, Polity>();
  for (const p of polities) polityById.set(p.id, p);

  const settlementById = new Map<number, Settlement>();
  for (const s of settlements) settlementById.set(s.id, s);

  const riverThreshold = Math.min(26, Math.max(9.5, 13.5 * detPow(Math.max(1, n) / 4000, -0.22)));
  const majorRiverFlux = riverThreshold * 1.5;
  const invMajorRiver2 = 1 / (majorRiverFlux * 2);

  // Precompute dry-land mask, cosLat (engine-independent detCos), and per-cell biome*river multiplier once
  const dryMask = new Uint8Array(n);
  const cosLatArr = new Float32Array(n);
  const cellStaticMult = new Float32Array(n);
  const dryCountByPolity = new Map<number, number>();
  let maxReservedProvId = 0;
  let maxReservedMuniId = 0;

  for (let c = 0; c < n; c++) {
    const pin = pinArr[c]!;
    if ((pin & PIN_PROVINCE) !== 0) {
      const id = provArr[c]!;
      if (id > maxReservedProvId) maxReservedProvId = id;
    }
    if ((pin & PIN_MUNICIPALITY) !== 0) {
      const id = muniArr[c]!;
      if (id > maxReservedMuniId) maxReservedMuniId = id;
    }
    if (elevArr[c]! >= 0 && wbArr[c] === -1) {
      dryMask[c] = 1;
      const pid = polArr[c]!;
      if (pid > 0) {
        dryCountByPolity.set(pid, (dryCountByPolity.get(pid) ?? 0) + 1);
        cosLatArr[c] = detCos(degToRad(cellLat[c]!));
        const bm = BIOME_MULT_TABLE[biomeArr[c]!] ?? 1.0;
        const flux = fluxArr[c]!;
        const rf = flux > majorRiverFlux ? Math.min(5.5, 3.2 + (flux - majorRiverFlux) * invMajorRiver2) : 1.0;
        cellStaticMult[c] = bm * rf;
      }
    }
  }

  // =========================================================================
  // Phase 1 — Unified Multi-Source Province Partition (strictly within polity)
  // =========================================================================
  const preservedProvinces: Province[] = [];
  const preservedProvSeatIds = new Set<number>();
  for (const prev of state.provinces ?? []) {
    if (!prev.pinned) continue;
    const pol = polityById.get(prev.polityId);
    const seat = settlementById.get(prev.seatSettlementId);
    if (!pol || !seat || seat.polityId !== pol.id) continue;
    preservedProvinces.push(prev);
    preservedProvSeatIds.add(prev.seatSettlementId);
    if (prev.id > maxReservedProvId) maxReservedProvId = prev.id;
  }

  let nextProvId = maxReservedProvId + 1;

  const settlementsByPolity = new Map<number, Settlement[]>();
  for (const s of settlements) {
    if (s.polityId <= 0) continue;
    let list = settlementsByPolity.get(s.polityId);
    if (!list) {
      list = [];
      settlementsByPolity.set(s.polityId, list);
    }
    list.push(s);
  }

  const provinces: Province[] = [...preservedProvinces];
  const provincesByPolity = new Map<number, Province[]>();
  for (const prov of preservedProvinces) {
    let list = provincesByPolity.get(prov.polityId);
    if (!list) {
      list = [];
      provincesByPolity.set(prov.polityId, list);
    }
    list.push(prov);
  }

  const sortedPolities = [...polities].sort((a, b) => a.id - b.id);
  for (const pol of sortedPolities) {
    if ((dryCountByPolity.get(pol.id) ?? 0) === 0) continue;
    const pSetts = settlementsByPolity.get(pol.id);
    if (!pSetts || pSetts.length === 0) continue;

    const cap = settlementById.get(pol.capitalSettlementId);
    const anchors: Settlement[] = [];
    const usedAnchorIds = new Set<number>();
    const usedAnchorCells = new Set<number>();

    for (const existing of provincesByPolity.get(pol.id) ?? []) {
      usedAnchorIds.add(existing.seatSettlementId);
      const seat = settlementById.get(existing.seatSettlementId);
      if (seat) usedAnchorCells.add(seat.cellId);
    }

    const pushAnchor = (s: Settlement | undefined): void => {
      if (!s || s.polityId !== pol.id) return;
      if (usedAnchorIds.has(s.id) || usedAnchorCells.has(s.cellId)) return;
      usedAnchorIds.add(s.id);
      usedAnchorCells.add(s.cellId);
      anchors.push(s);
    };

    if (cap && cap.polityId === pol.id) {
      pushAnchor(cap);
    }
    const provincials = pSetts
      .filter((s) => s.administrativeTier === 'provincial' && s.id !== pol.capitalSettlementId)
      .sort((a, b) => a.id - b.id);
    for (const s of provincials) {
      pushAnchor(s);
    }

    if (anchors.length === 0 && (provincesByPolity.get(pol.id)?.length ?? 0) === 0) {
      const fallback = [...pSetts].sort((a, b) => a.id - b.id)[0];
      pushAnchor(fallback);
    }

    let list = provincesByPolity.get(pol.id);
    if (!list) {
      list = [];
      provincesByPolity.set(pol.id, list);
    }
    const hasCapitalProvAlready = list.some((p) => p.isCapitalProvince);

    for (let i = 0; i < anchors.length; i++) {
      const seat = anchors[i]!;
      if (preservedProvSeatIds.has(seat.id)) continue;
      const isCapitalProvince =
        !hasCapitalProvAlready && (seat.id === pol.capitalSettlementId || (i === 0 && !cap));
      const prov: Province = {
        id: nextProvId++,
        polityId: pol.id,
        seatSettlementId: seat.id,
        name: '',
        form: '',
        fullName: '',
        colorHex: deriveSubdivisionColorHex(pol.id, 0, 'province'),
        tintIndex: 0,
        isCapitalProvince,
        pinned: false,
      };
      provinces.push(prov);
      list.push(prov);
    }
  }

  provinces.sort((a, b) => a.id - b.id);
  const maxProvId = provinces.length > 0 ? provinces[provinces.length - 1]!.id : 0;
  const provById = new Map<number, Province>();
  const provPolityArr = new Uint16Array(maxProvId + 1);
  const provCultureArr = new Uint16Array(maxProvId + 1);
  const provSeatCellArr = new Int32Array(maxProvId + 1);
  provSeatCellArr.fill(-1);

  for (const prov of provinces) {
    provById.set(prov.id, prov);
    provPolityArr[prov.id] = prov.polityId;
    const seat = settlementById.get(prov.seatSettlementId);
    if (seat) {
      provSeatCellArr[prov.id] = seat.cellId;
      provCultureArr[prov.id] = seat.cultureId > 0 ? seat.cultureId : cultArr[seat.cellId]!;
    }
  }

  for (let c = 0; c < n; c++) {
    if ((pinArr[c]! & PIN_PROVINCE) === 0) {
      provArr[c] = 0;
    }
  }

  const bestCost = new Float64Array(n);
  bestCost.fill(1e15);
  const ownerProv = new Uint16Array(n);
  const heap = new MinHeap();

  for (const prov of provinces) {
    const seatCell = provSeatCellArr[prov.id]!;
    if (
      seatCell < 0 ||
      dryMask[seatCell] === 0 ||
      polArr[seatCell] !== prov.polityId ||
      (pinArr[seatCell]! & PIN_PROVINCE) !== 0 ||
      ownerProv[seatCell] !== 0
    ) {
      continue;
    }
    bestCost[seatCell] = 0;
    ownerProv[seatCell] = prov.id;
    provArr[seatCell] = prov.id;
    heap.push(seatCell, 0);
  }

  // Cache per-directed-edge base step cost from Phase 1 to reuse verbatim in Phase 2 (0 = uncomputed)
  const cachedEdgeCost = new Float32Array(nbIds.length);

  while (heap.size > 0) {
    const curCost = heap.peekKey();
    const cur = heap.popId();
    if (curCost > bestCost[cur]! + 1e-4) continue;

    const provId = ownerProv[cur]!;
    const pid = provPolityArr[provId]!;
    if (pid === 0) continue;
    const seatCulture = provCultureArr[provId]!;

    const ns = nbOffsets[cur]!;
    const ne = nbOffsets[cur + 1]!;
    const lonCur = cellLon[cur]!;
    const latCur = cellLat[cur]!;
    const cosCur = cosLatArr[cur]!;
    const elevFrom = elevArr[cur]! > 0 ? elevArr[cur]! : 0;

    for (let i = ns; i < ne; i++) {
      const nb = nbIds[i]!;
      if (dryMask[nb] === 0 || polArr[nb] !== pid || (pinArr[nb]! & PIN_PROVINCE) !== 0) continue;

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

      const nbCulture = cultArr[nb]!;
      const stepCost =
        seatCulture > 0 && nbCulture > 0 && nbCulture !== seatCulture ? baseCost * 1.25 : baseCost;
      const nextCost = curCost + stepCost;
      if (nextCost < bestCost[nb]!) {
        bestCost[nb] = nextCost;
        ownerProv[nb] = provId;
        provArr[nb] = provId;
        heap.push(nb, nextCost);
      }
    }
  }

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
    if (prev.id > maxReservedMuniId) maxReservedMuniId = prev.id;
  }

  let nextMuniId = maxReservedMuniId + 1;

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

/**
 * Selective recompute entrypoint for Group 2 entity editing. Preserves pinned provinces,
 * pinned municipalities, and `PIN_PROVINCE` / `PIN_MUNICIPALITY` cell assignments.
 */
export function recomputeSubdivisions(state: WorldState): void {
  generateSubdivisions(state);
}
