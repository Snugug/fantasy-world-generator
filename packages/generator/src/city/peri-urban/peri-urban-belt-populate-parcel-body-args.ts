import type { BuildPeriUrbanBeltArgs } from './build-peri-urban-belt-args.js';
import type { PeriUrbanBeltClipVoronoiCell } from './clip-voronoi-cell.js';
import type { PeriUrbanBeltClusterAPolys } from './cluster-apolys.js';
import type { PeriUrbanBeltCollectPassingRoutes } from './collect-passing-routes.js';
import type { PeriUrbanBeltLayOutIntramuralPlots } from './lay-out-intramural-plots.js';
import type { PeriUrbanBeltPopulateOrchardCanopies } from './populate-orchard-canopies.js';
import type { PeriUrbanBeltPushCanopy } from './push-canopy.js';
import type { PeriUrbanBeltSettlement } from './settlement.js';

/** The arguments of `periUrbanBeltPopulateParcelBody`, as its parts take them. */
export interface PeriUrbanBeltPopulateParcelBodyArgs {
  args: BuildPeriUrbanBeltArgs;
  settlementPart: PeriUrbanBeltSettlement;
  collectPassingRoutesPart: PeriUrbanBeltCollectPassingRoutes;
  pushCanopyPart: PeriUrbanBeltPushCanopy;
  populateOrchardCanopiesPart: PeriUrbanBeltPopulateOrchardCanopies;
  clipVoronoiCellPart: PeriUrbanBeltClipVoronoiCell;
  clusterAPolysPart: PeriUrbanBeltClusterAPolys;
  layOutIntramuralPlotsPart: PeriUrbanBeltLayOutIntramuralPlots;
  idx: number;
}
