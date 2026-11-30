import { resolveAgrarianRegime } from '../../rural-economy.js';
import type { VoronoiParcelSeed } from '../cadastral-fields.js';
import { distPointToSegmentSq } from '../geom-helpers.js';
import { onStationFootprint } from '../station-layout.js';
import type { BuildPeriUrbanBeltArgs } from './build-peri-urban-belt-args.js';
import type { PeriUrbanBeltSettlement } from './settlement.js';
import type { CorridorSeg } from './split-poly-across-segments.js';
import { dequantizeCityMeters, lonLatToLocalMeters } from '@fantasy-maps/core';

/** Part of `buildPeriUrbanBelt`: `cellId`, `tempC`, `precip`, `flux`, `elev`, `hasBluffs` and what goes with them. */
export function periUrbanBeltCollectPassingRoutes(args: BuildPeriUrbanBeltArgs, settlementPart: PeriUrbanBeltSettlement) {
  const { buildings, ctx, landmarks, rng, streets, wallsWater } = args;
  const { baseRadiusM, biome, center, scaleBand, settlement, state, style } = settlementPart;
  const cellId = settlement.cellId;
  const tempC = state.cells.tempMeanC[cellId] ?? 12;
  const precip = state.cells.precipMm[cellId] ?? 700;
  const flux = state.cells.runoffFlux[cellId] ?? 0;
  const elev = state.cells.elevationMeters[cellId] ?? 100;
  const hasBluffs = settlement.physicalForm.terrainFeatures.includes('bluffs');
  const approxSlope = hasBluffs ? 0.055 : elev > 900 ? 0.038 : 0.012;
  const regime = resolveAgrarianRegime(style, biome, precip, flux, approxSlope);
  // 1. Measure both the built-up urban perimeter AND continuous outer wall circuit across 72 angular sectors
  // (densifying every wall segment so long straight curtains never slip between sector bins!)
  const SECTORS = 72;
  const builtSectorR = new Float64Array(SECTORS);
  builtSectorR.fill(baseRadiusM * 0.52);
  const wallSectorR = new Float64Array(SECTORS);
  wallSectorR.fill(0);
  const recordRadialPoint = (x: number, y: number, target: Float64Array, maxR: number): void => {
    const dx = x - center[0];
    const dy = y - center[1];
    const r = Math.hypot(dx, dy);
    if (r >= maxR) return;
    let a = Math.atan2(dy, dx);
    if (a < 0) a += Math.PI * 2;
    const idx = Math.floor((a / (Math.PI * 2)) * SECTORS) % SECTORS;
    if (r > target[idx]!) target[idx] = r;
  };
  const scanRingInto = (buf: Int16Array, target: Float64Array, maxR: number, densify = false): void => {
    const nPts = buf.length >>> 1;
    for (let i = 0; i < nPts; i++) {
      const ax = dequantizeCityMeters(buf[i * 2]!);
      const ay = dequantizeCityMeters(buf[i * 2 + 1]!);
      recordRadialPoint(ax, ay, target, maxR);
      if (densify && i + 1 < nPts) {
        const bx = dequantizeCityMeters(buf[(i + 1) * 2]!);
        const by = dequantizeCityMeters(buf[(i + 1) * 2 + 1]!);
        const segLen = Math.hypot(bx - ax, by - ay);
        const steps = Math.max(1, Math.ceil(segLen / 10));
        for (let s = 1; s < steps; s++) {
          const t = s / steps;
          recordRadialPoint(ax + (bx - ax) * t, ay + (by - ay) * t, target, maxR);
        }
      }
    }
  };
  const maxBuiltR = baseRadiusM * 2.4;
  const maxWallR = Math.min(4800, baseRadiusM * 4.5);
  for (const b of buildings) scanRingInto(b.ring, builtSectorR, maxBuiltR, false);
  for (const lm of landmarks) {
    if (lm.kind === 'harbor' || lm.kind === 'rail-station' || lm.kind === 'skyport') continue;
    for (const p of lm.parts) scanRingInto(p.ring, builtSectorR, maxBuiltR, false);
  }
  const wallSegs: CorridorSeg[] = [];
  for (const w of wallsWater.walls) {
    scanRingInto(w.coords, wallSectorR, maxWallR, true);
    const nPts = w.coords.length >>> 1;
    const clear = Math.max(6.5, (w.thicknessMeters ?? 2.5) + 4.0);
    for (let i = 0; i < nPts - 1; i++) {
      const ax = dequantizeCityMeters(w.coords[i * 2]!);
      const ay = dequantizeCityMeters(w.coords[i * 2 + 1]!);
      const bx = dequantizeCityMeters(w.coords[(i + 1) * 2]!);
      const by = dequantizeCityMeters(w.coords[(i + 1) * 2 + 1]!);
      wallSegs.push([ax, ay, bx, by, clear]);
    }
  }
  // Fill any single-bin gate gap in wallSectorR from immediate neighbors so gates don't pull fields inward
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < SECTORS; i++) {
      const prev = wallSectorR[(i - 1 + SECTORS) % SECTORS]!;
      const next = wallSectorR[(i + 1) % SECTORS]!;
      if (prev > 0 && next > 0 && wallSectorR[i]! < Math.min(prev, next) * 0.85) {
        wallSectorR[i] = (prev + next) * 0.5;
      }
    }
  }
  const sectorR = new Float64Array(SECTORS);
  for (let i = 0; i < SECTORS; i++) {
    sectorR[i] = Math.max(baseRadiusM * 0.78, builtSectorR[i]!, wallSectorR[i]!);
  }
  // Light 1-pass circular smoothing + 14 m fringe margin
  const smoothInnerR = new Float64Array(SECTORS);
  const smoothWallR = new Float64Array(SECTORS);
  const meanUrbanR = { now: 0 };
  for (let i = 0; i < SECTORS; i++) {
    const prev = (i - 1 + SECTORS) % SECTORS;
    const next = (i + 1) % SECTORS;
    const r = Math.min(3600, Math.max(sectorR[i]!, (sectorR[prev]! + sectorR[i]! * 2 + sectorR[next]!) * 0.25) + 14);
    smoothInnerR[i] = r;
    smoothWallR[i] = wallSectorR[i]!;
    meanUrbanR.now += r;
  }
  meanUrbanR.now /= SECTORS;
  const sampleSector = (arr: Float64Array, ang: number): number => {
    let a = ang % (Math.PI * 2);
    if (a < 0) a += Math.PI * 2;
    const f = (a / (Math.PI * 2)) * SECTORS;
    const i0 = Math.floor(f) % SECTORS;
    const i1 = (i0 + 1) % SECTORS;
    const t = f - Math.floor(f);
    return arr[i0]! * (1 - t) + arr[i1]! * t;
  };
  const innerRAt = (ang: number): number => sampleSector(smoothInnerR, ang);
  const wallRAt = (ang: number): number => sampleSector(smoothWallR, ang);
  // Undulating organic outer agrarian apron depth (wider around big cities, irregular silhouette)
  const ph1 = rng.range(0, Math.PI * 2);
  const ph2 = rng.range(0, Math.PI * 2);
  const ph3 = rng.range(0, Math.PI * 2);
  const baseDepth =
    scaleBand === 'metropolis'
      ? Math.max(640, meanUrbanR.now * 0.82)
      : scaleBand === 'city'
        ? Math.max(540, meanUrbanR.now * 0.88)
        : scaleBand === 'town'
          ? Math.max(440, meanUrbanR.now * 0.96)
          : Math.max(320, meanUrbanR.now * 1.15);
  const outerRAt = (ang: number): number => {
    const mod =
      1.0 +
      0.20 * Math.sin(2 * ang + ph1) +
      0.13 * Math.cos(3 * ang + ph2) +
      0.08 * Math.sin(5 * ang + ph3);
    return Math.min(6800, innerRAt(ang) + baseDepth * mod);
  };
  // 2. Collect ALL road, rail, and river corridor segments that naturally bound fields —
  // including EVERY regional land/rail route in state.routes passing anywhere near the peri-urban apron
  // (not only routes anchored on settlement.cellId!) and all outer non-subterranean streets/bridges/spurs.
  const corridorSegs: CorridorSeg[] = [];
  const roadSegs: Array<[number, number, number, number]> = [];
  const riverSegs: Array<[number, number, number, number]> = [];
  const railLines: Array<Array<[number, number, number, number]>> = [];
  for (const road of ctx.incomingRoads) {
    const clear = Math.max(8, road.widthM * 0.9 + 4);
    for (let i = 0; i < road.pts.length - 1; i++) {
      const a = road.pts[i]!;
      const b = road.pts[i + 1]!;
      corridorSegs.push([a[0], a[1], b[0], b[1], clear]);
      roadSegs.push([a[0], a[1], b[0], b[1]]);
    }
  }
  for (const rail of ctx.deflectedRailCorridors) {
    const lineSegs: Array<[number, number, number, number]> = [];
    for (let i = 0; i < rail.length - 1; i++) {
      const a = rail[i]!;
      const b = rail[i + 1]!;
      corridorSegs.push([a[0], a[1], b[0], b[1], 16]);
      lineSegs.push([a[0], a[1], b[0], b[1]]);
    }
    if (lineSegs.length > 0) railLines.push(lineSegs);
  }
  // Project ANY regional land/rail route in state.routes passing within the peri-urban apron so passing
  // highways, neighboring-town roads, and rural-site spurs NEVER bisect an outer pasture or field!
  const apronScanR = Math.min(7600, meanUrbanR.now + baseDepth * 1.65 + 450);
  const planetR = state.meta.planetRadiusMeters;
  const seenIncomingRouteIds = new Set<number>(ctx.incomingRoads.map((r) => r.routeId));
  const radToDegLocal = 180 / Math.PI;
  const cosLatLocal = Math.max(0.05, Math.cos((settlement.lat * Math.PI) / 180));
  const scanPadLat = (apronScanR / planetR) * radToDegLocal;
  const scanPadLon = (apronScanR / (planetR * cosLatLocal)) * radToDegLocal;
  const minScanLon = settlement.lon - scanPadLon;
  const maxScanLon = settlement.lon + scanPadLon;
  const minScanLat = settlement.lat - scanPadLat;
  const maxScanLat = settlement.lat + scanPadLat;
  // Kept in its own function so this hot loop is compiled on its own, not together with the whole belt builder.
  const collectPassingRoutes = (): void => {
    for (let ri = 0; ri < state.routes.length; ri++) {
      const rt = state.routes[ri]!;
      if (rt.medium !== 'land' && rt.medium !== 'rail') continue;
      // Skip routes already represented cleanly by deflectedRailCorridors when anchored on this city
      if (rt.medium === 'rail' && (rt.fromSettlementId === settlement.id || rt.toSettlementId === settlement.id)) {
        continue;
      }
      const coords = rt.coordinates;
      if (coords.length < 4) continue;
      const isLand = rt.medium === 'land';
      const clear = isLand
        ? rt.surface === 'paved-road'
          ? 15
          : rt.surface === 'unpaved-road'
            ? 11
            : 8.5
        : 16;
      const extraRailSegs: Array<[number, number, number, number]> = [];
      for (let k = 0; k + 3 < coords.length; k += 2) {
        const lon0 = coords[k]!;
        const lat0 = coords[k + 1]!;
        const lon1 = coords[k + 2]!;
        const lat1 = coords[k + 3]!;
        if (
          (lon0 < minScanLon && lon1 < minScanLon) ||
          (lon0 > maxScanLon && lon1 > maxScanLon) ||
          (lat0 < minScanLat && lat1 < minScanLat) ||
          (lat0 > maxScanLat && lat1 > maxScanLat)
        ) {
          continue;
        }
        const p0 = lonLatToLocalMeters(settlement.lon, settlement.lat, lon0, lat0, planetR);
        const p1 = lonLatToLocalMeters(settlement.lon, settlement.lat, lon1, lat1, planetR);
        // Avoid duplicating inner incomingRoad segments that already sit inside clipBoundM
        if (
          isLand &&
          seenIncomingRouteIds.has(rt.id) &&
          Math.max(Math.abs(p0[0]), Math.abs(p0[1]), Math.abs(p1[0]), Math.abs(p1[1])) < meanUrbanR.now + 120
        ) {
          continue;
        }
        corridorSegs.push([p0[0], p0[1], p1[0], p1[1], clear]);
        if (isLand) {
          roadSegs.push([p0[0], p0[1], p1[0], p1[1]]);
        } else {
          extraRailSegs.push([p0[0], p0[1], p1[0], p1[1]]);
        }
      }
      if (extraRailSegs.length > 0) railLines.push(extraRailSegs);
    }
  };
  collectPassingRoutes();
  for (const river of ctx.localRiverRuns) {
    const clear = Math.max(13, river.halfWidthM + 8);
    for (let i = 0; i < river.pts.length - 1; i++) {
      const a = river.pts[i]!;
      const b = river.pts[i + 1]!;
      corridorSegs.push([a[0], a[1], b[0], b[1], clear]);
      riverSegs.push([a[0], a[1], b[0], b[1]]);
    }
  }
  // Keep outer urban arterials, secondary bypasses, bridges, and rail spurs clear too
  for (const st of streets.rawLines) {
    if (st.tier !== 'arterial' && st.tier !== 'secondary' && st.tier !== 'bridge' && st.tier !== 'rail-spur') {
      continue;
    }
    const clear = st.tier === 'rail-spur' ? 12 : Math.max(7.5, st.widthM * 0.8 + 3.5);
    const spurSegs: Array<[number, number, number, number]> = [];
    for (let i = 0; i < st.pts.length - 1; i++) {
      const a = st.pts[i]!;
      const b = st.pts[i + 1]!;
      // Only push outer-edge secondary/bridge/rail-spur segments into exterior corridors so inner streets don't bloat work
      if (st.tier === 'secondary') {
        const ra = Math.hypot(a[0] - center[0], a[1] - center[1]);
        const rb = Math.hypot(b[0] - center[0], b[1] - center[1]);
        if (Math.max(ra, rb) < meanUrbanR.now * 0.85) continue;
      }
      corridorSegs.push([a[0], a[1], b[0], b[1], clear]);
      if (st.tier === 'rail-spur') spurSegs.push([a[0], a[1], b[0], b[1]]);
      else roadSegs.push([a[0], a[1], b[0], b[1]]);
    }
    if (spurSegs.length > 0) railLines.push(spurSegs);
  }
  const minDistToSegs = (x: number, y: number, segs: ReadonlyArray<[number, number, number, number]>): number => {
    let bestSq = Infinity;
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i]!;
      const d2 = distPointToSegmentSq(x, y, s[0], s[1], s[2], s[3]);
      if (d2 < bestSq) bestSq = d2;
    }
    return bestSq < Infinity ? Math.sqrt(bestSq) : Infinity;
  };
  const isPointCorridorBlocked = (x: number, y: number, extraR: number): boolean => {
    if (onStationFootprint(ctx.station, x, y, extraR + 14)) return true;
    for (let i = 0; i < corridorSegs.length; i++) {
      const s = corridorSegs[i]!;
      const r = s[4] + extraR;
      if (distPointToSegmentSq(x, y, s[0], s[1], s[2], s[3]) < r * r) return true;
    }
    return false;
  };
  // 3. Generate concentric jittered Voronoi seeds filling the entire organic apron
  const cellSpacing = Math.max(105, Math.min(230, baseDepth / 3.15));
  const ringCount = Math.max(2, Math.min(4, Math.round(baseDepth / cellSpacing)));
  const seeds: VoronoiParcelSeed[] = [];
  // Inner guard ring (inside the urban core) so inner field cells meet the town organically
  const innerGuardCount = Math.max(16, Math.min(40, Math.round((2 * Math.PI * meanUrbanR.now) / (cellSpacing * 0.85))));
  return {
    baseDepth, cellId, cellSpacing, corridorSegs, elev, flux, hasBluffs, innerGuardCount, innerRAt, isPointCorridorBlocked, meanUrbanR,
    minDistToSegs, outerRAt, precip, railLines, regime, ringCount, riverSegs, roadSegs, seeds, tempC, wallRAt, wallSegs,
  };
}

export type PeriUrbanBeltCollectPassingRoutes = ReturnType<typeof periUrbanBeltCollectPassingRoutes>;
