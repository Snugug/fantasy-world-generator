import { buildOrganicVoronoiCells, resolveParcelProduce } from '../cadastral-fields.js';
import { ensureClosedUniqueRing, lShapePoly, type Pt, rectPoly, regularPoly } from '../geom-helpers.js';
import { onStationFootprint } from '../station-layout.js';
import type { BuildPeriUrbanBeltArgs } from './build-peri-urban-belt-args.js';
import type { PeriUrbanBeltCollectPassingRoutes } from './collect-passing-routes.js';
import type { PeriUrbanBeltSettlement } from './settlement.js';
import { fenceMaterialForStyle } from './split-poly-across-segments.js';
import {
  type CityBuildingFootprint,
  type CityBuildingKind,
  type CityGroundArea,
  type CityGroundKind,
  type CityWallSegment,
  type CityWaterLine,
  encodeMeterPolyline,
  encodeMeterRing,
  quantizeCityMeters,
  type TradeGood,
  type WallMaterial,
} from '@fantasy-maps/core';

/**
 * Part of `buildPeriUrbanBelt`: `outerGuardCount`, `maxExtent`, `voronoiCells`, `groundAreas`, `waterLines`, `enclosures` and what goes with them.
 */
export function periUrbanBeltPushCanopy(
  args: BuildPeriUrbanBeltArgs, settlementPart: PeriUrbanBeltSettlement, collectPassingRoutesPart: PeriUrbanBeltCollectPassingRoutes,
) {
  const { ctx, rng } = args;
  const { biome, center, settlement, style, styleIndex } = settlementPart;
  const {
    baseDepth, cellSpacing, flux, innerGuardCount, innerRAt, isPointCorridorBlocked, meanUrbanR, outerRAt, precip, regime, ringCount,
    seeds, tempC,
  } = collectPassingRoutesPart;
  for (let i = 0; i < innerGuardCount; i++) {
    const a = (i / innerGuardCount) * Math.PI * 2;
    const r = Math.max(40, innerRAt(a) - cellSpacing * 0.42);
    seeds.push({
      x: center[0] + Math.cos(a) * r,
      y: center[1] + Math.sin(a) * r,
      ringFrac: -0.2,
      isGuard: true,
    });
  }
  // Farmland parcel rings filling the apron continuously
  for (let ring = 0; ring < ringCount; ring++) {
    const baseFrac = (ring + 0.5) / ringCount;
    const approxR = meanUrbanR.now + baseDepth * baseFrac;
    const count = Math.max(10, Math.min(34, Math.round((2 * Math.PI * approxR) / cellSpacing)));
    const phase = (ring % 2) * (Math.PI / count) + ctx.primaryAxisRad;
    for (let i = 0; i < count; i++) {
      const a = phase + (i / count) * Math.PI * 2 + rng.range(-0.28 / count, 0.28 / count) * Math.PI * 2;
      const inR = innerRAt(a);
      const outR = outerRAt(a);
      const frac = Math.max(0.08, Math.min(0.94, baseFrac + rng.range(-0.14 / ringCount, 0.14 / ringCount)));
      const r = inR + (outR - inR) * frac;
      const x = center[0] + Math.cos(a) * r;
      const y = center[1] + Math.sin(a) * r;
      if (Math.abs(x) > 7200 || Math.abs(y) > 7200) continue;
      if (!ctx.isDry(x, y, 8)) continue;
      if (onStationFootprint(ctx.station, x, y, 22)) continue;
      seeds.push({ x, y, ringFrac: frac, isGuard: false });
    }
  }
  // Outer guard ring beyond the undulating outer apron so exterior field boundaries stay organic
  const outerGuardCount = Math.max(20, Math.min(48, Math.round((2 * Math.PI * (meanUrbanR.now + baseDepth)) / (cellSpacing * 0.9))));
  for (let i = 0; i < outerGuardCount; i++) {
    const a = (i / outerGuardCount) * Math.PI * 2 + rng.range(-0.04, 0.04);
    const r = outerRAt(a) + cellSpacing * 0.55;
    seeds.push({
      x: center[0] + Math.cos(a) * r,
      y: center[1] + Math.sin(a) * r,
      ringFrac: 1.2,
      isGuard: true,
    });
  }
  const maxExtent = Math.min(7600, meanUrbanR.now + baseDepth * 1.65 + cellSpacing * 1.5);
  const voronoiCells = buildOrganicVoronoiCells(seeds, [
    center[0] - maxExtent,
    center[1] - maxExtent,
    center[0] + maxExtent,
    center[1] + maxExtent,
  ]);
  const groundAreas: CityGroundArea[] = [];
  const waterLines: CityWaterLine[] = [];
  const enclosures: CityWallSegment[] = [];
  const periBuildings: CityBuildingFootprint[] = [];
  const fenceMat = fenceMaterialForStyle(style);
  const wardId = settlement.wards[settlement.wards.length - 1]?.id ?? 'ward-periurban';
  let gId = 80_000 + settlement.id * 400;
  const wlId = { now: 90_000 + settlement.id * 80 };
  const encId = { now: 95_000 + settlement.id * 240 };
  let bId = 85_000 + settlement.id * 160;
  const pushGround = (
    rawPts: Pt[],
    kind: CityGroundKind,
    tone: number,
    _minZoom = 7,
    detailLabel?: string,
    produceGood?: TradeGood,
    parcelForm?: string,
  ): boolean => {
    const clean = ensureClosedUniqueRing(rawPts, 10);
    if (!clean) return false;
    const ring = encodeMeterRing(clean);
    if (kind === 'canopy-zone') noteCanopyRing(ring);
    groundAreas.push({
      id: gId++,
      kind,
      wardId,
      ring,
      tone: tone & 3,
      // Emit continuously from z7 (same zoom as city-ground layer) so fields, canopies & intramural plots
      // never pop in abruptly at mid-zooms — everything scales continuously like a real map.
      minZoom: 7,
      styleIndex,
      detailLabel,
      parcelForm,
      produceGood,
    });
    return true;
  };
  // Extremes of the stored integers of every canopy ring, kept as the rings are written: there are far
  // more canopies than anything else, and the belt's bounds need only these four numbers from them.
  const canopyMinQx = { now: 32767 };
  const canopyMinQy = { now: 32767 };
  const canopyMaxQx = { now: -32768 };
  const canopyMaxQy = { now: -32768 };
  const noteCanopyRing = (ring: Int16Array): void => {
    for (let i = 0; i + 1 < ring.length; i += 2) {
      const qx = ring[i]!;
      const qy = ring[i + 1]!;
      if (qx < canopyMinQx.now) canopyMinQx.now = qx;
      if (qx > canopyMaxQx.now) canopyMaxQx.now = qx;
      if (qy < canopyMinQy.now) canopyMinQy.now = qy;
      if (qy > canopyMaxQy.now) canopyMaxQy.now = qy;
    }
  };
  /**
   * `pushGround(pts, 'canopy-zone', 3, 11)` for a tree crown or vine row: a counter-clockwise polygon with
   * finite corners, sides of 3 m or more and an area of 17 m² or more. `ensureClosedUniqueRing` returns such
   * a ring unchanged (its thresholds are 0.25 m and 10 m²) and `encodeMeterRing` drops no closing corner
   * from it, so each corner is quantized as it is.
   */
  const pushCanopy = (pts: ReadonlyArray<Pt>): void => {
    const n = pts.length;
    const ring = new Int16Array(n * 2);
    for (let i = 0; i < n; i++) {
      const qx = quantizeCityMeters(pts[i]![0]);
      const qy = quantizeCityMeters(pts[i]![1]);
      ring[i * 2] = qx;
      ring[i * 2 + 1] = qy;
      if (qx < canopyMinQx.now) canopyMinQx.now = qx;
      if (qx > canopyMaxQx.now) canopyMaxQx.now = qx;
      if (qy < canopyMinQy.now) canopyMinQy.now = qy;
      if (qy > canopyMaxQy.now) canopyMaxQy.now = qy;
    }
    groundAreas.push({
      id: gId++,
      kind: 'canopy-zone',
      wardId,
      ring,
      tone: 3,
      minZoom: 7,
      styleIndex,
      detailLabel: undefined,
      parcelForm: undefined,
      produceGood: undefined,
    });
  };
  const pushEnclosure = (ringPts: Pt[], material: WallMaterial = fenceMat): void => {
    if (ringPts.length < 3) return;
    enclosures.push({
      id: encId.now++,
      coords: encodeMeterPolyline([...ringPts, ringPts[0]!]),
      material,
      thicknessMeters: 1.05,
      enclosureRank: 0,
      minZoom: 7,
      styleIndex,
    });
  };
  const pushPeriBuilding = (
    x: number,
    y: number,
    w: number,
    d: number,
    ang: number,
    kind: CityBuildingKind,
    shape: 'rect' | 'l' | 'oct' | 'round' = 'rect',
    heightClass: 1 | 2 | 3 = 2,
    roofTone = 0,
  ): void => {
    if (!ctx.isDry(x, y, Math.max(w, d) * 0.6)) return;
    if (isPointCorridorBlocked(x, y, Math.max(w, d) * 0.55)) return;
    let pts: Pt[];
    if (shape === 'oct') pts = regularPoly(8, Math.max(w, d) * 0.5, ang, x, y);
    else if (shape === 'round') pts = regularPoly(10, Math.max(w, d) * 0.5, ang, x, y);
    else if (shape === 'l') pts = lShapePoly(w, d, 0.5, 0.5, ang, x, y);
    else pts = rectPoly(w, d, ang, x, y);
    const clean = ensureClosedUniqueRing(pts, 4);
    if (!clean) return;
    periBuildings.push({
      id: bId++,
      wardId,
      kind,
      ring: encodeMeterRing(clean),
      roofTone: roofTone & 3,
      heightClass,
      minZoom: 10,
      styleIndex,
    });
  };
  const isAridNoRiver = biome === 'desert' && flux < 4 && ctx.localRiverRuns.length === 0;
  const isPastoralOnly = biome === 'tundra' || biome === 'alpine' || style === 'nomadic' || isAridNoRiver;
  const orchardOk =
    !isPastoralOnly &&
    (biome === 'mediterranean-scrub' ||
      biome === 'temperate-deciduous-forest' ||
      biome === 'temperate-rainforest' ||
      biome === 'tropical-seasonal-forest' ||
      biome === 'tropical-rainforest' ||
      (biome === 'desert' && flux >= 4));
  // Coherent angular anchor sectors for connected-component orchard/vineyard plots (never jumping across roads/rivers!)
  const orchardSectorA = rng.range(-Math.PI, Math.PI);
  const orchardSectorB = ((orchardSectorA + Math.PI * 0.92 + rng.range(-0.35, 0.35) + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
  const angDiff = (a: number, b: number): number => {
    let d = Math.abs(a - b) % (Math.PI * 2);
    if (d > Math.PI) d = Math.PI * 2 - d;
    return d;
  };
  // Single consistent solar/contour trellis axis across the whole settlement so adjacent vineyards
  // ALWAYS align in parallel facing the sun (north-south +/- ~7 deg, or contour-hugging on steep hills).
  const vineyardAxisRad =
    regime === 'hillside-terrace'
      ? ctx.contourAngleRad
      : Math.PI * 0.5 + rng.range(-0.12, 0.12);
  const orchardAxisA = vineyardAxisRad + rng.range(-0.18, 0.18);
  const orchardAxisB = vineyardAxisRad + rng.range(-0.18, 0.18);
  // Read settlement economy early so peri-urban orchards, vineyards, pastures, and fields align
  // with what the settlement actually produces and exports!
  const surplus = settlement.economy.surplusDeficit ?? {};
  const prod = settlement.economy.production ?? {};
  const sectors = settlement.economy.sectors ?? {};
  const prefersWine = (surplus.wine ?? 0) > 0.5 || (prod.wine ?? 0) > 1;
  const prefersOlive = (surplus['olive-oil'] ?? 0) > 0.5 || (prod['olive-oil'] ?? 0) > 1;
  const prefersCider = (surplus.cider ?? 0) > 0.5 || (prod.cider ?? 0) > 1;
  const prefersWool = (surplus.wool ?? 0) > (surplus.dairy ?? 0) && (prod.wool ?? 0) > 1;
  const prefersDairy = (surplus.dairy ?? 0) > 1 || (prod.dairy ?? 0) > (prod.wool ?? 0) * 1.4;
  const pastureBias = (() => {
    const livestockVal = (prod.livestock ?? 0) + (prod.dairy ?? 0) * 1.2 + (prod.wool ?? 0) * 2.5;
    const grainVal = prod.grain ?? 0;
    if (livestockVal <= 0 && grainVal <= 0) return 0;
    const share = livestockVal / Math.max(1, livestockVal + grainVal * 0.45);
    return Math.max(-0.18, Math.min(0.28, share - 0.35));
  })();
  const pickPastureRoll = (rawRoll: number): number => {
    if (prefersWool && rawRoll > 0.25 && rawRoll < 0.78) return 0.56;
    if (prefersDairy && rawRoll < 0.62) return 0.22;
    return rawRoll;
  };
  // One consistent crop per contiguous orchard/vineyard cluster, aligned to the town's actual
  // specialty output (wine, olive oil, cider, or regional fruit) with distinct crops for A vs B!
  const pickOrchardClusterProduce = (
    prefer: 'wine' | 'olive' | 'cider' | null,
    fallbackRoll: number,
  ) => {
    const probeRolls = [0.12, 0.48, 0.72, 0.88, fallbackRoll];
    if (prefer) {
      const targetGood: TradeGood =
        prefer === 'wine' ? 'wine' : prefer === 'olive' ? 'olive-oil' : 'cider';
      for (const r of probeRolls) {
        const cand = resolveParcelProduce('orchard', regime, style, biome, tempC, precip, r, { isInner: true });
        if (cand.good === targetGood) return cand;
      }
    }
    return resolveParcelProduce('orchard', regime, style, biome, tempC, precip, fallbackRoll, { isInner: true });
  };
  const clusterAPref = prefersWine ? 'wine' : prefersOlive ? 'olive' : prefersCider ? 'cider' : null;
  const clusterBPref =
    prefersOlive && clusterAPref !== 'olive'
      ? 'olive'
      : prefersCider && clusterAPref !== 'cider'
        ? 'cider'
        : prefersWine && clusterAPref !== 'wine'
          ? 'wine'
          : null;
  const clusterAProd = pickOrchardClusterProduce(clusterAPref, rng.next());
  const clusterBProd = { now: pickOrchardClusterProduce(clusterBPref, (rng.next() + 0.45) % 1) };
  if (clusterBProd.now.label === clusterAProd.label) {
    clusterBProd.now = resolveParcelProduce('orchard', regime, style, biome, tempC, precip, (rng.next() + 0.68) % 1, { isInner: true });
  }
  return {
    angDiff, canopyMaxQx, canopyMaxQy, canopyMinQx, canopyMinQy, clusterAProd, clusterBProd, encId, enclosures, fenceMat, groundAreas,
    isAridNoRiver, isPastoralOnly, orchardAxisA, orchardAxisB, orchardOk, orchardSectorA, orchardSectorB, pastureBias, periBuildings,
    pickPastureRoll, prod, pushCanopy, pushEnclosure, pushGround, pushPeriBuilding, sectors, surplus, vineyardAxisRad, voronoiCells,
    waterLines, wlId,
  };
}

export type PeriUrbanBeltPushCanopy = ReturnType<typeof periUrbanBeltPushCanopy>;
