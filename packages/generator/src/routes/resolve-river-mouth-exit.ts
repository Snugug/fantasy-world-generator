// `routesResolveRiverMouthExit`.
import type { RoutesDiagMeters } from './diag-meters.js';
import type { RoutesEmitSeaRoute } from './emit-sea-route.js';
import type { GenerateRoutesArgs } from './generate-routes-args.js';
import { routesResolveRiverMouthExitResolveRiverMouthExit } from './resolve-river-mouth-exit-2.js';
import type { RoutesResolveRiverMouthExitArgs } from './routes-resolve-river-mouth-exit-args.js';
import { routesResolveRiverMouthExitStep2 } from './step2.js';

/**
 * Part of `generateRoutes`: the block at `avgCellSpanMeters`, `maxRiverBankSnapMeters`, `maxCrossCellRiverSnapMeters`, `maxMouthPortSnapMeters`, `landIdx`, `resolveRiverMouthExit`.
 */
export function routesResolveRiverMouthExit(
  args: GenerateRoutesArgs, emitSeaRoutePart: RoutesEmitSeaRoute, diagMetersPart: RoutesDiagMeters,
): void {
  const given: RoutesResolveRiverMouthExitArgs = { args, emitSeaRoutePart, diagMetersPart };
  const resolveRiverMouthExitPart = routesResolveRiverMouthExitResolveRiverMouthExit(given);
  const step2Part = routesResolveRiverMouthExitStep2(resolveRiverMouthExitPart);
}
