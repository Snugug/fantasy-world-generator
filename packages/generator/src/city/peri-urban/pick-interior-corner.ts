import { insetConvexPoly, pointInPoly } from '../cadastral-fields.js';
import type { Pt } from '../geom-helpers.js';
import type { PeriUrbanBeltPopulateParcelBodyArgs } from './peri-urban-belt-populate-parcel-body-args.js';

/** Part of `periUrbanBeltPopulateParcelBody`: `ctx`, `rng`, `biome`, `style`, `elev`, `precip` and what goes with them. */
export function periUrbanBeltPopulateParcelBodyPickInteriorCorner(given: PeriUrbanBeltPopulateParcelBodyArgs) {
  const {
    args, clipVoronoiCellPart, clusterAPolysPart, collectPassingRoutesPart, idx, layOutIntramuralPlotsPart, populateOrchardCanopiesPart,
    pushCanopyPart, settlementPart,
  } = given;
  const { ctx, rng } = args;
  const { biome, style } = settlementPart;
  const { elev, precip, regime, tempC } = collectPassingRoutesPart;
  const {
    clusterAProd, clusterBProd, isPastoralOnly, orchardAxisA, orchardAxisB, pastureBias, pickPastureRoll, prod, pushEnclosure,
    pushGround, pushPeriBuilding, sectors, vineyardAxisRad, waterLines, wlId,
  } = pushCanopyPart;
  const { populateOrchardCanopies, pushExteriorEnclosure } = populateOrchardCanopiesPart;
  const {
    clippedCells, extractiveCellIdx, extractiveKind, hasTectonics, industrialCellRoles, mineCenter, onCoast, seismic, wantsGems,
    wantsMine,
  } = clipVoronoiCellPart;
  const { clusterAPolys, clusterBPolys } = clusterAPolysPart;
  const { draftPaddocksPlaced, maxDraftPaddocks, maxWindmills, windmillsPlaced } = layOutIntramuralPlotsPart;
  const { ci, seed, poly, stats, ang, distRiver, distRoad, squeezedBetweenRails, orchardCluster } = clippedCells[idx]!;
  const roleRoll = rng.next();
  const produceRoll = rng.next();
  const cellAng =
    regime === 'centuriated-grid'
      ? ctx.primaryAxisRad
      : regime === 'hillside-terrace'
        ? ctx.contourAngleRad
        : ang + (ci % 2 === 0 ? Math.PI * 0.5 : 0) + rng.range(-0.22, 0.22);
  const pickInteriorCorner = (insetDist = 18): Pt | null => {
    const shrunk = insetConvexPoly(poly, insetDist);
    if (shrunk.length < 3) return null;
    const v = shrunk[ci % shrunk.length]!;
    if (!pointInPoly(v[0], v[1], poly)) return null;
    return v;
  };
  return {
    biome, cellAng, ci, clusterAPolys, clusterAProd, clusterBPolys, clusterBProd, ctx, distRiver, distRoad, draftPaddocksPlaced, elev,
    extractiveCellIdx, extractiveKind, hasTectonics, industrialCellRoles, isPastoralOnly, maxDraftPaddocks, maxWindmills, mineCenter,
    onCoast, orchardAxisA, orchardAxisB, orchardCluster, pastureBias, pickInteriorCorner, pickPastureRoll, poly, populateOrchardCanopies,
    precip, prod, produceRoll, pushEnclosure, pushExteriorEnclosure, pushGround, pushPeriBuilding, regime, rng, roleRoll, sectors, seed,
    seismic, squeezedBetweenRails, stats, style, tempC, vineyardAxisRad, wantsGems, wantsMine, waterLines, windmillsPlaced, wlId,
  };
}

export type PeriUrbanBeltPopulateParcelBodyPickInteriorCorner = ReturnType<typeof periUrbanBeltPopulateParcelBodyPickInteriorCorner>;
