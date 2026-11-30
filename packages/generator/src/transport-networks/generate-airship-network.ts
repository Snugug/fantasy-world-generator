// `generateAirshipNetwork`, `generateTeleportationNetwork`, `generateTransportNetworks`, `STAGES`.
import { haversineMeters } from '../det-geo.js';
import { roadComponents } from '../land-routes.js';
import { computeDryLandComponents } from '../road-graph.js';
import {
  buildBowedArcCoordinates,
  buildStraightLineCoordinates,
  computeCityMetrics,
  endpointsOf,
  generateRailNetwork,
  pairKey,
  pairsOf,
  TRANSPORT_NETWORK_ORDER,
  type TransportContext,
  type TransportNetwork,
} from './compute-city-metrics.js';
import { sharesRoadComponentWithAnother } from './upgrade-station-feeders.js';
import { DEFAULT_TRANSPORT_TECH, type Route, type Settlement, type WorldState } from '@fantasy-maps/core';

/**
 * Airship skyways (`'airship'`, surface: null, 20-vertex bowed arcs ~8% of chord).
 * - Skyports (owner's rule, §6.9): only at a settlement with a rail station; with rail switched
 *   off, only at a settlement sharing a road component with at least one other settlement. No
 *   fallback hands skyports out otherwise.
 * - Routing: pure point-to-point luxury gravity model across vast distances.
 */
function generateAirshipNetwork(state: WorldState, routes: Route[], ctx: TransportContext): void {
  const { meta, settlements, polities } = state;
  if (settlements.length < 4) return;
  const { orderedSettlements, landComp, diagMeters, cityMetrics } = ctx;
  const railConnectedSet = endpointsOf(routes, 'rail');
  const connectedPairs = pairsOf(routes, 'airship');

  const minCatchmentSpacing = diagMeters * 0.085;
  const onSharedRoad = sharesRoadComponentWithAnother(ctx.roadComponentOf);
  const meetsSkyportHierarchy = (s: Settlement): boolean =>
    ctx.tech.rail ? railConnectedSet.has(s.id) : onSharedRoad(s.id);

  const majorSkyportCandidates = orderedSettlements
    .filter((s) => {
      if (s.administrativeTier !== 'capital' && s.administrativeTier !== 'provincial') {
        return false;
      }
      if (!meetsSkyportHierarchy(s)) return false;
      const m = cityMetrics.get(s.id)!;
      return s.administrativeTier === 'capital' || (m.estPop >= 15_000 && m.estWealth >= 0.52);
    })
    .sort((a, b) => cityMetrics.get(b.id)!.mass - cityMetrics.get(a.id)!.mass || a.id - b.id);

  const majorSkyports: Settlement[] = [];
  const maxSkyports = Math.max(4, Math.min(9, Math.ceil(polities.length * 1.05)));
  for (const cand of majorSkyportCandidates) {
    if (majorSkyports.length >= maxSkyports) break;
    const cannibalized = majorSkyports.some(
      (existing) =>
        haversineMeters(cand.lon, cand.lat, existing.lon, existing.lat, meta.planetRadiusMeters) <
        minCatchmentSpacing,
    );
    if (!cannibalized) {
      majorSkyports.push(cand);
    }
  }

  interface SkywayGravityPair {
    a: Settlement;
    b: Settlement;
    gravity: number;
  }
  const gravityPairs: SkywayGravityPair[] = [];
  for (let i = 0; i < majorSkyports.length; i++) {
    const a = majorSkyports[i]!;
    const ma = cityMetrics.get(a.id)!;
    const compA = landComp[a.cellId]!;
    for (let j = i + 1; j < majorSkyports.length; j++) {
      const b = majorSkyports[j]!;
      const mb = cityMetrics.get(b.id)!;
      const compB = landComp[b.cellId]!;
      const dist = haversineMeters(a.lon, a.lat, b.lon, b.lat, meta.planetRadiusMeters);
      const crossesSeaOrUnrailed =
        compA !== compB || !(railConnectedSet.has(a.id) && railConnectedSet.has(b.id));

      // Minimum stage-length threshold: airships cross vast distances, not short carriage/train hops!
      const minStageDist = crossesSeaOrUnrailed ? diagMeters * 0.11 : diagMeters * 0.18;
      if (dist < minStageDist && majorSkyports.length >= 5) continue;

      const normD = Math.max(0.12, dist / Math.max(1, diagMeters));
      // Long-haul utility peaks across 25%..85% of map diagonal, with gentle d^-0.30 distance friction
      const stageFactor =
        normD < 0.22 ? 0.55 + (normD / 0.22) * 0.45 : Math.pow(normD / 0.35, -0.30);
      const barrierBonus = compA !== compB ? 1.38 : crossesSeaOrUnrailed ? 1.18 : 1.0;

      const gravity = ma.mass * mb.mass * stageFactor * barrierBonus;
      gravityPairs.push({ a, b, gravity });
    }
  }

  // Fallback if all skyports clustered on a tiny island < minStageDist
  if (gravityPairs.length < 3) {
    for (let i = 0; i < majorSkyports.length; i++) {
      for (let j = i + 1; j < majorSkyports.length; j++) {
        const a = majorSkyports[i]!;
        const b = majorSkyports[j]!;
        if (!gravityPairs.some((p) => p.a.id === a.id && p.b.id === b.id)) {
          const d = haversineMeters(a.lon, a.lat, b.lon, b.lat, meta.planetRadiusMeters);
          gravityPairs.push({
            a,
            b,
            gravity: cityMetrics.get(a.id)!.mass * cityMetrics.get(b.id)!.mass * (d / Math.max(1, diagMeters)),
          });
        }
      }
    }
  }

  gravityPairs.sort((x, y) => y.gravity - x.gravity || x.a.id - y.a.id || x.b.id - y.b.id);

  // Select all pairs whose bilateral wealth×size×distance gravity meets the viability threshold
  const topGravity = gravityPairs[0]?.gravity ?? 1;
  const viabilityThreshold = topGravity * 0.34;
  const minRoutes = Math.min(gravityPairs.length, 3);
  const maxRoutes = Math.max(6, Math.min(18, majorSkyports.length * 2));

  let airCount = 0;
  for (let idx = 0; idx < gravityPairs.length; idx++) {
    const { a, b, gravity } = gravityPairs[idx]!;
    if (airCount >= maxRoutes) break;
    if (idx >= minRoutes && gravity < viabilityThreshold) break;

    const airKey = pairKey(a.id, b.id);
    if (connectedPairs.has(airKey)) continue;

    const coords = buildBowedArcCoordinates(a, b, 0.08, meta.bounds, 20);
    routes.push({
      id: ctx.nextRouteId++,
      medium: 'airship',
      surface: null,
      cellPath: new Uint32Array([a.cellId, b.cellId]),
      coordinates: coords,
      fromSettlementId: a.id,
      toSettlementId: b.id,
      traffic: { trade: 0.2, administrative: 0.75, pilgrimage: 0.3, military: 0.45 },
      pinned: false,
    });
    connectedPairs.add(airKey);
    airCount++;
  }
}

/**
 * Arcane teleportation (`'teleportation'`, surface: null, straight Mercator ley lines).
 * - Every polity capital receives a circle connected directly to every other capital (K_n).
 * - Non-capital additions (only on tiny <3-polity worlds) come from skyport / rail cities first.
 * - Explicitly NOT trade routes (`trade: 0`).
 */
function generateTeleportationNetwork(
  state: WorldState,
  routes: Route[],
  ctx: TransportContext,
): void {
  if (state.settlements.length < 3) return;
  const { orderedSettlements, cityMetrics } = ctx;
  const railConnectedSet = endpointsOf(routes, 'rail');
  const skyportConnectedSet = endpointsOf(routes, 'airship');
  const connectedPairs = pairsOf(routes, 'teleportation');

  const arcaneSeats: Settlement[] = orderedSettlements.filter(
    (s) => s.administrativeTier === 'capital',
  );
  // On tiny <3-polity worlds, supplement strictly from top Major Skyport / rail cities
  if (arcaneSeats.length < Math.min(3, orderedSettlements.length)) {
    const skyportRanked = orderedSettlements
      .filter((s) => skyportConnectedSet.has(s.id) || railConnectedSet.has(s.id))
      .sort((a, b) => cityMetrics.get(b.id)!.mass - cityMetrics.get(a.id)!.mass || a.id - b.id);
    for (const s of [...skyportRanked, ...orderedSettlements]) {
      if (arcaneSeats.length >= Math.min(3, orderedSettlements.length)) break;
      if (!arcaneSeats.some((x) => x.id === s.id)) {
        arcaneSeats.push(s);
      }
    }
  }

  // Every circle connects directly via straight Mercator ley line to every other circle
  for (let i = 0; i < arcaneSeats.length; i++) {
    for (let j = i + 1; j < arcaneSeats.length; j++) {
      const a = arcaneSeats[i]!;
      const b = arcaneSeats[j]!;
      const teleKey = pairKey(a.id, b.id);
      if (connectedPairs.has(teleKey)) continue;

      const coords = buildStraightLineCoordinates(a, b, 16);
      routes.push({
        id: ctx.nextRouteId++,
        medium: 'teleportation',
        surface: null,
        cellPath: new Uint32Array([a.cellId, b.cellId]),
        coordinates: coords,
        fromSettlementId: a.id,
        toSettlementId: b.id,
        traffic: { trade: 0, administrative: 0.9, pilgrimage: 0.55, military: 0.65 },
        pinned: false,
      });
      connectedPairs.add(teleKey);
    }
  }
}

const STAGES: Record<
  TransportNetwork,
  (state: WorldState, routes: Route[], ctx: TransportContext) => void
> = {
  rail: generateRailNetwork,
  airship: generateAirshipNetwork,
  teleportation: generateTeleportationNetwork,
};

/**
 * Appends to `routes` the unpinned routes of `from` and of every network downstream of it whose
 * `transportTech` toggle is on. `routes` must already hold the land, sea and river routes and
 * every pinned route, and no unpinned route of `from` or later. Ids continue from the largest id
 * in `routes`; everything is derived from the state and `routes`, so a fresh generation and a
 * rebuild over the same settlements produce the same routes.
 */
export function generateTransportNetworks(
  state: WorldState,
  routes: Route[],
  from: TransportNetwork,
): void {
  const tierRank = (t: Settlement['administrativeTier']): number =>
    t === 'capital' ? 3 : t === 'provincial' ? 2 : t === 'municipal' ? 1 : 0;
  const orderedSettlements = [...state.settlements].sort(
    (a, b) => tierRank(b.administrativeTier) - tierRank(a.administrativeTier) || a.id - b.id,
  );
  const landComp = computeDryLandComponents(state);
  const { bounds, planetRadiusMeters } = state.meta;
  const ctx: TransportContext = {
    // A world saved before a setting existed takes its default.
    tech: { ...DEFAULT_TRANSPORT_TECH, ...state.meta.params.transportTech },
    orderedSettlements,
    landComp,
    roadComponentOf: roadComponents(state, routes),
    diagMeters: haversineMeters(
      bounds.minLon,
      bounds.minLat,
      bounds.maxLon,
      bounds.maxLat,
      planetRadiusMeters,
    ),
    cityMetrics: computeCityMetrics(state, orderedSettlements, landComp),
    nextRouteId: routes.reduce((m, r) => Math.max(m, r.id), 0) + 1,
  };
  for (const network of TRANSPORT_NETWORK_ORDER.slice(TRANSPORT_NETWORK_ORDER.indexOf(from))) {
    // Train services are made with the rail; none when rail is off.
    if (network === 'rail') state.railServices = [];
    if (ctx.tech[network]) STAGES[network](state, routes, ctx);
  }
}
