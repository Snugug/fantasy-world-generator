import {
  ARCHITECTURAL_STYLES,
  dequantizeCityMeters,
  encodeMeterRing,
  type CityBuildingFootprint,
  type CityGroundArea,
  type CityLandmarkFeature,
  type CityWardPolygon,
  type Ward,
} from '@fantasy-maps/core';
import type { Prng } from '@fantasy-maps/core';
import type { WardPlacementRule } from '../architectural-styles.js';
import {
  ellipsePoly,
  ensureClosedUniqueRing,
  insetPoly,
  pointInPoly,
  polygonCentroid,
  rectPoly,
  regularPoly,
  trapezoidPoly,
  type Pt,
} from './geom-helpers.js';
import type { CitySiteContext } from './site-context.js';
import { onStationFootprint } from './station-layout.js';
import type { CityStyleProfile } from './style-profiles.js';
import type { StreetNetworkResult } from './street-networks.js';
import type { WallsAndWaterResult } from './walls-and-water.js';

export interface WardPartitionResult {
  wards: CityWardPolygon[];
  wardRingsById: Map<string, Pt[]>;
  groundAreas: CityGroundArea[];
  plazaCenter: Pt;
  plazaRadiusM: number;
  plazaRing: Pt[];
}

/** Clips convex/star polygon `poly` against half-plane (p - mid) . n <= 0 (keeps closer to `seedA` than `seedB`). */
function clipPolygonByBisector(poly: ReadonlyArray<Pt>, seedA: Pt, seedB: Pt): Pt[] {
  const mx = (seedA[0] + seedB[0]) * 0.5;
  const my = (seedA[1] + seedB[1]) * 0.5;
  const nx = seedB[0] - seedA[0];
  const ny = seedB[1] - seedA[1];
  if (Math.hypot(nx, ny) < 1e-4) return poly.map((p) => [p[0], p[1]]);

  const isInside = (p: Pt): boolean => (p[0] - mx) * nx + (p[1] - my) * ny <= 0;
  const out: Pt[] = [];
  const count = poly.length;
  for (let i = 0; i < count; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % count]!;
    const aIn = isInside(a);
    const bIn = isInside(b);
    if (aIn && bIn) {
      out.push([b[0], b[1]]);
    } else if (aIn && !bIn) {
      const da = (a[0] - mx) * nx + (a[1] - my) * ny;
      const db = (b[0] - mx) * nx + (b[1] - my) * ny;
      const t = Math.abs(da - db) > 1e-9 ? da / (da - db) : 0.5;
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    } else if (!aIn && bIn) {
      const da = (a[0] - mx) * nx + (a[1] - my) * ny;
      const db = (b[0] - mx) * nx + (b[1] - my) * ny;
      const t = Math.abs(da - db) > 1e-9 ? da / (da - db) : 0.5;
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      out.push([b[0], b[1]]);
    }
  }
  return out;
}

function findMatchingWardRule(
  ward: Ward,
  rules: readonly WardPlacementRule[],
): WardPlacementRule | undefined {
  return rules.find((r) => r.landUse === ward.landUse);
}

function chooseWardSeed(
  ward: Ward,
  idx: number,
  total: number,
  ctx: CitySiteContext,
  rule: WardPlacementRule | undefined,
  rng: Prng,
): Pt {
  if (total === 1) return [ctx.center[0], ctx.center[1]];

  const centerBias = rule?.centerBias ?? (ward.enclosureRank >= 2 ? 0.6 : ward.enclosureRank === 0 ? -0.4 : 0.1);
  const rNorm = Math.max(0.12, Math.min(0.78, 0.45 - centerBias * 0.3));
  const r = ctx.baseRadiusM * rNorm;

  let angle = ctx.primaryAxisRad + (idx / total) * Math.PI * 2 + rng.range(-0.22, 0.22);
  if ((rule?.waterBias ?? 0) > 0.35 && ctx.waterBearingRad !== null) {
    angle = ctx.waterBearingRad + rng.range(-0.35, 0.35);
  } else if ((rule?.elevationBias ?? 0) > 0.35) {
    angle = ctx.uphillAngleRad + rng.range(-0.35, 0.35);
  } else if ((rule?.elevationBias ?? 0) < -0.35) {
    angle = ctx.uphillAngleRad + Math.PI + rng.range(-0.35, 0.35);
  } else if ((rule?.routeApproachBias ?? 0) > 0.35 && ctx.landBearings.length > 0) {
    angle = ctx.landBearings[idx % ctx.landBearings.length]! + rng.range(-0.25, 0.25);
  }

  let sx = ctx.center[0] + Math.cos(angle) * r;
  let sy = ctx.center[1] + Math.sin(angle) * r;
  if (ctx.isInWater(sx, sy)) {
    for (const frac of [0.55, 0.3, 0.1]) {
      const tx = ctx.center[0] + (sx - ctx.center[0]) * frac;
      const ty = ctx.center[1] + (sy - ctx.center[1]) * frac;
      if (!ctx.isInWater(tx, ty)) {
        sx = tx;
        sy = ty;
        break;
      }
    }
  }
  return [sx, sy];
}

function buildPlazaRing(
  ctx: CitySiteContext,
  profile: CityStyleProfile,
  center: Pt,
): { ring: Pt[]; radiusM: number } {
  const scaleFactor =
    ctx.scaleBand === 'metropolis'
      ? 0.09
      : ctx.scaleBand === 'city'
        ? 0.11
        : ctx.scaleBand === 'town'
          ? 0.13
          : 0.16;
  const r = Math.max(16, Math.min(84, ctx.baseRadiusM * scaleFactor));
  const ang = ctx.primaryAxisRad;
  let raw: Pt[];
  switch (profile.plazaShape) {
    case 'square':
      raw = rectPoly(r * 1.85, r * 1.85, ang, center[0], center[1]);
      break;
    case 'rect':
      raw = rectPoly(r * 2.1, r * 1.45, ang, center[0], center[1]);
      break;
    case 'trapezoid':
      raw = trapezoidPoly(r * 2.1, r * 1.35, r * 1.65, ang, center[0], center[1]);
      break;
    case 'octagon':
      raw = regularPoly(8, r * 1.05, ang + Math.PI / 8, center[0], center[1]);
      break;
    case 'oval':
      raw = ellipsePoly(r * 1.25, r * 0.88, 16, ang, center[0], center[1]);
      break;
    case 'circle':
    default:
      raw = regularPoly(16, r, ang, center[0], center[1]);
      break;
  }
  return { ring: ensureClosedUniqueRing(raw, 20) ?? regularPoly(8, r, ang, center[0], center[1]), radiusM: r };
}

export function partitionCityWards(
  ctx: CitySiteContext,
  profile: CityStyleProfile,
  rng: Prng,
): WardPartitionResult {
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
  let groundId = 2; // Reserve id 1 for the realized urban-pad prepended after buildings are placed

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
            id: groundId++,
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
          id: groundId++,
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
          id: groundId++,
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
    id: groundId++,
    kind: 'plaza',
    wardId: sourceWards[0]?.id ?? 'ward-0',
    ring: encodeMeterRing(plaza.ring),
    tone: 0,
    minZoom: 10,
    styleIndex: ctx.palimpsest.streetStyleIndex(),
  });

  // Eminent-domain railway right-of-way greenway & trackside vegetation along deflected rail corridors
  if (ctx.deflectedRailCorridors.length > 0 && ctx.style !== 'subterranean-hold') {
    const primaryWardId = sourceWards[0]?.id ?? 'ward-0';
    const halfW = 21;
    const biomeStr = String(ctx.biome);
    const lushVegetation =
      !biomeStr.includes('desert') &&
      !biomeStr.includes('tundra') &&
      !biomeStr.includes('ice') &&
      !biomeStr.includes('glacier') &&
      !biomeStr.includes('barren') &&
      !biomeStr.includes('snow');
    let railTreeCount = 0;
    const maxRailTrees = 40;

    const pushRibbon = (run: Pt[]): void => {
      if (run.length < 2) return;
      const leftPts: Pt[] = [];
      const rightPts: Pt[] = [];
      for (let i = 0; i < run.length; i++) {
        const prev = run[Math.max(0, i - 1)]!;
        const curr = run[i]!;
        const next = run[Math.min(run.length - 1, i + 1)]!;
        let tx = next[0] - prev[0];
        let ty = next[1] - prev[1];
        const tLen = Math.hypot(tx, ty);
        if (tLen < 1e-4) continue;
        tx /= tLen;
        ty /= tLen;
        const nx = -ty;
        const ny = tx;

        // Pull embankment edge back slightly if it would touch water
        let lW = halfW;
        let rW = halfW;
        if (ctx.isInWater(curr[0] + nx * lW, curr[1] + ny * lW, 2)) {
          lW = ctx.isInWater(curr[0] + nx * (halfW * 0.5), curr[1] + ny * (halfW * 0.5), 2)
            ? 4
            : halfW * 0.5;
        }
        if (ctx.isInWater(curr[0] - nx * rW, curr[1] - ny * rW, 2)) {
          rW = ctx.isInWater(curr[0] - nx * (halfW * 0.5), curr[1] - ny * (halfW * 0.5), 2)
            ? 4
            : halfW * 0.5;
        }
        leftPts.push([curr[0] + nx * lW, curr[1] + ny * lW]);
        rightPts.push([curr[0] - nx * rW, curr[1] - ny * rW]);
      }
      if (leftPts.length < 2) return;
      const ribbon: Pt[] = [...leftPts, ...rightPts.reverse()];
      const validRibbon = ensureClosedUniqueRing(ribbon, 30);
      if (validRibbon) {
        groundAreas.push({
          id: groundId++,
          kind: 'park',
          wardId: primaryWardId,
          ring: encodeMeterRing(validRibbon),
          tone: 2,
          minZoom: 9,
          styleIndex: ctx.styleIndex,
        });
      }

      // Organic trackside hedgerow/tree clusters along the cleared embankment edges (capped for fast tile earcut)
      if (lushVegetation && railTreeCount < maxRailTrees) {
        let accum = 24;
        let sideStep = 0;
        for (let i = 0; i < run.length - 1 && railTreeCount < maxRailTrees; i++) {
          const a = run[i]!;
          const b = run[i + 1]!;
          const dx = b[0] - a[0];
          const dy = b[1] - a[1];
          const segLen = Math.hypot(dx, dy);
          if (segLen < 1e-3) continue;
          const ux = dx / segLen;
          const uy = dy / segLen;
          const nx = -uy;
          const ny = ux;
          let posAlong = accum;
          while (posAlong <= segLen && railTreeCount < maxRailTrees) {
            const mx = a[0] + ux * posAlong;
            const my = a[1] + uy * posAlong;
            const nearStation = onStationFootprint(ctx.station, mx, my, halfW + 16);
            if (!nearStation) {
              const side = sideStep++ % 2 === 0 ? 1 : -1;
              const edgeOff = halfW - 6.5 + rng.range(-2.5, 2.5);
              const tx = mx + nx * edgeOff * side;
              const ty = my + ny * edgeOff * side;
              if (pointInPoly(tx, ty, basePoly) && ctx.isDry(tx, ty, 7)) {
                const crownR = rng.range(9.5, 14.5);
                groundAreas.push({
                  id: groundId++,
                  kind: 'canopy-zone',
                  wardId: primaryWardId,
                  ring: encodeMeterRing(regularPoly(6, crownR, rng.range(0, 1.5), tx, ty)),
                  tone: 3,
                  minZoom: 10,
                });
                railTreeCount++;
              }
            }
            posAlong += 68;
          }
          accum = posAlong - segLen;
        }
      }
    };

    for (const corrPts of ctx.deflectedRailCorridors) {
      let currentRun: Pt[] = [];
      for (let i = 0; i < corrPts.length; i++) {
        const p = corrPts[i]!;
        // The embankment greenway stops where the station (platforms, throats, yard) begins.
        const insideDry =
          pointInPoly(p[0], p[1], basePoly) &&
          ctx.isDry(p[0], p[1], 6) &&
          !onStationFootprint(ctx.station, p[0], p[1], halfW + 6);
        if (insideDry) {
          if (currentRun.length > 0) {
            const prev = currentRun[currentRun.length - 1]!;
            const midX = (prev[0] + p[0]) * 0.5;
            const midY = (prev[1] + p[1]) * 0.5;
            if (!ctx.isDry(midX, midY, 5)) {
              pushRibbon(currentRun);
              currentRun = [];
            }
          }
          currentRun.push(p);
        } else if (currentRun.length > 0) {
          pushRibbon(currentRun);
          currentRun = [];
        }
      }
      if (currentRun.length > 0) pushRibbon(currentRun);
    }
  }

  // Station platforms, the terminus concourse, loading banks and cattle docks, and the engine
  // turntable's pit (tone 3) (station-layout.ts).
  if (ctx.station) {
    const wardId = sourceWards[0]?.id ?? 'ward-0';
    for (const p of ctx.station.platforms) {
      const ring = ensureClosedUniqueRing(p.ring, 2);
      if (!ring) continue;
      groundAreas.push({
        id: groundId++,
        kind: 'platform',
        wardId,
        ring: encodeMeterRing(ring),
        tone: p.kind === 'side' || p.kind === 'island' ? 0 : p.kind === 'concourse' ? 1 : p.kind === 'turntable-pit' ? 3 : 2,
        minZoom: 7,
        styleIndex: ctx.styleIndex,
      });
    }
  }

  return {
    wards,
    wardRingsById,
    groundAreas,
    plazaCenter: ctx.center,
    plazaRadiusM: plaza.radiusM,
    plazaRing: plaza.ring,
  };
}

/**
 * Builds a smooth, dry-land-clamped `urban-pad` polygon tightly wrapping the city's actual
 * realized built-up footprint (placed buildings — including outer-ring cottages — plus core
 * streets, walls, and in-town landmarks). Avoids both concave harbor-lobe "belt pinches" inside
 * the outer ring and giant empty countryside blobs along distant harbor or highway approaches.
 */
export function buildRealizedUrbanPad(
  ctx: CitySiteContext,
  streets: StreetNetworkResult,
  wallsWater: WallsAndWaterResult,
  landmarks: ReadonlyArray<CityLandmarkFeature>,
  buildings: ReadonlyArray<CityBuildingFootprint>,
): Pt[] | null {
  const [cx, cy] = ctx.center;
  const N = 48;
  const twoPi = Math.PI * 2;
  const rawR = new Float64Array(N);
  const bldgFloorR = new Float64Array(N);

  const recordSample = (x: number, y: number, padM: number, spreadNeighbors: boolean, isFloor: boolean): void => {
    const dx = x - cx;
    const dy = y - cy;
    const r = Math.hypot(dx, dy);
    if (r < 1) return;
    let a = Math.atan2(dy, dx);
    if (a < 0) a += twoPi;
    const f = (a / twoPi) * N;
    const k = Math.floor(f) % N;
    const target = r + padM;
    if (target > rawR[k]!) rawR[k] = target;
    if (isFloor) {
      const fl = r + 14;
      if (fl > bldgFloorR[k]!) bldgFloorR[k] = fl;
      // Also guard the nearest neighboring sector center so chord interpolation never clips a building
      const frac = f - Math.floor(f);
      const adj = frac < 0.5 ? (k + N - 1) % N : (k + 1) % N;
      if (fl > bldgFloorR[adj]!) bldgFloorR[adj] = fl;
    }
    if (spreadNeighbors) {
      const sideTarget = r + padM * 0.72;
      const prev = (k + N - 1) % N;
      const next = (k + 1) % N;
      if (sideTarget > rawR[prev]!) rawR[prev] = sideTarget;
      if (sideTarget > rawR[next]!) rawR[next] = sideTarget;
    }
  };

  // 1. All placed buildings (covers interior blocks AND buildings just outside the outer ring)
  const bldgRadii: number[] = [];
  for (let i = 0; i < buildings.length; i++) {
    const ring = buildings[i]!.ring;
    const vc = ring.length >>> 1;
    if (vc === 0) continue;
    let sx = 0;
    let sy = 0;
    for (let j = 0; j < ring.length; j += 2) {
      const vx = dequantizeCityMeters(ring[j]!);
      const vy = dequantizeCityMeters(ring[j + 1]!);
      sx += vx;
      sy += vy;
      recordSample(vx, vy, 26, true, true);
    }
    bldgRadii.push(Math.hypot(sx / vc - cx, sy / vc - cy));
  }

  bldgRadii.sort((a, b) => a - b);
  const p90BldgR =
    bldgRadii.length > 0 ? bldgRadii[Math.min(bldgRadii.length - 1, Math.floor(bldgRadii.length * 0.9))]! : 0;
  const maxBldgR = bldgRadii.length > 0 ? bldgRadii[bldgRadii.length - 1]! : 0;
  const coreArterialCap = Math.max(p90BldgR + 28, Math.min(ctx.baseRadiusM * 0.72, maxBldgR + 12));

  // 2. City walls (always part of the core urban perimeter)
  for (let i = 0; i < wallsWater.walls.length; i++) {
    const coords = wallsWater.walls[i]!.coords;
    for (let j = 0; j + 1 < coords.length; j += 2) {
      recordSample(dequantizeCityMeters(coords[j]!), dequantizeCityMeters(coords[j + 1]!), 20, true, true);
    }
  }

  // 3. Urban core streets (secondary, alley, canopy-walk, plus arterial/causeway strictly inside the
  //    urban core — excluding long external regional gate highways & distant harbor approach roads!)
  for (let i = 0; i < streets.rawLines.length; i++) {
    const line = streets.rawLines[i]!;
    if (line.tier === 'subterranean' || line.tier === 'rail-spur' || line.tier === 'bridge') continue;
    const isInteriorGrid =
      line.tier === 'secondary' || line.tier === 'alley' || line.tier === 'canopy-walk';
    for (let j = 0; j < line.pts.length; j++) {
      const pt = line.pts[j]!;
      const r = Math.hypot(pt[0] - cx, pt[1] - cy);
      if (isInteriorGrid || r <= coreArterialCap) {
        recordSample(pt[0], pt[1], 18, false, true);
      }
    }
  }

  // 4. In-town landmarks (skip distant isolated waterfront harbors far out in empty countryside)
  const landmarkCap = Math.max(maxBldgR + 36, coreArterialCap + 30);
  for (let i = 0; i < landmarks.length; i++) {
    const lm = landmarks[i]!;
    const dist = Math.hypot(lm.centroid[0] - cx, lm.centroid[1] - cy);
    if (dist > landmarkCap) continue;
    const [minX, minY, maxX, maxY] = lm.boundsMeters;
    recordSample(minX, minY, 22, true, true);
    recordSample(maxX, minY, 22, true, true);
    recordSample(maxX, maxY, 22, true, true);
    recordSample(minX, maxY, 22, true, true);
  }

  // Fill any empty angular sector by interpolating across neighboring populated sectors
  let populatedCount = 0;
  for (let k = 0; k < N; k++) {
    if (rawR[k]! > 0) populatedCount++;
  }
  if (populatedCount < 4) {
    return ensureClosedUniqueRing(insetPoly(ctx.dryEnvelope, 0.84, ctx.center), 40);
  }
  if (populatedCount < N) {
    const filled = new Float64Array(rawR);
    for (let k = 0; k < N; k++) {
      if (filled[k]! > 0) continue;
      let prevStep = 1;
      while (prevStep < N && rawR[(k - prevStep + N) % N]! <= 0) prevStep++;
      let nextStep = 1;
      while (nextStep < N && rawR[(k + nextStep) % N]! <= 0) nextStep++;
      const rPrev = rawR[(k - prevStep + N) % N]!;
      const rNext = rawR[(k + nextStep) % N]!;
      const t = prevStep / (prevStep + nextStep);
      filled[k] = rPrev * (1 - t) + rNext * t;
    }
    rawR.set(filled);
  }

  // 3 circular Gaussian smoothing passes while preserving the outward building/street floor
  let cur = new Float64Array(rawR);
  let nextArr = new Float64Array(N);
  for (let pass = 0; pass < 3; pass++) {
    for (let k = 0; k < N; k++) {
      const sm = cur[(k + N - 1) % N]! * 0.25 + cur[k]! * 0.5 + cur[(k + 1) % N]! * 0.25;
      nextArr[k] = Math.max(sm, bldgFloorR[k]!);
    }
    const tmp = cur;
    cur = nextArr;
    nextArr = tmp;
  }

  // Build final polygon vertices and clamp strictly onto dry land (never bleeding into ocean/lakes)
  const poly: Pt[] = new Array(N);
  for (let k = 0; k < N; k++) {
    const a = ((k + 0.5) / N) * twoPi;
    const ux = Math.cos(a);
    const uy = Math.sin(a);
    let r = cur[k]!;
    if (ctx.hasOceanOrLakeWater && ctx.isInOceanOrLake(cx + ux * r, cy + uy * r)) {
      let lo = 0;
      let hi = r;
      for (let step = 0; step < 10; step++) {
        const mid = (lo + hi) * 0.5;
        if (ctx.isInOceanOrLake(cx + ux * mid, cy + uy * mid)) hi = mid;
        else lo = mid;
      }
      r = Math.max(12, lo - 4);
    }
    poly[k] = [cx + ux * r, cy + uy * r];
  }

  return ensureClosedUniqueRing(poly, 40);
}

const SYLVAN_CANOPY_STYLE_INDEX = ARCHITECTURAL_STYLES.indexOf('sylvan-canopy');
const LIVING_FLORA_STYLE_INDEX = ARCHITECTURAL_STYLES.indexOf('living-flora');

/**
 * Anchors organic `canopy-zone` tree crowns directly underneath placed `canopy-deck` / `flora-pod`
 * buildings and sylvan/flora landmarks when no canopy crown already covers that cluster.
 * Ensures syncretic, foreign-quarter, and outer-ward arboreal architecture visibly sits within
 * lush canopy crowns instead of floating bare on a rectilinear street grid.
 */
export function appendArborealCanopyCrowns(
  ctx: CitySiteContext,
  groundAreas: CityGroundArea[],
  buildings: ReadonlyArray<CityBuildingFootprint>,
  landmarks: ReadonlyArray<CityLandmarkFeature>,
  rng: Prng,
): void {
  const existingCenters: Array<[number, number, number]> = [];
  let maxId = 1;
  for (let i = 0; i < groundAreas.length; i++) {
    const g = groundAreas[i]!;
    if (g.id > maxId) maxId = g.id;
    if (g.kind !== 'canopy-zone') continue;
    const ring = g.ring;
    const vc = ring.length >>> 1;
    if (vc < 3) continue;
    let sx = 0;
    let sy = 0;
    let maxR2 = 0;
    for (let j = 0; j < ring.length; j += 2) {
      sx += dequantizeCityMeters(ring[j]!);
      sy += dequantizeCityMeters(ring[j + 1]!);
    }
    const cx = sx / vc;
    const cy = sy / vc;
    for (let j = 0; j < ring.length; j += 2) {
      const dx = dequantizeCityMeters(ring[j]!) - cx;
      const dy = dequantizeCityMeters(ring[j + 1]!) - cy;
      if (dx * dx + dy * dy > maxR2) maxR2 = dx * dx + dy * dy;
    }
    existingCenters.push([cx, cy, Math.sqrt(maxR2)]);
  }

  const isCovered = (x: number, y: number, minGapM: number): boolean => {
    for (let i = 0; i < existingCenters.length; i++) {
      const e = existingCenters[i]!;
      const dx = x - e[0];
      const dy = y - e[1];
      const thresh = Math.max(minGapM, e[2] * 0.72);
      if (dx * dx + dy * dy <= thresh * thresh) return true;
    }
    return false;
  };

  let nextId = maxId + 1;

  for (let i = 0; i < landmarks.length; i++) {
    const lm = landmarks[i]!;
    const sIdx = lm.styleIndex ?? ctx.styleIndex;
    if (sIdx !== SYLVAN_CANOPY_STYLE_INDEX && sIdx !== LIVING_FLORA_STYLE_INDEX) continue;
    const [cx, cy] = lm.centroid;
    if (!ctx.isDry(cx, cy) || isCovered(cx, cy, 24)) continue;
    const [x0, y0, x1, y1] = lm.boundsMeters;
    const crownR = Math.max(24, Math.min(48, Math.hypot(x1 - x0, y1 - y0) * 0.58 + rng.range(4, 10)));
    groundAreas.push({
      id: nextId++,
      kind: 'canopy-zone',
      wardId: lm.wardId,
      ring: encodeMeterRing(regularPoly(12, crownR, rng.range(0, 1), cx, cy)),
      tone: 3,
      minZoom: 10,
      styleIndex: sIdx,
    });
    existingCenters.push([cx, cy, crownR]);
  }

  for (let i = 0; i < buildings.length; i++) {
    const b = buildings[i]!;
    if (b.kind !== 'canopy-deck' && b.kind !== 'flora-pod') continue;
    const vc = b.ring.length >>> 1;
    if (vc < 3) continue;
    let sx = 0;
    let sy = 0;
    for (let j = 0; j < b.ring.length; j += 2) {
      sx += dequantizeCityMeters(b.ring[j]!);
      sy += dequantizeCityMeters(b.ring[j + 1]!);
    }
    const cx = sx / vc;
    const cy = sy / vc;
    if (!ctx.isDry(cx, cy) || isCovered(cx, cy, 26)) continue;
    const crownR = rng.range(22, 36);
    const sIdx = b.styleIndex ?? (b.kind === 'flora-pod' ? LIVING_FLORA_STYLE_INDEX : SYLVAN_CANOPY_STYLE_INDEX);
    groundAreas.push({
      id: nextId++,
      kind: 'canopy-zone',
      wardId: b.wardId,
      ring: encodeMeterRing(regularPoly(12, crownR, rng.range(0, 1), cx, cy)),
      tone: 3,
      minZoom: 10,
      styleIndex: sIdx,
    });
    existingCenters.push([cx, cy, crownR]);
  }
}
