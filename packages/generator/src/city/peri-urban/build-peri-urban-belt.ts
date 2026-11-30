// `buildPeriUrbanBelt`.
import type { CitySiteContext } from '../site-context.js';
import type { StreetNetworkResult } from '../street-networks.js';
import type { WallsAndWaterResult } from '../walls-and-water.js';
import { periUrbanBeltBounds } from './bounds.js';
import type { BuildPeriUrbanBeltArgs } from './build-peri-urban-belt-args.js';
import { periUrbanBeltClipVoronoiCell } from './clip-voronoi-cell.js';
import { periUrbanBeltClusterAPolys } from './cluster-apolys.js';
import { periUrbanBeltCollectPassingRoutes } from './collect-passing-routes.js';
import { periUrbanBeltLayOutIntramuralPlots } from './lay-out-intramural-plots.js';
import { periUrbanBeltPeriUrbanBeltPart9 } from './peri-urban-belt-part9.js';
import { periUrbanBeltPopulateOrchardCanopies } from './populate-orchard-canopies.js';
import { periUrbanBeltPopulateParcel } from './populate-parcel.js';
import { periUrbanBeltPushCanopy } from './push-canopy.js';
import { periUrbanBeltSettlement } from './settlement.js';
import type { CityBuildingFootprint, CityLandmarkFeature, CityPeriUrbanBelt, Prng } from '@fantasy-maps/core';

/**
 * Generates an organic, contiguous medieval/early-modern cadastral patchwork of fields, strips,
 * paddies, terraces, orchards, pastures, gardens, hedgerows/walls, and functional farm buildings
 * wrapping directly around a settlement's realized urban fringe, bounded naturally by roads,
 * rivers, rail corridors, and stations.
 */
export function buildPeriUrbanBelt(
  ctx: CitySiteContext,
  streets: StreetNetworkResult,
  wallsWater: WallsAndWaterResult,
  landmarks: ReadonlyArray<CityLandmarkFeature>,
  buildings: ReadonlyArray<CityBuildingFootprint>,
  rng: Prng,
): CityPeriUrbanBelt | undefined {
  const args: BuildPeriUrbanBeltArgs = { ctx, streets, wallsWater, landmarks, buildings, rng };
  const settlementPart = periUrbanBeltSettlement(args);
  const { biome } = settlementPart;
  if (biome === 'ice' || biome === 'ocean' || biome === 'lake') return undefined;
  const collectPassingRoutesPart = periUrbanBeltCollectPassingRoutes(args, settlementPart);
  const pushCanopyPart = periUrbanBeltPushCanopy(args, settlementPart, collectPassingRoutesPart);
  const populateOrchardCanopiesPart = periUrbanBeltPopulateOrchardCanopies(args, settlementPart, collectPassingRoutesPart, pushCanopyPart);
  const clipVoronoiCellPart = periUrbanBeltClipVoronoiCell(args, settlementPart, collectPassingRoutesPart, pushCanopyPart, populateOrchardCanopiesPart);
  const clusterAPolysPart = periUrbanBeltClusterAPolys(settlementPart, pushCanopyPart, populateOrchardCanopiesPart, clipVoronoiCellPart);
  const layOutIntramuralPlotsPart = periUrbanBeltLayOutIntramuralPlots(args, settlementPart, collectPassingRoutesPart, pushCanopyPart, populateOrchardCanopiesPart, clipVoronoiCellPart);
  const populateParcelPart = periUrbanBeltPopulateParcel(args, settlementPart, collectPassingRoutesPart, pushCanopyPart, populateOrchardCanopiesPart, clipVoronoiCellPart, clusterAPolysPart, layOutIntramuralPlotsPart);
  const periUrbanBeltPart9Part = periUrbanBeltPeriUrbanBeltPart9(clipVoronoiCellPart, populateParcelPart);
  const { groundAreas, periBuildings } = pushCanopyPart;
  if (groundAreas.length === 0 && periBuildings.length === 0) return undefined;
  const boundsPart = periUrbanBeltBounds(pushCanopyPart);
  const { bounds } = boundsPart;
  if (!Number.isFinite(bounds[0])) return undefined;
  const { regime } = collectPassingRoutesPart;
  const { enclosures, waterLines } = pushCanopyPart;
  return {
    regime,
    boundsMeters: bounds,
    groundAreas,
    waterLines,
    enclosures,
    buildings: periBuildings,
  };
}
