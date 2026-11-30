import { bulkExporterIds } from '../bulk-exporters.js';
import { haversineMeters } from '../det-geo.js';
import { detCos } from '../det-math.js';
import { isDryLandCell } from './dry-land.js';
import type { RailPlanArgs } from './plan-args.js';
import type { PlanDefects } from './plan-defects.js';
import type { PlanEconomy } from './plan-economy.js';
import type { PlanPaths } from './plan-paths.js';
import type { PlanReport, PlanWorld } from './plan-world.js';
import { DEG_TO_RAD, RAIL_NETWORK_RULES, RAIL_PLAN_RULES } from './rules.js';
import type { Settlement } from '@fantasy-maps/core';

export interface CallNeed {
  s: Settlement;
  /** 'adjacent': in a cell next to the line; 'seat': a seat within two cells; 'near': a calling place within callKm. */
  how: 'adjacent' | 'seat' | 'near' | 'soft';
  /** Index of the nearest cell of the line. */
  at: number;
}
/** Where a line may end and must call: seats, ports, exporters, the places it passes, and the gap corridors between stations. */
export function planCalls(
  args: RailPlanArgs, reportPart: PlanReport, worldPart: PlanWorld, pathsPart: PlanPaths, defectsPart: PlanDefects,
  economyPart: PlanEconomy,
) {
  const { memo, state, waterPortIds } = args;
  const { mesh } = reportPart;
  const { R, dist, heMetrics, isNeighbour, landComp, settlementByCell, settlementCells, stationable } = worldPart;
  const { meshRing2 } = pathsPart;
  const { corridorAround } = defectsPart;
  const { pavedKm } = economyPart;
  /** Cells no farther from `a` and `b` together than a line of the longest allowed detour could reach. */
  const gapCorridor = (a: Settlement, b: Settlement): Uint8Array => {
    // The same for the same two places whenever it is asked for: kept (it is only read).
    const key = `${a.id}>${b.id}`;
    let kept = memo.corridor.get(key);
    if (!kept) {
      memo.corridor.set(key, (kept = gapCorridorOf(a, b)));
      keptCorridors.add(kept);
    }
    return kept;
  };
  const keptCorridors = (memo.keptCorridors ??= new WeakSet<Uint8Array>());
  const bandsWithin = (memo.bandsWithin ??= new WeakMap<Uint8Array, WeakMap<Uint8Array, Uint8Array>>());
  const gapCorridorOf = (a: Settlement, b: Settlement): Uint8Array => {
    const mask = new Uint8Array(mesh.cellCount);
    const reach = RAIL_NETWORK_RULES.maxStretchDetour * dist(a, b) + 2 * cellKm * 1000;
    const queue = [a.cellId];
    mask[a.cellId] = 1;
    for (let i = 0; i < queue.length; i++) {
      const c = queue[i]!;
      const e = mesh.cellNeighborOffsets[c + 1]!;
      for (let k = mesh.cellNeighborOffsets[c]!; k < e; k++) {
        const nb = mesh.cellNeighborIds[k]!;
        if (mask[nb] === 1) continue;
        const lon = mesh.cellLon[nb]!;
        const lat = mesh.cellLat[nb]!;
        if (haversineMeters(a.lon, a.lat, lon, lat, R) + haversineMeters(lon, lat, b.lon, b.lat, R) > reach) continue;
        mask[nb] = 1;
        queue.push(nb);
      }
    }
    mask[b.cellId] = 1;
    return mask;
  };
  // =============================================================================================
  // Rail round 5: the mature network is planned top-down, once, whatever the maturity; the plan is
  // cut into an ordered build list, and `railMaturity` shows the part of that list that fits.
  // =============================================================================================
  const RULES = RAIL_PLAN_RULES;
  const bulkIds = bulkExporterIds(state, landComp);
  const pavedOnLand = new Map<number, number>();
  for (const [key, km] of pavedKm) {
    const land = Number(key.split(':')[1]);
    pavedOnLand.set(land, (pavedOnLand.get(land) ?? 0) + km);
  }
  const hasPaved = (polityId: number, land: number): boolean => (pavedKm.get(`${polityId}:${land}`) ?? 0) > 0;
  const isSeat = (s: Settlement): boolean => s.administrativeTier === 'capital' || s.administrativeTier === 'provincial';
  /** A place a line may end at: a capital, a provincial seat, a bulk exporter, or a port town. */
  const isLineEnd = (s: Settlement): boolean =>
    isSeat(s) || bulkIds.has(s.id) || (waterPortIds.has(s.id) && s.administrativeTier !== 'none');
  /** A seat or a town large enough that a line within callKm of it calls there. */
  const isCallingPlace = (s: Settlement): boolean => isSeat(s) || s.population >= RULES.callPopulation;
  // Mean length of a step between neighbouring land cells, km (13–15 km on a 3,200 km map).
  let stepSum = 0;
  let stepCount = 0;
  for (let he = 0; he < heMetrics.distMeters.length; he += 7) {
    const u = heMetrics.origin[he]!;
    const v = mesh.cellNeighborIds[he]!;
    if (!isDryLandCell(state, u) || !isDryLandCell(state, v)) continue;
    stepSum += haversineMeters(mesh.cellLon[u]!, mesh.cellLat[u]!, mesh.cellLon[v]!, mesh.cellLat[v]!, R);
    stepCount++;
  }
  const cellKm = stepCount > 0 ? stepSum / stepCount / 1000 : 15;
  const KM_PER_DEG = (Math.PI / 180) * (R / 1000);
  const lonLatOf = (c: number): [number, number] => {
    const s = settlementByCell.get(c);
    return s ? [s.lon, s.lat] : [mesh.cellLon[c]!, mesh.cellLat[c]!];
  };
  /** Least distance, km, from the point (lon, lat) to the polyline through `path`'s cells. */
  const kmToPath = (lon: number, lat: number, path: ReadonlyArray<number>): number => {
    const cos = detCos(lat * DEG_TO_RAD);
    let best = Infinity;
    let px = 0;
    let py = 0;
    for (let i = 0; i < path.length; i++) {
      const [clon, clat] = lonLatOf(path[i]!);
      const x = (clon - lon) * cos * KM_PER_DEG;
      const y = (clat - lat) * KM_PER_DEG;
      if (i === 0) {
        best = Math.hypot(x, y);
      } else {
        const dx = x - px;
        const dy = y - py;
        const q = dx * dx + dy * dy;
        const t = q < 1e-12 ? 0 : Math.max(0, Math.min(1, -(px * dx + py * dy) / q));
        best = Math.min(best, Math.hypot(px + t * dx, py + t * dy));
      }
      px = x;
      py = y;
    }
    return best;
  };
  /** Settlements by cell for each landmass, for the checks below. */
  const settlementsOnLand = new Map<number, Settlement[]>();
  for (const s of stationable) {
    const land = landComp[s.cellId]!;
    if (land < 0) continue;
    (settlementsOnLand.get(land) ?? settlementsOnLand.set(land, []).get(land)!).push(s);
  }
  /**
   * The first settlement, along `path`, that the line passes without calling: any settlement in a
   * cell next to the line, a seat within two cells of it, or a seat or town of callPopulation or
   * more within callKm of it (measured with a margin on the cell line, since the drawn line cuts
   * corners). Settlements on the line are its stations.
   */
  const passedWithoutCall = (path: ReadonlyArray<number>, soft?: { ends: ReadonlyArray<Settlement>; skip: ReadonlySet<number> }): CallNeed | null =>
    placesPassed(path, soft)[0] ?? null;
  /** Every place `path` passes without calling (see passedWithoutCall), in order along it. */
  const placesPassed = (path: ReadonlyArray<number>, soft?: { ends: ReadonlyArray<Settlement>; skip: ReadonlySet<number> }): CallNeed[] => {
    const found: CallNeed[] = [];
    const onPath = new Set(path);
    const near = corridorAround(path, Math.max(2, Math.ceil((RULES.majorCallKm + cellKm) / cellKm)));
    const land = landComp[path[0]!]!;
    const ringOfPath = new Map<number, number>();
    path.forEach((c, i) => {
      for (const r of meshRing2(c)) if (!ringOfPath.has(r)) ringOfPath.set(r, i);
    });
    // Ends with no station of the line within junctionCallKm of them: a call near them is wanted.
    const softEnds: Settlement[] = [];
    if (soft) {
      for (const e of soft.ends) {
        const has = path.some((c, i) => i > 0 && i < path.length - 1 && settlementCells.has(c) && dist(settlementByCell.get(c)!, e) <= RULES.junctionCallKm * 1000);
        if (!has) softEnds.push(e);
      }
    }
    for (const s of settlementsOnLand.get(land) ?? []) {
      if (onPath.has(s.cellId) || near[s.cellId] !== 1) continue;
      let need: CallNeed | null = null;
      for (let i = 0; i < path.length && !need; i++) if (isNeighbour(path[i]!, s.cellId)) need = { s, how: 'adjacent', at: i };
      if (!need && isSeat(s) && ringOfPath.has(s.cellId)) need = { s, how: 'seat', at: ringOfPath.get(s.cellId)! };
      const isMajorPlace =
        s.administrativeTier === 'capital' || (s.population >= RULES.majorPopulation && (s.administrativeTier === 'provincial' || waterPortIds.has(s.id)));
      if (!need && isCallingPlace(s) && kmToPath(s.lon, s.lat, path) < (isMajorPlace ? RULES.majorCallKm : RULES.callPlanKm)) {
        let at = 0;
        let d = Infinity;
        path.forEach((c, i) => {
          const [lon, lat] = lonLatOf(c);
          const dd = haversineMeters(lon, lat, s.lon, s.lat, R);
          if (dd < d) (d = dd), (at = i);
        });
        need = { s, how: 'near', at };
      }
      if (!need && soft && !soft.skip.has(s.id) && ringOfPath.has(s.cellId) && softEnds.some((e) => dist(e, s) <= RULES.junctionCallKm * 1000 && dist(e, s) >= RULES.minSoftCallKm * 1000)) {
        let at = 0;
        let d = Infinity;
        path.forEach((c, i) => {
          const [lon, lat] = lonLatOf(c);
          const dd = haversineMeters(lon, lat, s.lon, s.lat, R);
          if (dd < d) (d = dd), (at = i);
        });
        need = { s, how: 'soft', at };
      }
      if (need) found.push(need);
    }
    return found.sort((p, q) => p.at - q.at || p.s.id - q.s.id);
  };
  /** Cells a line kept clear of `s` may not use (its neighbours; two rings for a seat; callKm for a calling place). */
  const clearanceOf = (s: Settlement): number[] => {
    const had = memo.clearance.get(s.id);
    if (had) return had;
    const out = new Set<number>([s.cellId]);
    for (const c of meshRing2(s.cellId)) {
      const [lon, lat] = lonLatOf(c);
      const km = haversineMeters(lon, lat, s.lon, s.lat, R) / 1000;
      if (isNeighbour(c, s.cellId) || isSeat(s) || (isCallingPlace(s) && km < RULES.callPlanKm + cellKm / 2)) out.add(c);
    }
    if (isCallingPlace(s)) {
      const wide = corridorAround([s.cellId], Math.ceil((RULES.callPlanKm + cellKm) / cellKm) + 1);
      for (let c = 0; c < mesh.cellCount; c++) {
        if (wide[c] !== 1 || out.has(c)) continue;
        if (haversineMeters(mesh.cellLon[c]!, mesh.cellLat[c]!, s.lon, s.lat, R) / 1000 < RULES.callPlanKm + cellKm / 2) out.add(c);
      }
    }
    const cellsOut = [...out].sort((x, y) => x - y);
    memo.clearance.set(s.id, cellsOut);
    return cellsOut;
  };
  /**
   * One line from `a` to `b` on new track of its own, kept to `band`, calling at every place it
   * passes (see passedWithoutCall): such a place is made a call, and the line is searched again
   * through all its calls as one alignment; a call it cannot make (the search cannot get through
   * it within the rules) is dropped and the line kept clear of that place instead. Returns the
   * cell path, or null when no line within the rules exists.
   */
  /** The places a line along `sketch` (cells from `a` to `b`) would pass and so call at, in order: the first calls to search it through. */
  const callsAlong = (sketch: ReadonlyArray<number>, a: Settlement, b: Settlement): Settlement[] => {
    const forward = sketch[0] === a.cellId ? sketch : sketch.slice().reverse();
    return placesPassed(forward)
      .filter((n) => n.s.id !== a.id && n.s.id !== b.id)
      .map((n) => n.s);
  };
  /** Why the last corridor search failed, for the plan report. */
  const corridorWhy = { now: '' };
  return {
    KM_PER_DEG, RULES, bandsWithin, bulkIds, cellKm, clearanceOf, corridorWhy, gapCorridor, hasPaved, isCallingPlace, isLineEnd, isSeat,
    keptCorridors, kmToPath, lonLatOf, passedWithoutCall, pavedOnLand, placesPassed, settlementsOnLand,
  };
}

export type PlanCalls = ReturnType<typeof planCalls>;
