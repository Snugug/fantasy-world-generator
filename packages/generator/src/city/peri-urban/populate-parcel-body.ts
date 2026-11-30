import { resolveMineDeposit } from '../../rural-economy.js';
import { bisectConvexPoly, insetConvexPoly, polygonStats, resolveParcelProduce } from '../cadastral-fields.js';
import type { BuildPeriUrbanBeltArgs } from './build-peri-urban-belt-args.js';
import type { PeriUrbanBeltClipVoronoiCell } from './clip-voronoi-cell.js';
import type { PeriUrbanBeltClusterAPolys } from './cluster-apolys.js';
import type { PeriUrbanBeltCollectPassingRoutes } from './collect-passing-routes.js';
import { periUrbanBeltPopulateParcelBodyIndRole } from './ind-role.js';
import { periUrbanBeltPopulateParcelBodyIsInner } from './is-inner.js';
import type { PeriUrbanBeltLayOutIntramuralPlots } from './lay-out-intramural-plots.js';
import { periUrbanBeltPopulateParcelBodyNearMinePit } from './near-mine-pit.js';
import type { PeriUrbanBeltPopulateParcelBodyArgs } from './peri-urban-belt-populate-parcel-body-args.js';
import { periUrbanBeltPopulateParcelBodyPeriUrbanBeltPopulateParcelBodyPart5 } from './peri-urban-belt-populate-parcel-body-part5.js';
import { periUrbanBeltPopulateParcelBodyPickInteriorCorner } from './pick-interior-corner.js';
import type { PeriUrbanBeltPopulateOrchardCanopies } from './populate-orchard-canopies.js';
import type { PeriUrbanBeltPushCanopy } from './push-canopy.js';
import type { PeriUrbanBeltSettlement } from './settlement.js';
import type { CityBuildingKind, TradeGood } from '@fantasy-maps/core';

/** Part of `buildPeriUrbanBelt`: the body of `populateParcel` */
export function periUrbanBeltPopulateParcelBody(
  args: BuildPeriUrbanBeltArgs, settlementPart: PeriUrbanBeltSettlement, collectPassingRoutesPart: PeriUrbanBeltCollectPassingRoutes,
  pushCanopyPart: PeriUrbanBeltPushCanopy, populateOrchardCanopiesPart: PeriUrbanBeltPopulateOrchardCanopies,
  clipVoronoiCellPart: PeriUrbanBeltClipVoronoiCell, clusterAPolysPart: PeriUrbanBeltClusterAPolys,
  layOutIntramuralPlotsPart: PeriUrbanBeltLayOutIntramuralPlots, idx: number,
): void {
  const given: PeriUrbanBeltPopulateParcelBodyArgs = {
    args, settlementPart, collectPassingRoutesPart, pushCanopyPart, populateOrchardCanopiesPart, clipVoronoiCellPart, clusterAPolysPart,
    layOutIntramuralPlotsPart, idx,
  };
  const pickInteriorCornerPart = periUrbanBeltPopulateParcelBodyPickInteriorCorner(given);
  const {
    biome, cellAng, elev, extractiveCellIdx, extractiveKind, hasTectonics, onCoast, pickInteriorCorner, poly, pushEnclosure, pushGround,
    pushPeriBuilding, rng, seismic, style, tempC, wantsGems,
  } = pickInteriorCornerPart;
  // Dedicated peri-urban Mine, Stone Quarry, or Saltworks complex (uphill/outer rocky fringe!)
  if (idx === extractiveCellIdx.now && extractiveKind) {
    if (extractiveKind === 'mine') {
      const mineRoll = wantsGems ? rng.range(0.01, 0.21) : rng.next();
      const dep = resolveMineDeposit(style, biome, elev, tempC, seismic, hasTectonics, onCoast, mineRoll);
      const mineForm = dep.isGem ? 'Gem mine' : 'Ore mine';
      const mineGood: TradeGood = dep.goods[0] ?? 'ore';
      pushGround(poly, 'industrial-yard', 1, 9, dep.mineTitle, mineGood, mineForm);
      pushEnclosure(poly, 'dry-stone');
      // Stepped excavation benches inside the mine yard
      const bench1 = insetConvexPoly(poly, 14);
      if (bench1.length >= 3 && polygonStats(bench1).area >= 1200) {
        pushGround(bench1, 'quarry-pit', 1, 10, dep.mineTitle, mineGood, mineForm);
        const bench2 = insetConvexPoly(bench1, 13);
        if (bench2.length >= 3 && polygonStats(bench2).area >= 450) {
          pushGround(bench2, 'quarry-pit', 2, 11, dep.mineTitle, mineGood, mineForm);
        }
      }
      // Headframe, ore smelter/sorting house, and timber store around the rim
      const rim = insetConvexPoly(poly, 9);
      if (rim.length >= 3) {
        const p0 = rim[0]!;
        const p1 = rim[Math.floor(rim.length / 2)]!;
        const p2 = rim[Math.floor(rim.length / 3)]!;
        pushPeriBuilding(p0[0], p0[1], 14, 14, cellAng, 'mine-head', 'oct', 3, 2);
        pushPeriBuilding(p1[0], p1[1], 19, 12, cellAng, 'smelter', 'l', 2, 1);
        if (p2 !== p0 && p2 !== p1) {
          pushPeriBuilding(p2[0], p2[1], 15, 10, cellAng, 'barn', 'rect', 2, 0);
        }
      }
    } else if (extractiveKind === 'quarry') {
      const qLabel =
        biome === 'mediterranean-scrub' || style === 'greco-roman'
          ? 'Marble Quarry'
          : elev >= 850
            ? 'Granite Quarry'
            : 'Limestone Quarry';
      pushGround(poly, 'industrial-yard', 0, 9, qLabel, 'stone', 'Quarry');
      pushEnclosure(poly, 'dry-stone');
      const bench1 = insetConvexPoly(poly, 12);
      if (bench1.length >= 3 && polygonStats(bench1).area >= 1200) {
        pushGround(bench1, 'quarry-pit', 0, 10, qLabel, 'stone', 'Quarry');
        const bench2 = insetConvexPoly(bench1, 12);
        if (bench2.length >= 3 && polygonStats(bench2).area >= 450) {
          pushGround(bench2, 'quarry-pit', 2, 11, qLabel, 'stone', 'Quarry');
        }
      }
      const spot = pickInteriorCorner(10);
      if (spot) pushPeriBuilding(spot[0], spot[1], 16, 10, cellAng, 'barn', 'rect', 2, 1);
    } else {
      const saltLabel = onCoast ? 'Coastal Saltern' : 'Brine Saltworks';
      const pans = bisectConvexPoly(poly, 2, 2.4, rng, 950, 14);
      for (let pi = 0; pi < pans.length; pi++) {
        pushGround(pans[pi]!, 'salt-pan', pi % 4, 9, saltLabel, 'salt', 'Saltworks');
      }
      pushEnclosure(poly, 'dry-stone');
      const spot = pickInteriorCorner(12);
      if (spot) pushPeriBuilding(spot[0], spot[1], 16, 10, cellAng, 'kiln', 'rect', 2, 1);
    }
    return;
  }
  const indRolePart = periUrbanBeltPopulateParcelBodyIndRole(given, pickInteriorCornerPart);
  const { indRole } = indRolePart;
  const { ci, prod, sectors, wantsMine } = pickInteriorCornerPart;
  if (indRole) {
    if (indRole === 'rail-yard') {
      const hasTimber = (prod.timber ?? 0) > 15 || (sectors.forestry ?? 0) >= 0.08;
      pushGround(poly, 'industrial-yard', 0, 9, hasTimber ? 'Timber Yard' : 'Freight Yard', hasTimber ? 'timber' : 'stone', 'Railside yard');
      pushEnclosure(poly, 'dry-stone');
      const yards = bisectConvexPoly(poly, 1, 3.0, rng, 1400, 18);
      for (let yi = 0; yi < yards.length; yi++) {
        const ys = polygonStats(yards[yi]!);
        pushPeriBuilding(ys.cx, ys.cy, 20, 11, cellAng, yi === 0 && hasTimber ? 'sawmill' : 'warehouse', 'rect', 2, yi);
      }
    } else if (indRole === 'tannery') {
      const isDye = (prod.textiles ?? 0) > (prod.leatherwork ?? 0) * 1.25;
      pushGround(
        poly,
        'industrial-yard',
        2,
        9,
        isDye ? 'Dyeworks' : 'Tannery',
        isDye ? 'textiles' : 'leatherwork',
        'Industrial quarter',
      );
      pushEnclosure(poly, 'dry-stone');
      const yards = bisectConvexPoly(poly, 1, 3.0, rng, 1400, 18);
      for (let yi = 0; yi < yards.length; yi++) {
        const ys = polygonStats(yards[yi]!);
        pushPeriBuilding(ys.cx, ys.cy, 20, 12, cellAng, yi === 0 ? 'tannery' : 'warehouse', yi === 0 ? 'l' : 'rect', 2, yi);
      }
    } else {
      const isFoundry = wantsMine || (prod.metalware ?? 0) >= (prod.pottery ?? 0);
      const isBrick = !isFoundry && ci % 2 === 0;
      const label = isFoundry ? 'Iron Foundry' : isBrick ? 'Brickworks' : 'Pottery Kilns';
      const good: TradeGood = isFoundry ? 'metalware' : 'pottery';
      pushGround(poly, 'industrial-yard', 1, 9, label, good, 'Industrial quarter');
      pushEnclosure(poly, 'dry-stone');
      const yards = bisectConvexPoly(poly, 1, 3.0, rng, 1400, 18);
      for (let yi = 0; yi < yards.length; yi++) {
        const ys = polygonStats(yards[yi]!);
        const bk: CityBuildingKind = isFoundry
          ? yi === 0
            ? 'smelter'
            : 'smithy'
          : yi === 0
            ? 'kiln'
            : 'workshop';
        pushPeriBuilding(ys.cx, ys.cy, 19, 12, cellAng, bk, bk === 'kiln' ? 'round' : 'l', 2, yi + 1);
      }
    }
    return;
  }
  const { squeezedBetweenRails } = pickInteriorCornerPart;
  // Never maroon plowed cropland or livestock pastures in a narrow spark-prone wedge between two rail lines!
  if (squeezedBetweenRails) return;
  const {
    clusterAPolys, clusterAProd, clusterBPolys, clusterBProd, orchardAxisA, orchardAxisB, orchardCluster, populateOrchardCanopies,
    pushExteriorEnclosure, seed, vineyardAxisRad,
  } = pickInteriorCornerPart;
  // Contiguous Orchard / Vineyard cluster (seamless plot with exterior-only perimeter wall & 100% fill!)
  if (orchardCluster) {
    const cProd = orchardCluster === 'A' ? clusterAProd : clusterBProd.now;
    const cPolys = orchardCluster === 'A' ? clusterAPolys : clusterBPolys;
    const cAxis = cProd.isTrellis
      ? vineyardAxisRad
      : orchardCluster === 'A'
        ? orchardAxisA
        : orchardAxisB;
    pushGround(poly, 'orchard', orchardCluster === 'A' ? 0 : 1, 9, cProd.label, cProd.good, cProd.form);
    pushExteriorEnclosure(poly, cPolys);
    populateOrchardCanopies(poly, cAxis, Boolean(cProd.isTrellis));
    if (seed.ringFrac < 0.36 && rng.next() < 0.35) {
      const spot = pickInteriorCorner(12);
      if (spot) {
        const bKind: CityBuildingKind =
          cProd.good === 'wine' || cProd.good === 'cider' ? 'brewery' : 'barn';
        pushPeriBuilding(spot[0], spot[1], 14, 9.5, cAxis, bKind, 'rect', 2, 1);
      }
    }
    return;
  }
  const nearMinePitPart = periUrbanBeltPopulateParcelBodyNearMinePit(pickInteriorCornerPart);
  const { nearMinePit } = nearMinePitPart;
  const { precip, regime } = pickInteriorCornerPart;
  if (nearMinePit) {
    const p = resolveParcelProduce('pasture', regime, style, biome, tempC, precip, 0.65);
    pushGround(poly, 'pasture', ci % 4, 9, p.label, p.good, 'Upland pasture');
    pushEnclosure(poly, 'dry-stone');
    return;
  }
  const isInnerPart = periUrbanBeltPopulateParcelBodyIsInner(pickInteriorCornerPart);
  const { isInner, nearRiver, nearRoad } = isInnerPart;
  const {
    draftPaddocksPlaced, isPastoralOnly, maxDraftPaddocks, maxWindmills, pastureBias, pickPastureRoll, produceRoll, roleRoll, stats,
    windmillsPlaced,
  } = pickInteriorCornerPart;
  if (isInner) {
    // Inner Von Thünen belt hugging the town edge:
    // 1) Small subdivided market gardens & draft paddocks right beside town gates/roads
    // 2) Water-meadows & dairy pastures along rivers
    if (!isPastoralOnly && nearRoad && roleRoll < 0.58) {
      const smallPlots = bisectConvexPoly(poly, 2, 2.2, rng, 1050, 15);
      for (let gi = 0; gi < smallPlots.length; gi++) {
        const makeDraft =
          gi === 0 && draftPaddocksPlaced.now < maxDraftPaddocks && rng.next() < 0.45;
        if (makeDraft) {
          draftPaddocksPlaced.now++;
          const prod = resolveParcelProduce('pasture', regime, style, biome, tempC, precip, rng.next(), {
            isInner: true,
            isDraftPaddock: true,
          });
          pushGround(smallPlots[gi]!, 'pasture', (ci + gi) % 4, 10, prod.label, prod.good, prod.form);
          pushEnclosure(smallPlots[gi]!);
          const pStats = polygonStats(smallPlots[gi]!);
          if (pStats.area >= 1200) {
            pushPeriBuilding(pStats.cx, pStats.cy, 12, 8, cellAng, 'barn', 'rect', 1, 1);
          }
        } else {
          const prod = resolveParcelProduce('garden', regime, style, biome, tempC, precip, rng.next(), {
            isInner: true,
          });
          pushGround(smallPlots[gi]!, 'garden', (ci + gi) % 4, 10, prod.label, prod.good, prod.form);
          pushEnclosure(smallPlots[gi]!);
        }
      }
      if (windmillsPlaced.now < maxWindmills && rng.next() < 0.25) {
        windmillsPlaced.now++;
        pushPeriBuilding(stats.cx, stats.cy, 13, 13, cellAng, 'mill', 'oct', 3, 2);
      }
    } else if (nearRiver) {
      const prod = resolveParcelProduce('pasture', regime, style, biome, tempC, precip, pickPastureRoll(produceRoll), {
        isInner: true,
        nearRiver: true,
      });
      pushGround(poly, 'pasture', ci % 4, 9, prod.label, prod.good, prod.form);
      pushEnclosure(poly);
      if (rng.next() < 0.45) {
        const spot = pickInteriorCorner(14);
        if (spot) pushPeriBuilding(spot[0], spot[1], 16, 10, cellAng, 'barn', 'rect', 2, 2);
      }
    } else if (isPastoralOnly || roleRoll < 0.62 + pastureBias * 0.6) {
      if (draftPaddocksPlaced.now < maxDraftPaddocks && stats.area > 7500 && rng.next() < 0.30) {
        const parts = bisectConvexPoly(poly, 1, 2.6, rng, 2200, 18);
        for (let pi = 0; pi < parts.length; pi++) {
          const isDraft = pi === 0 && draftPaddocksPlaced.now < maxDraftPaddocks;
          if (isDraft) draftPaddocksPlaced.now++;
          const prod = resolveParcelProduce('pasture', regime, style, biome, tempC, precip, pickPastureRoll(rng.next()), {
            isInner: true,
            isDraftPaddock: isDraft,
            nearRiver,
          });
          pushGround(parts[pi]!, 'pasture', (ci + pi) % 4, 9, prod.label, prod.good, prod.form);
          pushEnclosure(parts[pi]!);
        }
      } else {
        const prod = resolveParcelProduce('pasture', regime, style, biome, tempC, precip, pickPastureRoll(produceRoll), {
          isInner: true,
          nearRiver,
        });
        pushGround(poly, 'pasture', ci % 4, 9, prod.label, prod.good, prod.form);
        pushEnclosure(poly);
      }
      if (rng.next() < 0.45) {
        const spot = pickInteriorCorner(14);
        if (spot) pushPeriBuilding(spot[0], spot[1], 16, 10, cellAng, 'barn', 'rect', 2, 2);
      }
    } else {
      const gardenPlots = bisectConvexPoly(poly, 2, 2.2, rng, 1050, 15);
      for (let gi = 0; gi < gardenPlots.length; gi++) {
        const prod = resolveParcelProduce('garden', regime, style, biome, tempC, precip, rng.next(), {
          isInner: true,
        });
        pushGround(gardenPlots[gi]!, 'garden', (ci + gi) % 4, 10, prod.label, prod.good, prod.form);
        pushEnclosure(gardenPlots[gi]!);
      }
      if (windmillsPlaced.now < maxWindmills && rng.next() < 0.30) {
        windmillsPlaced.now++;
        pushPeriBuilding(stats.cx, stats.cy, 13, 13, cellAng, 'mill', 'oct', 3, 2);
      }
    }
    return;
  }
  const periUrbanBeltPopulateParcelBodyPart5Part = periUrbanBeltPopulateParcelBodyPeriUrbanBeltPopulateParcelBodyPart5(pickInteriorCornerPart, isInnerPart);
}
