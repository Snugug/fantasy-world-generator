// `generateRoutesAndEconomies`, `completeTransportNetworks`, `rebuildTransportNetworks`.
import { generateCulturesSpread } from '../cultures.js';
import { generateLanguagesSpread } from '../languages.js';
import { generateReligions } from '../religions.js';
import { generateRoutes, polylineLengthMeters } from '../routes.js';
import { generateRuralEconomy } from '../rural-economy.js';
import { generateTransportNetworks, restoreStationFeeders, TRANSPORT_NETWORK_ORDER, type TransportNetwork } from '../transport-networks.js';
import { synthesizeSettlementOntologies } from './synthesize-settlement-ontologies.js';
import type { WorldState } from '@fantasy-maps/core';

export function generateRoutesAndEconomies(state: WorldState, opts: { transport?: boolean } = {}): void {
  generateRoutes(state, opts);
  generateCulturesSpread(state);
  generateReligions(state);
  generateLanguagesSpread(state);
  synthesizeSettlementOntologies(state);
  generateRuralEconomy(state);
}

/**
 * Adds rail, airships and teleportation to a world generated without them
 * (`generateWorld(..., { stopBeforeTransport: true })`). The result is the world a one-go
 * `generateWorld` gives; it may be run on a copy of the world (the app does, on another worker).
 */
export function completeTransportNetworks(state: WorldState): void {
  rebuildTransportNetworks(state, 'rail');
}

/**
 * Removes the unpinned routes of `from` and of every network downstream of it
 * (rail -> airship -> teleportation), regenerates those enabled in
 * `state.meta.params.transportTech`, and re-synthesises settlement institutions.
 * Land, sea and river routes are not regenerated, and pinned routes of any medium are kept;
 * the ontology re-run rewrites unpinned routes' pilgrimage and military traffic from sectors that
 * read no transit network, so upstream routes come out unchanged. The result equals a fresh
 * `generateWorld` with the same parameters.
 */
export function rebuildTransportNetworks(state: WorldState, from: TransportNetwork): void {
  const rebuilt = new Set<string>(TRANSPORT_NETWORK_ORDER.slice(TRANSPORT_NETWORK_ORDER.indexOf(from)));
  // Cart roads made for stations go back to trail before rail is planned again (they are made anew
  // if rail is still on), so the roads rail reads are the roads as built without it.
  if (from === 'rail') restoreStationFeeders(state.routes);
  const routes = state.routes.filter((r) => r.pinned || !rebuilt.has(r.medium));
  generateTransportNetworks(state, routes, from);
  for (const r of routes) {
    if (r.lengthMeters === undefined) {
      r.lengthMeters = polylineLengthMeters(r.coordinates, state.meta.planetRadiusMeters);
    }
  }
  state.routes = routes;
  synthesizeSettlementOntologies(state);
}
