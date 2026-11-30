// `generateRuralEconomy`.
import { ruralEconomyB } from './b.js';
import type { GenerateRuralEconomyArgs } from './generate-rural-economy-args.js';
import { ruralEconomyIsTooClose } from './is-too-close.js';
import { ruralEconomyPushRuralRoute } from './push-rural-route.js';
import { ruralEconomyRoutes } from './routes.js';
import { ruralEconomySpurPriority } from './spur-priority.js';
import type { WorldState } from '@fantasy-maps/core';

/**
 * Classifies countryside rural land use across every dry-land cell (`cells.ruralLandUse`) and
 * places historically & environmentally grounded `RuralSite` complexes (`state.ruralSites`).
 *
 * Uses strictly its own derived PRNG and reads only terrain, climate, biomes, rivers, cultures,
 * settlements, and non-transit land/sea routes, so results are deterministic, engine-independent,
 * and invariant to rail/airship/teleportation toggles.
 */
export function generateRuralEconomy(state: WorldState): void {
  const args: GenerateRuralEconomyArgs = { state };
  const routesPart = ruralEconomyRoutes(args);
  const { n, pinnedSites, ruralRoutes, settlements } = routesPart;
  if (n === 0 || settlements.length === 0) {
    state.ruralSites = pinnedSites;
    state.ruralRoutes = ruralRoutes;
    return;
  }
  const bPart = ruralEconomyB(args, routesPart);
  const isTooClosePart = ruralEconomyIsTooClose(args, routesPart, bPart);
  const spurPriorityPart = ruralEconomySpurPriority(args, routesPart, bPart, isTooClosePart);
  const pushRuralRoutePart = ruralEconomyPushRuralRoute(args, routesPart, isTooClosePart, spurPriorityPart);
}
