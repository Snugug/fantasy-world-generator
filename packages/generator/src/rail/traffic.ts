// Rail traffic assigned again once the roads rail made are paved.
import { haversineMeters } from '../det-geo.js';
import { MODE_COST_PER_TONNE_KM, type TrafficByClass } from '../economy-trade.js';
import { scaleTraffic } from '../land-routes.js';
import { buildRailEconomy, railJourneyCost, shareByRail } from '../rail-economics.js';
import type { Route, WorldState } from '@fantasy-maps/core';

/**
 * Re-assigns `traffic.trade` and `traffic.administrative` on unpinned rail routes after road paving
 * (`paveForRail`) updates base-route surfaces so rail traffic matches the final transport graph.
 */
export function refreshRailTraffic(state: WorldState, routes: ReadonlyArray<Route>): void {
  const railRoutes = routes.filter((r) => r.medium === 'rail');
  if (railRoutes.length === 0) return;
  const baseRoutes = routes.filter(
    (r) => r.toRuralSiteId === undefined && (r.medium === 'land' || r.medium === 'sea' || r.medium === 'river'),
  );
  const economy = buildRailEconomy(state, baseRoutes);
  const { mesh, meta } = state;
  const R = meta.planetRadiusMeters;
  const links = new Map<number, Array<[number, number]>>();
  for (const r of railRoutes) {
    let m = 0;
    if (r.cellPath.length >= 2) {
      for (let i = 0; i + 1 < r.cellPath.length; i++) {
        const u = r.cellPath[i]!;
        const v = r.cellPath[i + 1]!;
        m += haversineMeters(mesh.cellLon[u]!, mesh.cellLat[u]!, mesh.cellLon[v]!, mesh.cellLat[v]!, R);
      }
    } else {
      for (let i = 2; i < r.coordinates.length; i += 2) {
        m += haversineMeters(r.coordinates[i - 2]!, r.coordinates[i - 1]!, r.coordinates[i]!, r.coordinates[i + 1]!, R);
      }
    }
    if (m <= 0) continue;
    (links.get(r.fromSettlementId) ?? links.set(r.fromSettlementId, []).get(r.fromSettlementId)!).push([r.toSettlementId, m]);
    (links.get(r.toSettlementId) ?? links.set(r.toSettlementId, []).get(r.toSettlementId)!).push([r.fromSettlementId, m]);
  }
  // Best single-hop feeder from any non-station settlement to an adjacent rail station, matching
  // the feeder model used by `upgradeStationFeeders` (`railFeederTonnes`).
  const nearestStation = new Map<number, { stationId: number; legCost: number }>();
  for (const r of baseRoutes) {
    const mode = r.medium === 'land' ? r.surface : r.medium;
    const rate = mode && mode in MODE_COST_PER_TONNE_KM ? MODE_COST_PER_TONNE_KM[mode as keyof typeof MODE_COST_PER_TONNE_KM] : null;
    if (rate === null) continue;
    let km = 0;
    for (let i = 2; i < r.coordinates.length; i += 2) {
      km += haversineMeters(r.coordinates[i - 2]!, r.coordinates[i - 1]!, r.coordinates[i]!, r.coordinates[i + 1]!, R) / 1000;
    }
    const legCost = km * rate;
    for (const [sId, stId] of [
      [r.fromSettlementId, r.toSettlementId],
      [r.toSettlementId, r.fromSettlementId],
    ] as const) {
      if (links.has(sId) || !links.has(stId)) continue;
      const cur = nearestStation.get(sId);
      if (!cur || legCost < cur.legCost) nearestStation.set(sId, { stationId: stId, legCost });
    }
  }
  const railMetersCache = new Map<number, { meters: Map<number, number>; via: Map<number, number> }>();
  const railMetersOver = (from: number): { meters: Map<number, number>; via: Map<number, number> } => {
    const cached = railMetersCache.get(from);
    if (cached) return cached;
    const meters = new Map<number, number>([[from, 0]]);
    const via = new Map<number, number>();
    const done = new Set<number>();
    for (;;) {
      let u = -1;
      let d = Infinity;
      for (const [id, m] of meters) {
        if (!done.has(id) && (m < d || (m === d && id < u))) {
          d = m;
          u = id;
        }
      }
      if (u < 0) break;
      done.add(u);
      for (const [v, m] of links.get(u) ?? []) {
        if ((meters.get(v) ?? Infinity) > d + m) {
          meters.set(v, d + m);
          via.set(v, u);
        }
      }
    }
    const res = { meters, via };
    railMetersCache.set(from, res);
    return res;
  };
  const carriedByPair = new Map<string, TrafficByClass>();
  for (const p of economy.pairs) {
    const stA = links.has(p.a) ? { stationId: p.a, legCost: 0 } : nearestStation.get(p.a);
    const stB = links.has(p.b) ? { stationId: p.b, legCost: 0 } : nearestStation.get(p.b);
    if (!stA || !stB || stA.stationId === stB.stationId) continue;
    const search = railMetersOver(stA.stationId);
    const meters = search.meters.get(stB.stationId);
    if (meters === undefined) continue;
    const byRail = p.tonnes * shareByRail(stA.legCost + stB.legCost + railJourneyCost(meters / 1000), p.presentCost);
    if (!(byRail > 0)) continue;
    for (let at = stB.stationId; at !== stA.stationId; ) {
      const before = search.via.get(at)!;
      const key = `${Math.min(before, at)}:${Math.max(before, at)}`;
      const t = carriedByPair.get(key) ?? carriedByPair.set(key, { market: 0, goods: 0, state: 0 }).get(key)!;
      t[p.cls] += byRail;
      at = before;
    }
  }
  for (const r of railRoutes) {
    if (r.pinned) continue;
    const key = `${Math.min(r.fromSettlementId, r.toSettlementId)}:${Math.max(r.fromSettlementId, r.toSettlementId)}`;
    const carried = carriedByPair.get(key);
    const nextTrade = scaleTraffic((carried?.market ?? 0) + (carried?.goods ?? 0), economy.busiestTonnes);
    const nextAdm = scaleTraffic(carried?.state ?? 0, economy.busiestTonnes);
    if (r.sharedSpans?.length) {
      r.traffic.trade = Math.max(r.traffic.trade, nextTrade);
      r.traffic.administrative = Math.max(r.traffic.administrative, nextAdm);
    } else {
      r.traffic.trade = nextTrade;
      r.traffic.administrative = nextAdm;
    }
  }
}
