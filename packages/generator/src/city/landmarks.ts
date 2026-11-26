import {
  computeQuantizedBoundsMeters,
  dequantizeCityMeters,
  encodeMeterRing,
  resolveInstitutionLabel,
  type CityLandmarkFeature,
  type CityLandmarkPart,
  type InstitutionKind,
  type InstitutionScale,
  type Prng,
} from '@fantasy-maps/core';
import { selectStyleSignatureInstitutions } from '../architectural-styles.js';
import {
  CircleOccupancyGrid,
  crossPoly,
  distPointToSegmentSq,
  ellipsePoly,
  ensureClosedUniqueRing,
  ensureWinding,
  gearPoly,
  insetPoly,
  pointInPoly,
  polygonCentroid,
  rectPoly,
  regularPoly,
  ringBbox,
  rotateTranslate,
  uShapePoly,
  type Pt,
} from './geom-helpers.js';
import type { CitySiteContext } from './site-context.js';
import { onStationFootprint } from './station-layout.js';
import type { CityStyleProfile } from './style-profiles.js';
import type { StreetNetworkResult } from './street-networks.js';
import type { WallsAndWaterResult } from './walls-and-water.js';
import type { WardPartitionResult } from './wards-and-blocks.js';

interface PendingInstitution {
  id: string;
  kind: InstitutionKind;
  scale: InstitutionScale;
  wardId: string;
}

function scaleSizeMeters(scale: InstitutionScale, mult: number): number {
  const base = scale === 'monumental' ? 46 : scale === 'major' ? 34 : scale === 'standard' ? 24 : 16;
  return base * Math.max(0.75, Math.min(2.6, mult));
}

function buildLandmarkParts(
  kind: InstitutionKind,
  scale: InstitutionScale,
  ctx: CitySiteContext,
  cx: number,
  cy: number,
  angleRad: number,
  railMode: 'terminus' | 'through' | 'central' = 'terminus',
): CityLandmarkPart[] {
  const { style, styleSpec } = ctx;
  const s = scaleSizeMeters(scale, styleSpec.tileAnchor.footprintScaleMultiplier);
  const parts: CityLandmarkPart[] = [];

  const pushPart = (
    rawPts: Pt[],
    role: CityLandmarkPart['role'],
    heightClass: 1 | 2 | 3 | 4,
    roofTone: number,
    holePts?: Pt[],
  ): void => {
    const clean = ensureClosedUniqueRing(rawPts, 2);
    if (!clean) return;
    const cleanHole = holePts ? ensureClosedUniqueRing(holePts, 1) : null;
    parts.push({
      ring: encodeMeterRing(clean),
      holes: cleanHole ? [encodeMeterRing(ensureWinding(cleanHole, false))] : undefined,
      role,
      roofTone,
      heightClass,
    });
  };

  if (kind === 'temple' || kind === 'shrine' || kind === 'monastery' || kind === 'necropolis') {
    if (
      style === 'egyptian-mesopotamian' ||
      style === 'central-mexican' ||
      style === 'maya' ||
      style === 'southeast-asian' ||
      style === 'mississippian'
    ) {
      // Stepped pyramid / ziggurat / platform mound / temple-mountain
      pushPart(rectPoly(s * 1.35, s * 1.35, angleRad, cx, cy), 'precinct', 1, 0);
      pushPart(rectPoly(s * 1.0, s * 1.0, angleRad, cx, cy), 'plinth', 2, 1);
      pushPart(rectPoly(s * 0.65, s * 0.65, angleRad, cx, cy), 'main', 3, 2);
      pushPart(rectPoly(s * 0.32, s * 0.32, angleRad, cx, cy), 'tower', 4, 3);
    } else if (style === 'puebloan') {
      // Sunken subterranean Kiva circle
      pushPart(regularPoly(16, s * 0.72, angleRad, cx, cy), 'plinth', 1, 0);
      pushPart(regularPoly(16, s * 0.5, angleRad, cx, cy), 'subterranean', 2, 2);
    } else if (style === 'medieval-european' || style === 'eastern-slavic') {
      // Cruciform cathedral / onion-dome sobor
      pushPart(crossPoly(s * 1.3, s * 0.45, angleRad, cx, cy), 'main', 3, 1);
      pushPart(regularPoly(10, s * 0.24, angleRad, cx, cy), 'dome', 4, 2);
    } else if (style === 'islamic-persianate' || style === 'west-african' || style === 'east-asian') {
      // Walled courtyard sanctuary / pagoda
      const outer = rectPoly(s * 1.25, s * 1.05, angleRad, cx, cy);
      const inner = insetPoly(outer, 0.52, [cx, cy]);
      pushPart(outer, 'main', 2, 1, inner);
      pushPart(regularPoly(8, s * 0.24, angleRad, cx, cy), 'dome', 4, 3);
    } else if (style === 'clockwork-automaton' || style === 'insectoid-hive') {
      const outer =
        style === 'clockwork-automaton'
          ? gearPoly(10, s * 0.72, s * 0.54, angleRad, cx, cy)
          : regularPoly(6, s * 0.72, angleRad, cx, cy);
      pushPart(outer, 'main', 3, 1);
      pushPart(regularPoly(8, s * 0.28, angleRad, cx, cy), 'tower', 4, 3);
    } else {
      pushPart(rectPoly(s * 1.2, s * 0.8, angleRad, cx, cy), 'plinth', 1, 0);
      pushPart(rectPoly(s * 0.9, s * 0.56, angleRad, cx, cy), 'main', 3, 2);
    }
  } else if (kind === 'arena' || kind === 'racecourse' || kind === 'theater') {
    if (kind === 'racecourse') {
      const outer = ellipsePoly(s * 1.35, s * 0.62, 20, angleRad, cx, cy);
      const inner = ellipsePoly(s * 0.92, s * 0.34, 16, angleRad, cx, cy);
      pushPart(outer, 'track', 2, 1, inner);
    } else if (kind === 'arena') {
      if (style === 'central-mexican' || style === 'maya') {
        // I-shaped Tlachtli / Pitz ball-court
        pushPart(rectPoly(s * 1.25, s * 0.65, angleRad, cx, cy), 'plinth', 1, 0);
        pushPart(rectPoly(s * 0.95, s * 0.32, angleRad, cx, cy), 'courtyard', 1, 2);
      } else {
        const outer = ellipsePoly(s * 0.85, s * 0.68, 18, angleRad, cx, cy);
        const inner = ellipsePoly(s * 0.45, s * 0.34, 14, angleRad, cx, cy);
        pushPart(outer, 'main', 3, 1, inner);
      }
    } else {
      // Semicircular theater wedge
      const pts: Pt[] = [[0, 0]];
      for (let i = 0; i <= 8; i++) {
        const a = (i / 8) * Math.PI;
        pts.push([Math.cos(a) * s * 0.68, Math.sin(a) * s * 0.68]);
      }
      pushPart(rotateTranslate(pts, angleRad, cx, cy), 'main', 2, 1);
    }
  } else if (kind === 'observatory' || kind === 'teleportation-circle' || kind === 'skyport') {
    const outer = regularPoly(16, s * 0.72, angleRad, cx, cy);
    const inner = regularPoly(16, s * 0.46, angleRad, cx, cy);
    pushPart(outer, 'precinct', 1, 0, inner);
    pushPart(regularPoly(8, s * 0.28, angleRad, cx, cy), kind === 'skyport' ? 'tower' : 'dome', 4, 3);
  } else if (kind === 'rail-station') {
    // Local +y faces the town, local −y the platforms (placed from the laid-out station).
    if (ctx.station?.building) {
      stationBuildingParts(ctx, (pts, role, h, tone) => pushPart(pts, role, h, tone));
    } else {
      // No dry site for the building beside this station: a station house at the given point.
      pushPart(rectPoly(s * 1.65, s * 0.62, angleRad, cx, cy), 'main', 3, 1);
    }
    // Platform canopies over the middle of the platforms (all of them at a monumental station, the
    // platform by the building elsewhere), never over the tracks.
    const station = ctx.station;
    if (station) {
      const pax = station.platforms.filter((p) => p.kind === 'side' || p.kind === 'island');
      let chosen = pax;
      if (railMode !== 'central' && pax.length > 0) {
        let best = pax[0]!;
        let bestD = Infinity;
        for (const p of pax) {
          const c = polygonCentroid(p.ring);
          const dd = Math.hypot(c[0] - cx, c[1] - cy);
          if (dd < bestD) {
            bestD = dd;
            best = p;
          }
        }
        chosen = [best];
      }
      for (const p of chosen) {
        const r = p.ring;
        const e01: Pt = [r[1]![0] - r[0]![0], r[1]![1] - r[0]![1]];
        const e12: Pt = [r[2]![0] - r[1]![0], r[2]![1] - r[1]![1]];
        const len = Math.hypot(e01[0], e01[1]);
        const wid = Math.hypot(e12[0], e12[1]);
        if (len < 20 || wid < 1.6) continue;
        const c = polygonCentroid(r);
        const ang = Math.atan2(e01[1], e01[0]);
        pushPart(rectPoly(len * 0.45, wid - 0.8, ang, c[0], c[1]), 'wing', 1, 2);
      }
    }
  } else if (kind === 'harbor' || kind === 'naval-yard') {
    // Main maritime hall on dry landward bank, with timber/stone pier wing projecting into +waterNormal (+Y)
    pushPart(rectPoly(s * 1.25, s * 0.48, angleRad, cx, cy), 'main', 2, 1);
    const pierOff = rotateTranslate([[0, s * 0.62]], angleRad, cx, cy)[0]!;
    pushPart(rectPoly(s * 0.26, s * 0.92, angleRad, pierOff[0], pierOff[1]), 'wing', 1, 2);
  } else if (kind === 'palace' || kind === 'parliament' || kind === 'citadel' || kind === 'barracks') {
    const outer =
      kind === 'citadel'
        ? regularPoly(6, s * 0.82, angleRad, cx, cy)
        : uShapePoly(s * 1.28, s * 1.02, 0.28, 0.34, angleRad, cx, cy);
    pushPart(outer, 'main', 3, 2);
    if (kind === 'palace' || kind === 'citadel') {
      pushPart(rectPoly(s * 0.42, s * 0.42, angleRad, cx, cy), 'tower', 4, 3);
    }
  } else if (kind === 'park' || kind === 'garden') {
    pushPart(ellipsePoly(s * 0.9, s * 0.68, 14, angleRad, cx, cy), 'courtyard', 1, 0);
  } else if (kind === 'bathhouse' || kind === 'waterworks') {
    pushPart(rectPoly(s * 1.05, s * 0.85, angleRad, cx, cy), 'main', 2, 1);
    pushPart(rectPoly(s * 0.55, s * 0.4, angleRad, cx, cy), 'water', 1, 0);
  } else if (kind === 'arcane-spire') {
    pushPart(regularPoly(8, s * 0.58, angleRad, cx, cy), 'plinth', 2, 1);
    pushPart(regularPoly(8, s * 0.3, angleRad, cx, cy), 'tower', 4, 3);
  } else if (style === 'subterranean-hold' && (kind === 'manufactory' || kind === 'armory' || kind === 'treasury')) {
    pushPart(rectPoly(s * 0.95, s * 0.72, angleRad, cx, cy), 'subterranean', 2, 2);
  } else {
    // Market, caravanserai, guildhall, town-hall, bank, university, warehouse, etc.
    const useCourtyard = kind === 'caravanserai' || kind === 'market' || kind === 'university';
    if (useCourtyard) {
      const outer = rectPoly(s * 1.15, s * 0.92, angleRad, cx, cy);
      const inner = insetPoly(outer, 0.48, [cx, cy]);
      pushPart(outer, 'main', 2, 1, inner);
    } else {
      pushPart(rectPoly(s * 0.95, s * 0.68, angleRad, cx, cy), 'main', 2, 1);
    }
  }

  if (parts.length === 0) {
    pushPart(rectPoly(s * 0.85, s * 0.65, angleRad, cx, cy), 'main', 2, 1);
  }
  return parts;
}

/**
 * The station building: its scale (as the landmark list gives it), size and site on the town side
 * behind the platforms, and the forecourt point in front of it where the station approach starts.
 */
export function railStationBuilding(ctx: CitySiteContext): {
  center: Pt;
  angleRad: number;
  scale: InstitutionScale;
  mode: 'terminus' | 'through' | 'central';
  forecourt: Pt;
} | null {
  const station = ctx.station;
  if (!station) return null;
  const mode: 'terminus' | 'through' | 'central' =
    ctx.railStationMode === 'central' ? 'central' : ctx.transitHubs.railIsThrough ? 'through' : 'terminus';
  const b = station.building;
  if (!b) return null;
  // The building's size and site come from the station plan (station-layout.ts, core rule 12); the
  // town's size is only a style cue (stationBuildingParts).
  const scale: InstitutionScale =
    ctx.scaleBand === 'village' ? 'minor' : ctx.scaleBand === 'town' ? 'standard' : ctx.scaleBand === 'city' ? 'major' : 'monumental';
  return { center: b.center, angleRad: b.angleRad, scale, mode, forecourt: b.approach };
}

/**
 * The station building's parts inside the building and forecourt rectangles the plan gives (core
 * rule 12): a forecourt (precinct) in front, the station house, and by the town's size only a style
 * cue within the same footprint: a village or town house plain, a city's with end pavilions, a
 * metropolis's with a clock tower too.
 */
function stationBuildingParts(ctx: CitySiteContext, push: (pts: Pt[], role: CityLandmarkPart['role'], h: 1 | 2 | 3 | 4, tone: number) => void): void {
  const b = ctx.station?.building;
  if (!b) return;
  const { center, angleRad, lengthM, depthM, forecourtDepthM } = b;
  const at = (x: number, y: number): Pt => rotateTranslate([[x, y]], angleRad, center[0], center[1])[0]!;
  push(rectPoly(lengthM, forecourtDepthM, angleRad, ...at(0, depthM / 2 + forecourtDepthM / 2)), 'precinct', 1, 0);
  const grand = ctx.scaleBand === 'city' || ctx.scaleBand === 'metropolis';
  if (!grand) {
    push(rectPoly(lengthM, depthM, angleRad, center[0], center[1]), 'main', ctx.scaleBand === 'village' ? 2 : 3, 1);
    return;
  }
  const pav = Math.min(lengthM * 0.22, 10);
  push(rectPoly(lengthM - 2 * pav, depthM * 0.85, angleRad, center[0], center[1]), 'main', 3, 1);
  push(rectPoly(pav, depthM, angleRad, ...at(-(lengthM - pav) / 2, 0)), 'wing', 3, 2);
  push(rectPoly(pav, depthM, angleRad, ...at((lengthM - pav) / 2, 0)), 'wing', 3, 2);
  if (ctx.scaleBand === 'metropolis') {
    const t = Math.min(depthM * 0.45, 6);
    push(rectPoly(t, t, angleRad, ...at(0, depthM * 0.5 - t / 2)), 'tower', 4, 3);
  }
}

export function placeCityLandmarks(
  ctx: CitySiteContext,
  _profile: CityStyleProfile,
  wardPart: WardPartitionResult,
  streets: StreetNetworkResult,
  wallsWater: WallsAndWaterResult,
  occupancy: CircleOccupancyGrid,
  rng: Prng,
): CityLandmarkFeature[] {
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

  // Precompute drivable dry street midpoints to align & anchor civic/commercial landmarks organically along streets
  const streetAnchors: Array<{ pos: Pt; angleRad: number; distFromCenter: number }> = [];
  for (const line of streets.rawLines) {
    if (line.tier !== 'arterial' && line.tier !== 'secondary' && line.tier !== 'causeway') continue;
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
      });
    }
  }
  streetAnchors.sort((a, b) => a.distFromCenter - b.distFromCenter);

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

  // Place transit hubs first so their physical footprints reserve occupancy before generic civic landmarks
  pending.sort((a, b) => {
    const prio = (k: InstitutionKind): number =>
      k === 'rail-station' ? 0 : k === 'harbor' || k === 'skyport' || k === 'teleportation-circle' ? 1 : 2;
    return prio(a.kind) - prio(b.kind);
  });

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
  let lmSeq = 1;
  const CORE_KINDS = new Set<InstitutionKind>([
    'palace',
    'parliament',
    'town-hall',
    'temple',
    'shrine',
    'monastery',
    'market',
    'bank',
    'guildhall',
    'university',
    'bathhouse',
    'theater',
    'observatory',
    'arcane-spire',
  ]);
  const OUTER_KINDS = new Set<InstitutionKind>([
    'barracks',
    'citadel',
    'necropolis',
    'racecourse',
    'arena',
    'manufactory',
    'warehouse',
  ]);

  for (let i = 0; i < pending.length; i++) {
    const item = pending[i]!;
    const wardRing =
      wardPart.wardRingsById.get(item.wardId) ??
      wardPart.wardRingsById.values().next().value ??
      ctx.dryEnvelope;
    const wardCenter = polygonCentroid(wardRing);
    const s = scaleSizeMeters(item.scale, styleSpec.tileAnchor.footprintScaleMultiplier);
    const radius = s * 0.72;

    let pos: Pt | null = null;
    let angle = primaryAxisRad;
    let railMode: 'terminus' | 'through' | 'central' = 'terminus';

    const stationBuilding = item.kind === 'rail-station' ? railStationBuilding(ctx) : null;
    if (stationBuilding) {
      // The building stands on the town side behind the platforms, clear of everything the station
      // occupies over its length.
      railMode = stationBuilding.mode;
      pos = stationBuilding.center;
      angle = stationBuilding.angleRad;
    } else if (item.kind === 'skyport' && ctx.transitHubs.skyportHubMeters) {
      pos = [ctx.transitHubs.skyportHubMeters[0], ctx.transitHubs.skyportHubMeters[1]];
      angle = Math.atan2(pos[1] - center[1], pos[0] - center[0]);
    } else if (item.kind === 'teleportation-circle' && ctx.transitHubs.teleportHubMeters) {
      pos = [ctx.transitHubs.teleportHubMeters[0], ctx.transitHubs.teleportHubMeters[1]];
      angle = primaryAxisRad;
    } else if ((item.kind === 'harbor' || item.kind === 'naval-yard') && ctx.harborWaterfront) {
      const wf = ctx.harborWaterfront;
      const step = Math.min(85, s * 1.4);
      const tx = -wf.waterNormal[1];
      const ty = wf.waterNormal[0];
      const at = (off: number): Pt => [
        wf.anchorPoint[0] + tx * off - wf.waterNormal[0] * (s * 0.24),
        wf.anchorPoint[1] + ty * off - wf.waterNormal[1] * (s * 0.24),
      ];
      // Along the quays, off a goods depot or dock branch standing there.
      const base = (i % 3 - 1) * step;
      pos = at(base);
      for (const k of [0, 1, -1, 2, -2, 3, -3, 4, -4]) {
        const p = at(base + k * step);
        if (!onStationFootprint(ctx.station, p[0], p[1], s * 0.9)) {
          pos = p;
          break;
        }
      }
      angle = wf.tangentAngleRad;
      // Double-check orientation so local +Y pier wing dot waterNormal > 0
      const wDir = rotateTranslate([[0, 1]], angle, 0, 0)[0]!;
      if (wDir[0] * wf.waterNormal[0] + wDir[1] * wf.waterNormal[1] < 0) angle += Math.PI;
    } else if ((item.kind === 'harbor' || item.kind === 'naval-yard') && ctx.shorelinePoints.length > 0) {
      const sp = ctx.shorelinePoints[i % ctx.shorelinePoints.length]!;
      const wx = Math.cos(ctx.waterBearingRad ?? Math.atan2(sp[1] - center[1], sp[0] - center[0]));
      const wy = Math.sin(ctx.waterBearingRad ?? Math.atan2(sp[1] - center[1], sp[0] - center[0]));
      pos = sp;
      angle = Math.atan2(-wx, wy);
    } else if (
      item.kind === 'plaza' &&
      !ctx.isInRiver(wardPart.plazaCenter[0], wardPart.plazaCenter[1], 4)
    ) {
      pos = [wardPart.plazaCenter[0], wardPart.plazaCenter[1]];
    }

    if (!pos) {
      const isCore = CORE_KINDS.has(item.kind);
      const isOuter = OUTER_KINDS.has(item.kind);
      const minR = isCore
        ? wardPart.plazaRadiusM + radius + 10
        : isOuter
          ? Math.max(wardPart.plazaRadiusM + 40, baseRadiusM * 0.34)
          : Math.max(wardPart.plazaRadiusM + 20, baseRadiusM * 0.22);
      const maxR = isCore
        ? Math.max(minR + 80, baseRadiusM * 0.42)
        : isOuter
          ? Math.max(minR + 80, baseRadiusM * 0.65)
          : Math.max(minR + 80, baseRadiusM * 0.56);

      // First try snapping beside real street segments inside [minR, maxR]
      let checkedAnchors = 0;
      for (let sa = 0; sa < streetAnchors.length && checkedAnchors < 32; sa++) {
        const cand = streetAnchors[(sa + i * 3) % streetAnchors.length]!;
        if (cand.distFromCenter < minR || cand.distFromCenter > maxR) continue;
        checkedAnchors++;
        const side = sa % 2 === 0 ? 1 : -1;
        const off = radius + 10;
        const cx = cand.pos[0] - Math.sin(cand.angleRad) * off * side;
        const cy = cand.pos[1] + Math.cos(cand.angleRad) * off * side;
        if (ctx.isInWater(cx, cy, radius * 0.45)) continue;
        if (!ctx.isInsideEnvelope(cx, cy)) continue;
        if (isBlockedSpot(cx, cy, radius)) continue;
        if (occupancy.overlaps(cx, cy, radius, 6)) continue;
        pos = [cx, cy];
        angle = cand.angleRad;
        break;
      }

      if (!pos) {
        const anchor: Pt = isCore ? center : wardCenter;
        for (let attempt = 0; attempt < 28; attempt++) {
          const a = primaryAxisRad + ((attempt + i * 5) / 28) * Math.PI * 2 + rng.range(-0.12, 0.12);
          const r = minR * (isCore ? 1.0 : 0.45) + (attempt / 28) * (maxR - minR) * 0.75;
          const cx = anchor[0] + Math.cos(a) * r;
          const cy = anchor[1] + Math.sin(a) * r;
          if (ctx.isInWater(cx, cy, radius * 0.45)) continue;
          if (!ctx.isInsideEnvelope(cx, cy)) continue;
          if (isBlockedSpot(cx, cy, radius)) continue;
          if (attempt < 14 && !pointInPoly(cx, cy, wardRing)) continue;
          if (occupancy.overlaps(cx, cy, radius, 6)) continue;
          pos = [cx, cy];
          break;
        }
      }

      if (!pos) {
        for (let attempt = 0; attempt < 20; attempt++) {
          const a = rng.range(0, Math.PI * 2);
          const r = rng.range(wardPart.plazaRadiusM + 18, baseRadiusM * 0.58);
          const cx = center[0] + Math.cos(a) * r;
          const cy = center[1] + Math.sin(a) * r;
          if (ctx.isInWater(cx, cy, radius * 0.4)) continue;
          if (isBlockedSpot(cx, cy, radius * 0.8)) continue;
          if (!occupancy.overlaps(cx, cy, radius * 0.75, 2)) {
            pos = [cx, cy];
            break;
          }
        }
      }
      if (!pos) {
        // Never allow fallback placement to violate rail eminent domain
        if (isBlockedSpot(wardCenter[0], wardCenter[1], radius * 0.6)) {
          for (let k = 0; k < 16 && !pos; k++) {
            const a = primaryAxisRad + (k / 16) * Math.PI * 2;
            const r = Math.min(baseRadiusM * 0.52, wardPart.plazaRadiusM + radius + 55);
            const cx = center[0] + Math.cos(a) * r;
            const cy = center[1] + Math.sin(a) * r;
            if (!ctx.isInWater(cx, cy, 8) && !isBlockedSpot(cx, cy, radius * 0.6)) {
              pos = [cx, cy];
            }
          }
        }
        if (!pos) pos = [wardCenter[0], wardCenter[1]];
      }
    }

    if (item.kind === 'rail-station' && ctx.station?.building) {
      // Reserve the building and its forecourt (circles along each, half its depth across).
      const b = ctx.station.building;
      const ux = Math.cos(angle);
      const uy = Math.sin(angle);
      const nx = -uy;
      const ny = ux;
      for (const [off, depth] of [[0, b.depthM], [b.depthM / 2 + b.forecourtDepthM / 2, b.forecourtDepthM]] as const) {
        const rr = depth / 2;
        const n = Math.max(1, Math.ceil(b.lengthM / Math.max(rr, 1)));
        for (let k = 0; k <= n; k++) {
          const along = -b.lengthM / 2 + rr + ((b.lengthM - 2 * rr) * k) / n;
          occupancy.insert(pos[0] + ux * along + nx * off, pos[1] + uy * along + ny * off, rr);
        }
      }
    } else if (item.kind === 'rail-station') {
      occupancy.insert(pos[0], pos[1], s * 0.4);
    } else {
      occupancy.insert(pos[0], pos[1], radius);
    }
    const parts = buildLandmarkParts(
      item.kind,
      item.scale,
      ctx,
      pos[0],
      pos[1],
      angle,
      railMode,
    );

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const part of parts) {
      const b = computeQuantizedBoundsMeters(part.ring);
      if (b[0] < minX) minX = b[0];
      if (b[1] < minY) minY = b[1];
      if (b[2] > maxX) maxX = b[2];
      if (b[3] > maxY) maxY = b[3];
    }

    const localizedLabel = resolveInstitutionLabel(item.kind, style, item.scale);
    const minZoom = item.scale === 'monumental' || item.scale === 'major' ? 10 : 11;

    landmarks.push({
      id: lmSeq++,
      institutionId: item.id,
      wardId: item.wardId,
      kind: item.kind,
      localizedLabel,
      scale: item.scale,
      parts,
      centroid: pos,
      boundsMeters: [minX, minY, maxX, maxY],
      minZoom,
    });
  }

  return landmarks;
}
