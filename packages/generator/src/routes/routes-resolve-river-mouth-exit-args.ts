import type { RoutesDiagMeters } from './diag-meters.js';
import type { RoutesEmitSeaRoute } from './emit-sea-route.js';
import type { GenerateRoutesArgs } from './generate-routes-args.js';

/** The arguments of `routesResolveRiverMouthExit`, as its parts take them. */
export interface RoutesResolveRiverMouthExitArgs {
  args: GenerateRoutesArgs;
  emitSeaRoutePart: RoutesEmitSeaRoute;
  diagMetersPart: RoutesDiagMeters;
}
