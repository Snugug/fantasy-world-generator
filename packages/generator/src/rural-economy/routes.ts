import type { GenerateRuralEconomyArgs } from './generate-rural-economy-args.js';
import type { Route } from '@fantasy-maps/core';

/** Part of `generateRuralEconomy`: `mesh`, `cells`, `settlements`, `cultures`, `namebases`, `routes` and what goes with them. */
export function ruralEconomyRoutes(args: GenerateRuralEconomyArgs) {
  const { state } = args;
  const { mesh, cells, settlements, cultures, namebases } = state;
  // Clear previously generated unpinned rural-site spur routes before regenerating
  const routes = state.routes;
  const ruralRoutes: Route[] = (state.ruralRoutes ?? []).filter((r) => r.pinned);
  const n = mesh.cellCount;
  if (!cells.ruralLandUse || cells.ruralLandUse.length !== n) {
    cells.ruralLandUse = new Uint8Array(n);
  }
  const landUse = cells.ruralLandUse;
  const pinnedSites = (state.ruralSites ?? []).filter((s) => s.pinned);
  return { cells, cultures, landUse, mesh, n, namebases, pinnedSites, routes, ruralRoutes, settlements };
}

export type RuralEconomyRoutes = ReturnType<typeof ruralEconomyRoutes>;
