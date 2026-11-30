import {
  bisectConvexPoly,
  insetConvexPoly,
  pointInPoly,
  polygonStats,
  resolveParcelProduce,
  sliceConvexPolyIntoStrips,
} from '../cadastral-fields.js';
import { regularPoly } from '../geom-helpers.js';
import type { PeriUrbanBeltPopulateParcelBodyIsInner } from './is-inner.js';
import type { PeriUrbanBeltPopulateParcelBodyPickInteriorCorner } from './pick-interior-corner.js';
import { type CityGroundKind, encodeMeterPolyline } from '@fantasy-maps/core';

/** Part of `periUrbanBeltPopulateParcelBody`: Set-up. */
export function periUrbanBeltPopulateParcelBodyPeriUrbanBeltPopulateParcelBodyPart5(
  pickInteriorCornerPart: PeriUrbanBeltPopulateParcelBodyPickInteriorCorner, isInnerPart: PeriUrbanBeltPopulateParcelBodyIsInner,
) {
  const {
    biome, cellAng, ci, ctx, isPastoralOnly, pastureBias, pickInteriorCorner, pickPastureRoll, poly, populateOrchardCanopies, precip,
    produceRoll, pushEnclosure, pushGround, pushPeriBuilding, regime, rng, roleRoll, seed, stats, style, tempC, waterLines, wlId,
  } = pickInteriorCornerPart;
  const { nearRiver } = isInnerPart;
  // Outer agrarian quilt: river water-meadows, broad regional arable fields, and extensive outer pastures
  if (nearRiver && !isPastoralOnly && roleRoll < 0.52) {
    const prod = resolveParcelProduce('pasture', regime, style, biome, tempC, precip, pickPastureRoll(produceRoll), {
      nearRiver: true,
    });
    pushGround(poly, 'pasture', ci % 4, 9, prod.label, prod.good, prod.form);
    pushEnclosure(poly);
    if (rng.next() < 0.28) {
      const spot = pickInteriorCorner(15);
      if (spot) pushPeriBuilding(spot[0], spot[1], 16, 10, cellAng, 'barn', 'rect', 2, 1);
    }
  } else if (
    isPastoralOnly ||
    regime === 'pastoral-steppe' ||
    (seed.ringFrac > 0.68 && roleRoll > 0.72 - pastureBias) ||
    roleRoll > 0.88 - pastureBias
  ) {
    const prod = resolveParcelProduce('pasture', regime, style, biome, tempC, precip, pickPastureRoll(produceRoll));
    pushGround(poly, 'pasture', ci % 4, 9, prod.label, prod.good, prod.form);
    pushEnclosure(poly);
    if (rng.next() < 0.26) {
      const spot = pickInteriorCorner(16);
      if (spot) pushPeriBuilding(spot[0], spot[1], 17, 11, cellAng, 'barn', 'rect', 2, 1);
    }
  } else if (regime === 'rice-paddy') {
    const basins = bisectConvexPoly(poly, 2, 2.2, rng, 1400, 16);
    for (let bi = 0; bi < basins.length; bi++) {
      const prod = resolveParcelProduce('paddy', regime, style, biome, tempC, precip, rng.next());
      pushGround(basins[bi]!, 'paddy', (ci + bi) % 4, 9, prod.label, prod.good, prod.form);
    }
    if (rng.next() < 0.25) {
      const spot = pickInteriorCorner(14);
      if (spot) pushPeriBuilding(spot[0], spot[1], 13, 9, cellAng, 'barn', 'rect', 1, 0);
    }
  } else if (regime === 'chinampa-beds') {
    const beds = sliceConvexPolyIntoStrips(poly, cellAng, 3, 5.2);
    for (let bi = 0; bi < beds.length; bi++) {
      const bKind: CityGroundKind = bi % 2 === 0 ? 'paddy' : 'field';
      const prod = resolveParcelProduce(bKind, regime, style, biome, tempC, precip, rng.next());
      pushGround(beds[bi]!, bKind, (ci + bi) % 4, 9, prod.label, prod.good, prod.form);
    }
    const cosA = Math.cos(cellAng);
    const sinA = Math.sin(cellAng);
    const halfSpan = Math.min(80, Math.sqrt(stats.area) * 0.42);
    waterLines.push({
      id: wlId.now++,
      kind: 'canal',
      coords: encodeMeterPolyline([
        [stats.cx - cosA * halfSpan, stats.cy - sinA * halfSpan],
        [stats.cx + cosA * halfSpan, stats.cy + sinA * halfSpan],
      ]),
      widthMeters: 4.2,
      minZoom: 10,
    });
  } else if (regime === 'hillside-terrace') {
    const bands = sliceConvexPolyIntoStrips(poly, ctx.contourAngleRad, 3, 2.6);
    for (let bi = 0; bi < bands.length; bi++) {
      const prod = resolveParcelProduce('terrace', regime, style, biome, tempC, precip, rng.next());
      pushGround(bands[bi]!, 'terrace', (ci + bi) % 4, 9, prod.label, prod.good, prod.form);
      pushEnclosure(bands[bi]!);
    }
  } else if (regime === 'bocage-paddocks') {
    const closes = stats.area > 12_000 ? bisectConvexPoly(poly, 1, 3.0, rng) : [poly];
    for (let bi = 0; bi < closes.length; bi++) {
      const cKind: CityGroundKind = bi % 2 === 0 ? 'field' : 'pasture';
      const prod = resolveParcelProduce(cKind, regime, style, biome, tempC, precip, rng.next());
      pushGround(closes[bi]!, cKind, (ci + bi) % 4, 9, prod.label, prod.good, prod.form);
      pushEnclosure(closes[bi]!);
    }
    if (rng.next() < 0.28) {
      const spot = pickInteriorCorner(16);
      if (spot) pushPeriBuilding(spot[0], spot[1], 16, 10, cellAng, 'barn', 'l', 2, 1);
    }
  } else if (regime === 'irrigated-basin') {
    const halves = bisectConvexPoly(poly, 1, 4.4, rng);
    for (let bi = 0; bi < halves.length; bi++) {
      const prod = resolveParcelProduce('field', regime, style, biome, tempC, precip, rng.next());
      pushGround(halves[bi]!, 'field', (ci + bi * 2) % 4, 9, prod.label, prod.good, prod.form);
    }
    const cosA = Math.cos(cellAng);
    const sinA = Math.sin(cellAng);
    const halfSpan = Math.min(75, Math.sqrt(stats.area) * 0.42);
    waterLines.push({
      id: wlId.now++,
      kind: 'canal',
      coords: encodeMeterPolyline([
        [stats.cx - cosA * halfSpan, stats.cy - sinA * halfSpan],
        [stats.cx + cosA * halfSpan, stats.cy + sinA * halfSpan],
      ]),
      widthMeters: 4.0,
      minZoom: 10,
    });
  } else if (regime === 'agroforestry-milpa') {
    const mKind: CityGroundKind = ci % 4 === 0 ? 'orchard' : 'field';
    const prod = resolveParcelProduce(mKind, regime, style, biome, tempC, precip, produceRoll);
    pushGround(poly, mKind, ci % 4, 9, prod.label, prod.good, prod.form);
    if (mKind === 'orchard') {
      populateOrchardCanopies(poly, cellAng, Boolean(prod.isTrellis));
    } else {
      const canopyInset = insetConvexPoly(poly, 10);
      if (canopyInset.length >= 3) {
        const cStats = polygonStats(canopyInset);
        for (let t = 0; t < 6; t++) {
          const tx = cStats.cx + rng.range(-0.36, 0.36) * (cStats.maxX - cStats.minX);
          const ty = cStats.cy + rng.range(-0.36, 0.36) * (cStats.maxY - cStats.minY);
          if (pointInPoly(tx, ty, canopyInset)) {
            pushGround(regularPoly(7, 6.8, cellAng + t, tx, ty), 'canopy-zone', 3, 11);
          }
        }
      }
    }
  } else if (regime === 'centuriated-grid') {
    const blocks = bisectConvexPoly(poly, 1, 3.0, rng);
    for (let bi = 0; bi < blocks.length; bi++) {
      const prod = resolveParcelProduce('field', regime, style, biome, tempC, precip, rng.next());
      pushGround(blocks[bi]!, 'field', (ci + bi) % 4, 9, prod.label, prod.good, prod.form);
      pushEnclosure(blocks[bi]!);
    }
  } else {
    // Open-field furlongs: slice each organic furlong into 3-5 abutting single-crop strips
    const stripCount = stats.area > 16_000 ? 5 : stats.area > 9_000 ? 4 : 3;
    const strips = sliceConvexPolyIntoStrips(poly, cellAng, stripCount, 2.0);
    // Primary crop for the furlong, with realistic neighboring rotation strips & occasional fallow
    const primaryProd = resolveParcelProduce('field', regime, style, biome, tempC, precip, produceRoll * 0.88);
    const secondaryProd = resolveParcelProduce('field', regime, style, biome, tempC, precip, ((produceRoll + 0.37) % 0.88));
    const fallowProd = resolveParcelProduce('field', regime, style, biome, tempC, precip, 0.96);
    for (let si = 0; si < strips.length; si++) {
      const stripProd =
        si === strips.length - 1 && rng.next() < 0.28
          ? fallowProd
          : si % 2 === 1 && rng.next() < 0.35
            ? secondaryProd
            : primaryProd;
      pushGround(strips[si]!, 'field', (ci + si) % 4, 9, stripProd.label, stripProd.good, stripProd.form);
    }
    if (rng.next() < 0.24) {
      const spot = pickInteriorCorner(16);
      if (spot) {
        pushPeriBuilding(spot[0], spot[1], 17, 10.5, cellAng, 'barn', 'rect', 2, 1);
        const cotX = spot[0] + Math.cos(cellAng) * 16;
        const cotY = spot[1] + Math.sin(cellAng) * 16;
        if (pointInPoly(cotX, cotY, poly)) {
          pushPeriBuilding(cotX, cotY, 11, 8.5, cellAng, 'residential', 'rect', 1, 0);
        }
      }
    }
  }
}

export type PeriUrbanBeltPopulateParcelBodyPeriUrbanBeltPopulateParcelBodyPart5 = ReturnType<typeof periUrbanBeltPopulateParcelBodyPeriUrbanBeltPopulateParcelBodyPart5>;
