import { ensureClosedUniqueRing, insetPoly, pointInPoly, polygonCentroid, type Pt, regularPoly } from '../geom-helpers.js';
import { buildPlazaRing, chooseWardSeed, clipPolygonByBisector, findMatchingWardRule } from './choose-ward-seed.js';
import type { PartitionCityWardsArgs } from './partition-city-wards-args.js';
import { type CityGroundArea, type CityWardPolygon, encodeMeterRing } from '@fantasy-maps/core';

/**
 * Part of `partitionCityWards`: `settlement`, `dryEnvelope`, `baseRadiusM`, `sourceWards`, `seeds`, `basePoly` and what goes with them.
 */
export function partitionCityWardsSeeds(args: PartitionCityWardsArgs) {
  const { ctx, rng } = args;
  const { settlement, dryEnvelope, baseRadiusM } = ctx;
  const sourceWards = settlement.wards;
  const seeds: Pt[] = sourceWards.map((w, idx) =>
    chooseWardSeed(
      w,
      idx,
      sourceWards.length,
      ctx,
      findMatchingWardRule(w, ctx.palimpsest.wardStyleSpec(w, idx).wards),
      rng,
    ),
  );
  // Separate identical/nearly identical seeds slightly so Voronoi bisectors remain crisp
  for (let i = 0; i < seeds.length; i++) {
    for (let j = i + 1; j < seeds.length; j++) {
      const dx = seeds[j]![0] - seeds[i]![0];
      const dy = seeds[j]![1] - seeds[i]![1];
      if (Math.hypot(dx, dy) < 12) {
        const a = (j * 2.39996) % (Math.PI * 2);
        seeds[j] = [seeds[j]![0] + Math.cos(a) * 18, seeds[j]![1] + Math.sin(a) * 18];
      }
    }
  }
  const basePoly = ensureClosedUniqueRing(dryEnvelope, 50) ?? regularPoly(16, baseRadiusM, 0, ctx.center[0], ctx.center[1]);
  const wards: CityWardPolygon[] = [];
  const wardRingsById = new Map<string, Pt[]>();
  const groundAreas: CityGroundArea[] = [];
  const groundId = { now: 2 };
 // Reserve id 1 for the realized urban-pad prepended after buildings are placed

  for (let i = 0; i < sourceWards.length; i++) {
    const w = sourceWards[i]!;
    const seedA = seeds[i]!;
    let poly: Pt[] = basePoly.map((p) => [p[0], p[1]]);
    for (let j = 0; j < sourceWards.length; j++) {
      if (i === j) continue;
      poly = clipPolygonByBisector(poly, seedA, seeds[j]!);
      if (poly.length < 3) break;
    }

    let valid = ensureClosedUniqueRing(poly, 40);
    if (!valid) {
      valid = regularPoly(8, Math.max(24, baseRadiusM * 0.22), i * 0.4, seedA[0], seedA[1]);
    }
    const centroid = polygonCentroid(valid);
    const wardStyle = ctx.palimpsest.wardStyle(w, i);
    const wardStyleIdx = ctx.palimpsest.wardStyleIndex(w, i);
    wards.push({
      wardId: w.id,
      name: w.name,
      landUse: w.landUse,
      wealth: w.wealth,
      density: w.density,
      enclosureRank: w.enclosureRank,
      ring: encodeMeterRing(valid),
      centroid,
      styleIndex: wardStyleIdx,
    });
    wardRingsById.set(w.id, valid);

    // Organic, parcel-scaled ground features (never opaque geometric Voronoi pie slices)
    if (wardStyle === 'sylvan-canopy' || wardStyle === 'living-flora') {
      const baseCrowns = ctx.scaleBand === 'village' ? 5 : ctx.scaleBand === 'town' ? 8 : 12;
      const crownCount = baseCrowns + (w.landUse === 'parkland' ? 3 : 0);
      const clusterMaxR = Math.min(baseRadiusM * 0.82, 1100);
      for (let c = 0; c < crownCount; c++) {
        const ang = (c / crownCount) * Math.PI * 2 + i * 0.7;
        const dist = (0.12 + rng.next() * 0.80) * clusterMaxR;
        const anchor = c % 2 === 0 ? centroid : ctx.center;
        const radiusScale = c % 2 === 0 ? 0.45 : 1.0;
        const cx = anchor[0] + Math.cos(ang) * dist * radiusScale;
        const cy = anchor[1] + Math.sin(ang) * dist * radiusScale;
        if (pointInPoly(cx, cy, valid) && ctx.isDry(cx, cy)) {
          const crownR = rng.range(30, 82);
          groundAreas.push({
            id: groundId.now++,
            kind: 'canopy-zone',
            wardId: w.id,
            ring: encodeMeterRing(regularPoly(12, crownR, rng.range(0, 1), cx, cy)),
            tone: 3,
            minZoom: 10,
            styleIndex: wardStyleIdx,
          });
        }
      }
    } else if (w.landUse === 'parkland' || w.landUse === 'agrarian') {
      // Organic rounded park/garden patch inside the ward (never a sharp geometric Voronoi pie slice!)
      const kind = w.landUse === 'parkland' ? 'park' : wardStyle === 'andean' ? 'terrace' : 'field';
      let minEdgeD = Infinity;
      for (let ei = 0, en = valid.length, ej = en - 1; ei < en; ej = ei++) {
        const ea = valid[ej]!;
        const eb = valid[ei]!;
        const edx = eb[0] - ea[0];
        const edy = eb[1] - ea[1];
        const el2 = edx * edx + edy * edy;
        const u = el2 > 1e-6 ? Math.max(0, Math.min(1, ((centroid[0] - ea[0]) * edx + (centroid[1] - ea[1]) * edy) / el2)) : 0;
        const d = Math.hypot(centroid[0] - (ea[0] + u * edx), centroid[1] - (ea[1] + u * edy));
        if (d < minEdgeD) minEdgeD = d;
      }
      const rx = Math.max(24, Math.min(baseRadiusM * 0.20, minEdgeD * 0.72));
      const ry = Math.max(20, rx * rng.range(0.68, 0.92));
      const pAng = ctx.primaryAxisRad + i * 0.65;
      const organicPts: Pt[] = [];
      const nVerts = 12;
      for (let vi = 0; vi < nVerts; vi++) {
        const a = (vi / nVerts) * Math.PI * 2;
        const jitter = 0.86 + rng.next() * 0.24;
        const lx = Math.cos(a) * rx * jitter;
        const ly = Math.sin(a) * ry * jitter;
        const cosA = Math.cos(pAng);
        const sinA = Math.sin(pAng);
        organicPts.push([centroid[0] + lx * cosA - ly * sinA, centroid[1] + lx * sinA + ly * cosA]);
      }
      const inner = ensureClosedUniqueRing(organicPts, 30);
      if (inner && ctx.isDry(centroid[0], centroid[1], 12)) {
        groundAreas.push({
          id: groundId.now++,
          kind,
          wardId: w.id,
          ring: encodeMeterRing(inner),
          tone: i % 4,
          minZoom: 10,
          styleIndex: wardStyleIdx,
        });
      }
    } else if (wardStyle === 'andean' || wardStyle === 'puebloan') {
      const inner = ensureClosedUniqueRing(insetPoly(valid, 0.68, centroid), 30);
      if (inner && ctx.isDry(centroid[0], centroid[1], 8)) {
        groundAreas.push({
          id: groundId.now++,
          kind: 'terrace',
          wardId: w.id,
          ring: encodeMeterRing(inner),
          tone: (i + 1) % 4,
          minZoom: 10,
          styleIndex: wardStyleIdx,
        });
      }
    }
  }
  const plaza = buildPlazaRing(ctx, ctx.palimpsest.streetProfile(), ctx.center);
  groundAreas.push({
    id: groundId.now++,
    kind: 'plaza',
    wardId: sourceWards[0]?.id ?? 'ward-0',
    ring: encodeMeterRing(plaza.ring),
    tone: 0,
    minZoom: 10,
    styleIndex: ctx.palimpsest.streetStyleIndex(),
  });
  return { basePoly, groundAreas, groundId, plaza, sourceWards, wardRingsById, wards };
}

export type PartitionCityWardsSeeds = ReturnType<typeof partitionCityWardsSeeds>;
