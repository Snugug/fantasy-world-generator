// `generateRoutes`.
import { routesDiagMeters } from './diag-meters.js';
import { routesEmitSeaRoute } from './emit-sea-route.js';
import type { GenerateRoutesArgs } from './generate-routes-args.js';
import { routesResolveRiverMouthExit } from './resolve-river-mouth-exit.js';
import { routesWaterLanes } from './water-lanes.js';
import type { WorldState } from '@fantasy-maps/core';

export function generateRoutes(state: WorldState, opts: { transport?: boolean } = {}): void {
  const args: GenerateRoutesArgs = { state, opts };
  const emitSeaRoutePart = routesEmitSeaRoute(args);
  const diagMetersPart = routesDiagMeters(args, emitSeaRoutePart);
  const { harbors } = emitSeaRoutePart;
  if (harbors.length > 0 && state.rivers.length > 0) {
    routesResolveRiverMouthExit(args, emitSeaRoutePart, diagMetersPart);
  }
  const waterLanesPart = routesWaterLanes(args, emitSeaRoutePart);
}
