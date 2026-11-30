import type { BuildPeriUrbanBeltArgs } from './build-peri-urban-belt-args.js';
import type { PeriUrbanBeltClipVoronoiCell } from './clip-voronoi-cell.js';
import type { PeriUrbanBeltClusterAPolys } from './cluster-apolys.js';
import type { PeriUrbanBeltCollectPassingRoutes } from './collect-passing-routes.js';
import type { PeriUrbanBeltLayOutIntramuralPlots } from './lay-out-intramural-plots.js';
import type { PeriUrbanBeltPopulateOrchardCanopies } from './populate-orchard-canopies.js';
import { periUrbanBeltPopulateParcelBody } from './populate-parcel-body.js';
import type { PeriUrbanBeltPushCanopy } from './push-canopy.js';
import type { PeriUrbanBeltSettlement } from './settlement.js';

/** Part of `buildPeriUrbanBelt`: `populateParcel`. */
export function periUrbanBeltPopulateParcel(
  args: BuildPeriUrbanBeltArgs, settlementPart: PeriUrbanBeltSettlement, collectPassingRoutesPart: PeriUrbanBeltCollectPassingRoutes,
  pushCanopyPart: PeriUrbanBeltPushCanopy, populateOrchardCanopiesPart: PeriUrbanBeltPopulateOrchardCanopies,
  clipVoronoiCellPart: PeriUrbanBeltClipVoronoiCell, clusterAPolysPart: PeriUrbanBeltClusterAPolys,
  layOutIntramuralPlotsPart: PeriUrbanBeltLayOutIntramuralPlots,
) {
  // 6. Populate each clipped organic parcel with spatially realistic zoning & sizing
  // One parcel per call, so the work is compiled as a small function of its own rather than as a loop inside the whole belt builder.
  const populateParcel = (idx: number): void => periUrbanBeltPopulateParcelBody(args, settlementPart, collectPassingRoutesPart, pushCanopyPart, populateOrchardCanopiesPart, clipVoronoiCellPart, clusterAPolysPart, layOutIntramuralPlotsPart, idx);
  return { populateParcel };
}

export type PeriUrbanBeltPopulateParcel = ReturnType<typeof periUrbanBeltPopulateParcel>;
