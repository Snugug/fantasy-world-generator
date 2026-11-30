import { type ArchitecturalStyleSpec, selectStyleSignatureInstitutions } from '../../architectural-styles.js';
import { distPointToSegmentSq, pointInPoly, type Pt, ringBbox } from '../geom-helpers.js';
import { onStationFootprint } from '../station-layout.js';
import { buildLandmarkParts } from './build-landmark-parts.js';
import type { PlaceCityLandmarksArgs } from './place-city-landmarks-args.js';
import { LANDMARK_STREET_MARGIN_M, landmarkPartRing, type PendingInstitution, StreetSegmentIndex } from './street-segment-index.js';
import {
  type ArchitecturalStyle,
  type CityLandmarkFeature,
  dequantizeCityMeters,
  type InstitutionKind,
  type InstitutionScale,
} from '@fantasy-maps/core';

/** Part of `placeCityLandmarks`: `settlement`, `style`, `styleSpec`, `scaleBand`, `biome`, `center` and what goes with them. */
export function placeCityLandmarksIsBlockedSpot(args: PlaceCityLandmarksArgs) {
  const { ctx, occupancy, streets, wallsWater, wardPart } = args;
  const { settlement, style, styleSpec, scaleBand, biome, center, baseRadiusM, primaryAxisRad } = ctx;
  const { terrainFeatures, waterFeatures } = settlement.physicalForm;
  // Reserve central plaza so buildings never collide with it
  occupancy.insert(wardPart.plazaCenter[0], wardPart.plazaCenter[1], wardPart.plazaRadiusM * 0.95);
  const waterRingEntries = wallsWater.waterAreaRings.map((w) => ({
    ring: w.ring,
    hole: w.hole,
    bbox: ringBbox(w.ring),
  }));
  const isInWaterAreaMask = (x: number, y: number, e: { ring: Pt[]; hole?: Pt[] }): boolean =>
    pointInPoly(x, y, e.ring) && !(e.hole && pointInPoly(x, y, e.hole));
  const wallSegs: Array<[number, number, number, number, number]> = [];
  for (const w of wallsWater.walls) {
    const n = w.coords.length >>> 1;
    const halfT = w.thicknessMeters * 0.6;
    for (let i = 0; i < n - 1; i++) {
      wallSegs.push([
        dequantizeCityMeters(w.coords[i * 2]!),
        dequantizeCityMeters(w.coords[i * 2 + 1]!),
        dequantizeCityMeters(w.coords[(i + 1) * 2]!),
        dequantizeCityMeters(w.coords[(i + 1) * 2 + 1]!),
        halfT,
      ]);
    }
  }
  const isBlockedSpot = (x: number, y: number, r: number): boolean => {
    if (ctx.localRiverRuns.length > 0 && ctx.isInRiver(x, y, r * 0.65)) return true;
    for (let i = 0; i < waterRingEntries.length; i++) {
      const e = waterRingEntries[i]!;
      if (x < e.bbox[0] - r || x > e.bbox[2] + r || y < e.bbox[1] - r || y > e.bbox[3] + r) continue;
      if (
        isInWaterAreaMask(x, y, e) ||
        isInWaterAreaMask(x + r * 0.75, y, e) ||
        isInWaterAreaMask(x - r * 0.75, y, e) ||
        isInWaterAreaMask(x, y + r * 0.75, e) ||
        isInWaterAreaMask(x, y - r * 0.75, e)
      ) {
        return true;
      }
    }
    const wallReach = r * 0.55;
    for (let i = 0; i < wallSegs.length; i++) {
      const s = wallSegs[i]!;
      const reach = wallReach + s[4];
      if (distPointToSegmentSq(x, y, s[0], s[1], s[2], s[3]) <= reach * reach) return true;
    }
    for (let ri = 0; ri < ctx.incomingRoads.length; ri++) {
      const road = ctx.incomingRoads[ri]!;
      const reach = road.widthM * 0.65 + r * 0.5;
      const reachSq = reach * reach;
      for (let pi = 0; pi < road.pts.length - 1; pi++) {
        const a = road.pts[pi]!;
        const b = road.pts[pi + 1]!;
        if (distPointToSegmentSq(x, y, a[0], a[1], b[0], b[1]) <= reachSq) return true;
      }
    }
    const railClearBase = 20;
    for (let ri = 0; ri < ctx.deflectedRailCorridors.length; ri++) {
      const railPts = ctx.deflectedRailCorridors[ri]!;
      const reach = railClearBase + r * 0.65;
      const reachSq = reach * reach;
      for (let pi = 0; pi < railPts.length - 1; pi++) {
        const a = railPts[pi]!;
        const b = railPts[pi + 1]!;
        const minX = a[0] < b[0] ? a[0] : b[0];
        const maxX = a[0] > b[0] ? a[0] : b[0];
        const minY = a[1] < b[1] ? a[1] : b[1];
        const maxY = a[1] > b[1] ? a[1] : b[1];
        if (x < minX - reach || x > maxX + reach || y < minY - reach || y > maxY + reach) continue;
        if (distPointToSegmentSq(x, y, a[0], a[1], b[0], b[1]) <= reachSq) return true;
      }
    }
    // The station: its tracks, platforms, throats and goods yard.
    // r is 0.72 × the landmark's size; its parts reach up to about 0.95 × size from the centre.
    if (onStationFootprint(ctx.station, x, y, r * 1.35 + 4)) return true;
    return false;
  };
  // Every street at ground level (not a tunnel, not a track): a landmark's parts keep clear of it by
  // LANDMARK_STREET_MARGIN_M beyond its edge.
  const streetIndex = new StreetSegmentIndex();
  for (const line of streets.rawLines) {
    if (line.tier === 'rail-spur' || line.tier === 'subterranean') continue;
    for (let i = 0; i + 1 < line.pts.length; i++) streetIndex.add(line.pts[i]!, line.pts[i + 1]!, line.widthM / 2);
  }
  /** Whether a landmark of this kind and scale, placed here and turned so, stands clear of every street. */
  // Each kind's outline laid out once at the origin, unturned; a candidate turns and moves it.
  const localRings = new Map<string, { rings: Pt[][]; reach: number }>();
  const localOf = (
    kind: InstitutionKind,
    scale: InstitutionScale,
    lmStyle: ArchitecturalStyle,
    lmSpec: ArchitecturalStyleSpec,
  ): { rings: Pt[][]; reach: number } => {
    const k = `${lmStyle}|${kind}|${scale}`;
    let local = localRings.get(k);
    if (!local) {
      const rings = buildLandmarkParts(
        kind,
        scale,
        ctx,
        0,
        0,
        0,
        'terminus',
        null,
        lmStyle,
        lmSpec,
      ).map(landmarkPartRing);
      let reach = 0;
      for (const r of rings) for (const p of r) reach = Math.max(reach, Math.hypot(p[0], p[1]));
      localRings.set(k, (local = { rings, reach }));
    }
    return local;
  };
  /** How far a landmark's parts reach from its centre, metres. */
  const reachOf = (
    kind: InstitutionKind,
    scale: InstitutionScale,
    lmStyle: ArchitecturalStyle,
    lmSpec: ArchitecturalStyleSpec,
  ): number => localOf(kind, scale, lmStyle, lmSpec).reach;
  const clearOfStreets = (
    kind: InstitutionKind,
    scale: InstitutionScale,
    x: number,
    y: number,
    angleRad: number,
    lmStyle: ArchitecturalStyle,
    lmSpec: ArchitecturalStyleSpec,
  ): boolean => {
    const local = localOf(kind, scale, lmStyle, lmSpec);
    // Nothing within reach of any part: clear.
    if (!streetIndex.near(x, y, local.reach + LANDMARK_STREET_MARGIN_M)) return true;
    const c = Math.cos(angleRad);
    const sn = Math.sin(angleRad);
    return streetIndex.clear(
      local.rings.map((r) => r.map((p): Pt => [x + p[0] * c - p[1] * sn, y + p[0] * sn + p[1] * c])),
      LANDMARK_STREET_MARGIN_M,
    );
  };
  // Precompute drivable dry street midpoints to align & anchor civic/commercial landmarks organically along streets
  // (major and monumental institutions prefer the paved arterial and causeway boulevards).
  const streetAnchors: Array<{ pos: Pt; angleRad: number; distFromCenter: number; halfW: number; isMainRoad: boolean }> = [];
  for (const line of streets.rawLines) {
    if (line.tier !== 'arterial' && line.tier !== 'secondary' && line.tier !== 'causeway') continue;
    if (line.railCrossing) continue;
    const isMainRoad = line.tier === 'arterial' || line.tier === 'causeway';
    for (let i = 0; i < line.pts.length - 1; i++) {
      const a = line.pts[i]!;
      const b = line.pts[i + 1]!;
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const l = Math.hypot(dx, dy);
      if (l < 16) continue;
      const mx = (a[0] + b[0]) * 0.5;
      const my = (a[1] + b[1]) * 0.5;
      streetAnchors.push({
        pos: [mx, my],
        angleRad: Math.atan2(dy, dx),
        distFromCenter: Math.hypot(mx - center[0], my - center[1]),
        halfW: line.widthM / 2,
        isMainRoad,
      });
    }
  }
  streetAnchors.sort((a, b) => a.distFromCenter - b.distFromCenter);
  const mainStreetAnchors = streetAnchors.filter((a) => a.isMainRoad);
  // Authoritative institutions + missing site-eligible style signature institutions
  const centralStationScale: InstitutionScale =
    scaleBand === 'village' ? 'standard' : scaleBand === 'town' ? 'major' : 'monumental';
  const pending: PendingInstitution[] = settlement.institutions.map((inst) => ({
    id: inst.id,
    kind: inst.kind,
    scale:
      inst.kind === 'rail-station' && ctx.railStationMode === 'central'
        ? centralStationScale
        : inst.scale,
    wardId: inst.anchoredWardId ?? settlement.wards[0]?.id ?? 'ward-0',
  }));
  const presentKinds = new Set<InstitutionKind>(pending.map((p) => p.kind));
  // Ensure every rail-connected city gets a station landmark (monumental Grand Central at multi-line hubs)
  if (ctx.railStationMode !== 'none' && !presentKinds.has('rail-station')) {
    presentKinds.add('rail-station');
    pending.unshift({
      id: 'sig-rail-station',
      kind: 'rail-station',
      scale: ctx.railStationMode === 'central' ? centralStationScale : scaleBand === 'village' ? 'minor' : 'major',
      wardId: settlement.wards[0]?.id ?? 'ward-0',
    });
  }
  // Place transit hubs first, then primary markets/mills/manufactories, then granaries (right by mills),
  // then regular civic/craft institutions, and finally dependent shops/support buildings (warehouses,
  // customs-houses, bakeries, general stores, jewelers) so they cluster tightly beside their parent hubs.
  const LATE_SUPPORT_KINDS = new Set<InstitutionKind>([
    'warehouse',
    'customs-house',
    'bakery',
    'general-store',
    'jeweler',
  ]);
  pending.sort((a, b) => {
    const prio = (k: InstitutionKind): number =>
      k === 'rail-station'
        ? 0
        : k === 'harbor' || k === 'skyport' || k === 'teleportation-circle'
          ? 1
          : k === 'market' || k === 'mill' || k === 'paper-mill' || k === 'manufactory'
            ? 2
            : k === 'granary'
              ? 3
              : LATE_SUPPORT_KINDS.has(k)
                ? 5
                : 4;
    return prio(a.kind) - prio(b.kind);
  });
  // Helper: distance to ocean waterfront so dry grain-processing landmarks (mill, granary, bakery)
  // never sit in damp salt-air ocean harbor blocks when inland ground is available.
  const isNearOceanHarbor = (x: number, y: number, marginM: number): boolean => {
    const wf = ctx.harborWaterfront;
    if (!wf || !wf.isOcean) return false;
    const mSq = marginM * marginM;
    if ((x - wf.anchorPoint[0]) ** 2 + (y - wf.anchorPoint[1]) ** 2 < mSq) return true;
    const arc = wf.shoreArc;
    for (let ai = 0; ai + 1 < arc.length; ai++) {
      const a = arc[ai]!;
      const b = arc[ai + 1]!;
      if (distPointToSegmentSq(x, y, a[0], a[1], b[0], b[1]) < mSq) return true;
    }
    return false;
  };
  // Helper: distance from (x, y) to the nearest freshwater river bank (excluding ocean).
  const distToFreshwaterRiverBank = (x: number, y: number): number => {
    if (ctx.localRiverRuns.length === 0) return Infinity;
    let best = Infinity;
    for (const run of ctx.localRiverRuns) {
      const halfW = run.halfWidthM;
      for (let pi = 0; pi + 1 < run.pts.length; pi++) {
        const a = run.pts[pi]!;
        const b = run.pts[pi + 1]!;
        const d = Math.sqrt(distPointToSegmentSq(x, y, a[0], a[1], b[0], b[1])) - halfW;
        if (d < best) best = d;
      }
    }
    return Math.max(0, best);
  };
  const signatures = selectStyleSignatureInstitutions(style, {
    scaleBand,
    terrainFeatures,
    waterFeatures,
    biome,
    administrativeTier: settlement.administrativeTier,
  });
  let sigIdx = 1;
  for (const sig of signatures) {
    if (presentKinds.has(sig.kind)) continue;
    presentKinds.add(sig.kind);
    pending.push({
      id: `sig-${sigIdx++}`,
      kind: sig.kind,
      scale: sig.defaultScale,
      wardId: settlement.wards[0]?.id ?? 'ward-0',
    });
  }
  const landmarks: CityLandmarkFeature[] = [];
  const lmSeq = { now: 1 };
  return {
    baseRadiusM, center, clearOfStreets, distToFreshwaterRiverBank, isBlockedSpot, isNearOceanHarbor, landmarks, lmSeq,
    mainStreetAnchors, pending, primaryAxisRad, reachOf, scaleBand, settlement, streetAnchors, streetIndex,
  };
}

export type PlaceCityLandmarksIsBlockedSpot = ReturnType<typeof placeCityLandmarksIsBlockedSpot>;
