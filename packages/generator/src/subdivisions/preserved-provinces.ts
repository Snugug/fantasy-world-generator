import { detCos, detPow } from '../det-math.js';
import { MinHeap } from '../min-heap.js';
import { cloneBuiltInNamebases } from '../namebases.js';
import { BIOME_MULT_TABLE } from './assign-greedy-tint-indices.js';
import type { GenerateSubdivisionsArgs } from './generate-subdivisions-args.js';
import {
  createPrng,
  degToRad,
  deriveSeed,
  deriveSubdivisionColorHex,
  PIN_MUNICIPALITY,
  PIN_PROVINCE,
  type Polity,
  type Province,
  type Settlement,
} from '@fantasy-maps/core';

/** Part of `generateSubdivisions`: `meta`, `mesh`, `cells`, `polities`, `settlements`, `n` and what goes with them. */
export function subdivisionsPreservedProvinces(args: GenerateSubdivisionsArgs) {
  const { state } = args;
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
  const maxReservedMuniId = { now: 0 };
  for (let c = 0; c < n; c++) {
    const pin = pinArr[c]!;
    if ((pin & PIN_PROVINCE) !== 0) {
      const id = provArr[c]!;
      if (id > maxReservedProvId) maxReservedProvId = id;
    }
    if ((pin & PIN_MUNICIPALITY) !== 0) {
      const id = muniArr[c]!;
      if (id > maxReservedMuniId.now) maxReservedMuniId.now = id;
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
  return {
    bestCost, cachedEdgeCost, cellLat, cellLon, cellStaticMult, cosLatArr, cultArr, degToMeters, dryMask, elevArr, heap, maxProvId,
    maxReservedMuniId, muniArr, n, nbIds, nbOffsets, pinArr, polArr, polities, polityById, preservedProvinces, provArr, provById,
    provSeatCellArr, provinces, provincesByPolity, radiusM, rng, settlementById, settlements,
  };
}

export type SubdivisionsPreservedProvinces = ReturnType<typeof subdivisionsPreservedProvinces>;
