import { applyWaterLaneTraffic, emitLandRoutes, recordRoadEconomy } from '../land-routes.js';
import { runRoadEconomy, type WaterLane } from '../road-economy.js';
import { generateTransportNetworks } from '../transport-networks.js';
import type { RoutesEmitSeaRoute } from './emit-sea-route.js';
import { polylineLengthMeters } from './find-sea-path.js';
import type { GenerateRoutesArgs } from './generate-routes-args.js';

/** Part of `generateRoutes`: `waterLanes`, `roadEconomy`, `land`. */
export function routesWaterLanes(args: GenerateRoutesArgs, emitSeaRoutePart: RoutesEmitSeaRoute) {
  const { opts, state } = args;
  const { landNetwork, meta, nextRouteId, riverThreshold, routes } = emitSeaRoutePart;
  // Road economy (§6.1 step 4): three passes of demand, traffic, cart and paved upgrades, growth.
  const waterLanes: WaterLane[] = [];
  for (const r of routes) {
    if (r.medium !== 'sea' && r.medium !== 'river') continue;
    waterLanes.push({
      fromSettlementId: r.fromSettlementId,
      toSettlementId: r.toSettlementId,
      lengthKm: (r.lengthMeters ?? polylineLengthMeters(r.coordinates, meta.planetRadiusMeters)) / 1000,
      mode: r.medium,
    });
  }
  const roadEconomy = runRoadEconomy(state, landNetwork, waterLanes, riverThreshold);
  recordRoadEconomy(state, roadEconomy);
  // Land routes with surface and traffic (§6.8); water lanes take trade and administrative traffic on the same scale.
  const land = emitLandRoutes(state, roadEconomy, nextRouteId.now);
  for (const r of land.routes) {
    routes.push(r);
    nextRouteId.now = Math.max(nextRouteId.now, r.id + 1);
  }
  applyWaterLaneTraffic(routes, roadEconomy, land.busiestTonnes);
  // Rail, airships and teleportation follow the roads and the transport-tech toggles (§6.9). A caller
  // may leave them for later (`completeTransportNetworks`), to show the world before rail is planned.
  if (opts.transport !== false) generateTransportNetworks(state, routes, 'rail');
  for (const r of routes) {
    if (r.lengthMeters === undefined) {
      r.lengthMeters = polylineLengthMeters(r.coordinates, meta.planetRadiusMeters);
    }
  }
  state.routes = routes;
}

export type RoutesWaterLanes = ReturnType<typeof routesWaterLanes>;
