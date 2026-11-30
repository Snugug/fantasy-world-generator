import { clipPolygonHalfPlane, clipPolyOutsideWallSegment, insetConvexPoly, polygonStats } from '../cadastral-fields.js';
import type { Pt } from '../geom-helpers.js';
import { onStationFootprint } from '../station-layout.js';
import type { BuildPeriUrbanBeltArgs } from './build-peri-urban-belt-args.js';
import type { PeriUrbanBeltCollectPassingRoutes } from './collect-passing-routes.js';
import type { ClippedParcel, PeriUrbanBeltPopulateOrchardCanopies } from './populate-orchard-canopies.js';
import type { PeriUrbanBeltPushCanopy } from './push-canopy.js';
import type { PeriUrbanBeltSettlement } from './settlement.js';
import { clearanceBoxesOf, pushPolyBox, splitPolyAcrossSegments } from './split-poly-across-segments.js';

/**
 * Part of `buildPeriUrbanBelt`: `trimPolyToDryLand`, `polyCrossesCorridor`, `wallClipBoxes`, `clippedCells`, `clipVoronoiCell`, `seismic` and what goes with them.
 */
export function periUrbanBeltClipVoronoiCell(
  args: BuildPeriUrbanBeltArgs, settlementPart: PeriUrbanBeltSettlement, collectPassingRoutesPart: PeriUrbanBeltCollectPassingRoutes,
  pushCanopyPart: PeriUrbanBeltPushCanopy, populateOrchardCanopiesPart: PeriUrbanBeltPopulateOrchardCanopies,
) {
  const { ctx } = args;
  const { center, scaleBand, settlement, state } = settlementPart;
  const {
    cellId, corridorSegs, elev, hasBluffs, innerRAt, minDistToSegs, riverSegs, roadSegs, wallRAt, wallSegs,
  } = collectPassingRoutesPart;
  const { prod, sectors, surplus, voronoiCells } = pushCanopyPart;
  const { corridorSplitBoxes, isPolyStrictlyDry, polyPerimeter, railProximityInfo, segmentCrossesCorridor } = populateOrchardCanopiesPart;
  /** Gently trims wet shoreline corners inward toward dry ground; returns empty if still wet. */
  const trimPolyToDryLand = (poly: Pt[], marginM = 6): Pt[] => {
    if (poly.length < 3) return [];
    let cur = poly;
    for (let pass = 0; pass < 3; pass++) {
      const st = polygonStats(cur);
      if (!ctx.isDry(st.cx, st.cy, marginM)) return [];
      let wetIdx = -1;
      for (let i = 0; i < cur.length; i++) {
        const v = cur[i]!;
        if (!ctx.isDry(v[0], v[1], marginM)) {
          wetIdx = i;
          break;
        }
      }
      if (wetIdx < 0) break;
      const wv = cur[wetIdx]!;
      // Binary-search the shoreline point between dry centroid and wet vertex, then clip cleanly inland!
      let lo = 0;
      let hi = 1;
      for (let b = 0; b < 7; b++) {
        const mid = (lo + hi) * 0.5;
        const px = st.cx + (wv[0] - st.cx) * mid;
        const py = st.cy + (wv[1] - st.cy) * mid;
        if (ctx.isDry(px, py, marginM + 2)) lo = mid;
        else hi = mid;
      }
      const dx = st.cx - wv[0];
      const dy = st.cy - wv[1];
      const dl = Math.hypot(dx, dy);
      if (dl < 1e-4 || lo < 0.15) return [];
      const clipX = st.cx + (wv[0] - st.cx) * lo;
      const clipY = st.cy + (wv[1] - st.cy) * lo;
      cur = clipPolygonHalfPlane(cur, clipX, clipY, dx / dl, dy / dl);
      if (cur.length < 3) return [];
    }
    return isPolyStrictlyDry(cur, marginM) ? cur : [];
  };
  const polyCrossesCorridor = (poly: ReadonlyArray<Pt>): boolean => {
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i]!;
      const b = poly[(i + 1) % poly.length]!;
      if (segmentCrossesCorridor(a[0], a[1], b[0], b[1])) return true;
    }
    return false;
  };
  const wallClipBoxes = clearanceBoxesOf(wallSegs);
  const clippedCells: ClippedParcel[] = [];
  // One parcel per call, so the work is compiled as a small function of its own rather than as a loop inside the whole belt builder.
  const clipVoronoiCell = (ci: number): void => {
    const { seed, poly: rawPoly } = voronoiCells[ci]!;
    const seedAng = Math.atan2(seed.y - center[1], seed.x - center[0]);
    const cosR = Math.cos(seedAng);
    const sinR = Math.sin(seedAng);

    const inR = innerRAt(seedAng);
    let initial = clipPolygonHalfPlane(
      rawPoly,
      center[0] + cosR * inR,
      center[1] + sinR * inR,
      cosR,
      sinR,
    );
    if (initial.length < 3) return;

    // Strictly clip OUTSIDE every wall curtain segment so NO exterior parcel EVER has a wall running through it!
    if (wallSegs.length > 0) {
      const box: number[] = [];
      pushPolyBox(initial, box);
      for (let wi = 0; wi < wallSegs.length; wi++) {
        const o = wi * 4;
        // Same box test the clip opens with: a rejected wall segment leaves the parcel untouched.
        if (
          box[2]! < wallClipBoxes[o]! ||
          box[0]! > wallClipBoxes[o + 1]! ||
          box[3]! < wallClipBoxes[o + 2]! ||
          box[1]! > wallClipBoxes[o + 3]!
        ) {
          continue;
        }
        const ws = wallSegs[wi]!;
        initial = clipPolyOutsideWallSegment(initial, center[0], center[1], ws[0], ws[1], ws[2], ws[3], ws[4]);
        if (initial.length < 3) break;
        box.length = 0;
        pushPolyBox(initial, box);
      }
    }
    if (initial.length < 3) return;

    // Split across ALL roads, rivers, and rails preserving BOTH abutting halves!
    const pieces = splitPolyAcrossSegments(initial, corridorSegs, corridorSplitBoxes, 1200);

    for (let pi = 0; pi < pieces.length; pi++) {
      const dryRaw = trimPolyToDryLand(pieces[pi]!, 6);
      if (dryRaw.length < 3) continue;
      const poly = insetConvexPoly(dryRaw, 2.5);
      if (poly.length < 3) continue;
      if (!isPolyStrictlyDry(poly, 5)) continue;
      if (polyCrossesCorridor(poly)) continue;

      const stats = polygonStats(poly);
      if (stats.area < 1800) continue;
      if (stats.area / Math.max(1, polyPerimeter(poly)) < 8.5) continue;
      if (onStationFootprint(ctx.station, stats.cx, stats.cy, 12)) continue;

      // Belt-and-suspenders check: centroid and vertices must stay outside any outer wall curtain!
      const pAng = Math.atan2(stats.cy - center[1], stats.cx - center[0]);
      const pRad = Math.hypot(stats.cx - center[0], stats.cy - center[1]);
      const pWallR = wallRAt(pAng);
      if (pWallR > 0 && pRad < pWallR + 4) continue;

      // Realistic railway geography: reject cramped trackside slivers and flag tight wedges between 2 rail lines!
      const railInfo = railProximityInfo(stats.cx, stats.cy);
      if (railInfo.minDist < 42 && (stats.area < 2600 || stats.area / Math.max(1, polyPerimeter(poly)) < 10.5)) {
        continue;
      }

      clippedCells.push({
        ci: ci * 8 + pi,
        seed,
        rawClipped: dryRaw,
        poly,
        stats,
        ang: pAng,
        distRiver: minDistToSegs(stats.cx, stats.cy, riverSegs),
        distRoad: minDistToSegs(stats.cx, stats.cy, roadSegs),
        squeezedBetweenRails: railInfo.squeezedBetweenTwoRails,
        orchardCluster: null,
      });
    }
  };
  for (let ci = 0; ci < voronoiCells.length; ci++) clipVoronoiCell(ci);
  // 5A. Reserve a realistic outer-uphill peri-urban Mine, Stone Quarry, or Saltworks for extractive settlements
  // (placed on the rocky uphill outer edge AWAY from prime main-highway cropland!)
  const seismic = state.cells.seismicHazard?.[cellId] ?? 0;
  const hasTectonics = (state.tectonicPlates?.length ?? 0) > 0;
  const onCoast = settlement.physicalForm.terrainFeatures.includes('harbor');
  const wantsGems = (prod.gems ?? 0) > 0.04 || (surplus.gems ?? 0) > 0.02;
  const wantsMine =
    wantsGems ||
    (surplus.ore ?? 0) > 3 ||
    (prod.ore ?? 0) > 12 ||
    (sectors.mining ?? 0) >= 0.16;
  const wantsQuarry =
    !wantsMine &&
    ((surplus.stone ?? 0) > 10 || (sectors.quarrying ?? 0) >= 0.14 || (elev >= 450 && hasBluffs));
  const wantsSalt =
    !wantsMine &&
    !wantsQuarry &&
    ((surplus.salt ?? 0) > 1.5 || (prod.salt ?? 0) > 4);
  const extractiveKind: 'mine' | 'quarry' | 'salt' | null = wantsMine
    ? 'mine'
    : wantsQuarry
      ? 'quarry'
      : wantsSalt
        ? 'salt'
        : null;
  const extractiveCellIdx = { now: -1 };
  if (extractiveKind && clippedCells.length > 0) {
    let bestScore = -Infinity;
    const uphillAng = ctx.contourAngleRad + Math.PI * 0.5;
    for (let i = 0; i < clippedCells.length; i++) {
      const cell = clippedCells[i]!;
      if (cell.squeezedBetweenRails || cell.stats.area < 4200) continue;
      // Strongly prefer outer rocky/uphill perimeter AWAY from the main inter-city highway!
      const outerBonus = cell.seed.ringFrac >= 0.58 ? 2.4 : cell.seed.ringFrac >= 0.38 ? 0.9 : -1.2;
      const offHighwayBonus =
        cell.distRoad >= 75 && cell.distRoad <= 280 ? 1.1 : cell.distRoad < 50 ? -1.4 : 0.2;
      const riverPen = cell.distRiver < 90 ? -1.5 : 0;
      const slopeAlign = extractiveKind === 'salt' ? 0 : Math.cos(cell.ang - uphillAng) * 2.1;
      const areaBonus = Math.min(1.0, cell.stats.area / 18_000);
      const score = outerBonus + offHighwayBonus + riverPen + slopeAlign + areaBonus;
      if (score > bestScore) {
        bestScore = score;
        extractiveCellIdx.now = i;
      }
    }
  }
  const mineCenter: Pt | null =
    extractiveCellIdx.now >= 0 && extractiveKind === 'mine'
      ? [clippedCells[extractiveCellIdx.now]!.stats.cx, clippedCells[extractiveCellIdx.now]!.stats.cy]
      : null;
  // 5B. Reserve a dedicated Peri-Urban Industrial Quarter right outside city walls
  // (tanneries & dyeworks downstream on the river; kilns, foundries/smelters & craft yards on the downwind fringe!)
  const industrialCellRoles = new Map<number, 'tannery' | 'kiln-foundry' | 'rail-yard'>();
  const wantsIndustrialQuarter =
    scaleBand !== 'village' ||
    settlement.population >= 1800 ||
    (prod.metalware ?? 0) > 2 ||
    (prod.leatherwork ?? 0) > 2 ||
    (prod.pottery ?? 0) > 3;
  // Tight wedges squeezed between two converging rail lines near town become Railside Timber & Coal Yards
  // (up to 1 yard; any remaining cramped rail-throat wedges stay unplowed railway embankment!)
  let railYardPlaced = false;
  for (let i = 0; i < clippedCells.length; i++) {
    const cell = clippedCells[i]!;
    if (!cell.squeezedBetweenRails || i === extractiveCellIdx.now) continue;
    if (!railYardPlaced && cell.seed.ringFrac < 0.48 && cell.stats.area >= 2600) {
      industrialCellRoles.set(i, 'rail-yard');
      railYardPlaced = true;
    }
  }
  if (wantsIndustrialQuarter && clippedCells.length > 2) {
    // 1) Downstream riverbank tannery & dyeworks quarter (keeps foul runoff out of town)
    if (riverSegs.length > 0) {
      let bestTanIdx = -1;
      let bestTanScore = -Infinity;
      for (let i = 0; i < clippedCells.length; i++) {
        if (i === extractiveCellIdx.now || industrialCellRoles.has(i)) continue;
        const cell = clippedCells[i]!;
        if (cell.squeezedBetweenRails || cell.seed.ringFrac >= 0.42 || cell.distRiver > 120) continue;
        const score = (1 - cell.seed.ringFrac) * 2 + (120 - cell.distRiver) * 0.02 + (cell.distRoad < 140 ? 0.6 : 0);
        if (score > bestTanScore) {
          bestTanScore = score;
          bestTanIdx = i;
        }
      }
      if (bestTanIdx >= 0) {
        industrialCellRoles.set(bestTanIdx, 'tannery');
      }
    }
    // 2) Outer-wall kilns, foundry & sawmill quarter (fire/smoke hazard kept outside urban walls)
    let bestIndIdx = -1;
    let bestIndScore = -Infinity;
    for (let i = 0; i < clippedCells.length; i++) {
      if (i === extractiveCellIdx.now || industrialCellRoles.has(i)) continue;
      const cell = clippedCells[i]!;
      if (cell.squeezedBetweenRails || cell.seed.ringFrac >= 0.42 || cell.stats.area < 3200) continue;
      const score = (1 - cell.seed.ringFrac) * 2 + (cell.distRoad < 110 ? 1.2 : 0.2);
      if (score > bestIndScore) {
        bestIndScore = score;
        bestIndIdx = i;
      }
    }
    if (bestIndIdx >= 0) {
      industrialCellRoles.set(bestIndIdx, 'kiln-foundry');
    }
  }
  return {
    clippedCells, extractiveCellIdx, extractiveKind, hasTectonics, industrialCellRoles, mineCenter, onCoast, polyCrossesCorridor,
    seismic, trimPolyToDryLand, wantsGems, wantsMine,
  };
}

export type PeriUrbanBeltClipVoronoiCell = ReturnType<typeof periUrbanBeltClipVoronoiCell>;
