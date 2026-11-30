import {
  computeQuantizedBoundsMeters,
  dequantizeCityMeters,
  encodeMeterRing,
  resolveInstitutionLabel,
  type ArchitecturalStyle,
  type CityLandmarkFeature,
  type CityLandmarkPart,
  type InstitutionKind,
  type InstitutionScale,
  type Prng,
} from '@fantasy-maps/core';
import {
  selectStyleSignatureInstitutions,
  type ArchitecturalStyleSpec,
} from '../architectural-styles.js';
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
  segmentIntersection,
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

/**
 * Ground kept between a landmark's walls and the edge of any street, metres (E: a Victorian
 * footway, about 2 m). A landmark fronts a street; it never stands on one.
 */
export const LANDMARK_STREET_MARGIN_M = 2;

/** A landmark part's outline in local metres. */
export function landmarkPartRing(part: CityLandmarkPart): Pt[] {
  const out: Pt[] = [];
  for (let i = 0; i + 1 < part.ring.length; i += 2) out.push([dequantizeCityMeters(part.ring[i]!), dequantizeCityMeters(part.ring[i + 1]!)]);
  return out;
}

/** Distance from a polygon (its area) to a segment: 0 where they touch or overlap. */
export function polygonSegmentDistance(ring: ReadonlyArray<Pt>, ax: number, ay: number, bx: number, by: number): number {
  if (pointInPoly(ax, ay, ring) || pointInPoly(bx, by, ring)) return 0;
  let best = Infinity;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const p = ring[j]!;
    const q = ring[i]!;
    if (segmentIntersection(ax, ay, bx, by, p[0], p[1], q[0], q[1])) return 0;
    best = Math.min(
      best,
      distPointToSegmentSq(p[0], p[1], ax, ay, bx, by),
      distPointToSegmentSq(ax, ay, p[0], p[1], q[0], q[1]),
      distPointToSegmentSq(bx, by, p[0], p[1], q[0], q[1]),
    );
  }
  return Math.sqrt(best);
}

/** Street segments (with half their width) bucketed for the landmark clearance test. */
class StreetSegmentIndex {
  private readonly cell = 48;
  private readonly segs: Array<[number, number, number, number, number]> = [];
  private readonly buckets = new Map<number, number[]>();
  private readonly key = (gx: number, gy: number): number => (gx + 4096) * 8192 + (gy + 4096);
  private maxHalf = 0;
  /** Filed under the cells its centre line passes through (sampled every quarter cell); queries reach out by the widest half and a third of a cell. */
  add(a: Pt, b: Pt, half: number): void {
    const idx = this.segs.length;
    this.segs.push([a[0], a[1], b[0], b[1], half]);
    if (half > this.maxHalf) this.maxHalf = half;
    const c = this.cell;
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / (c / 4)));
    let prev = Number.NaN;
    for (let k = 0; k <= n; k++) {
      const key = this.key(Math.floor((a[0] + ((b[0] - a[0]) * k) / n) / c), Math.floor((a[1] + ((b[1] - a[1]) * k) / n) / c));
      if (key === prev) continue;
      prev = key;
      let list = this.buckets.get(key);
      if (!list) this.buckets.set(key, (list = []));
      if (list[list.length - 1] !== idx) list.push(idx);
    }
  }
  /** Whether any street's edge comes within r of a point. */
  near(x: number, y: number, r: number): boolean {
    const c = this.cell;
    const e = r + this.maxHalf + c / 3;
    for (let gx = Math.floor((x - e) / c); gx <= Math.floor((x + e) / c); gx++) {
      for (let gy = Math.floor((y - e) / c); gy <= Math.floor((y + e) / c); gy++) {
        for (const idx of this.buckets.get(this.key(gx, gy)) ?? []) {
          const [ax, ay, bx, by, half] = this.segs[idx]!;
          if (distPointToSegmentSq(x, y, ax, ay, bx, by) < (r + half) * (r + half)) return true;
        }
      }
    }
    return false;
  }
  /** Whether every ring is at least half a street's width plus `margin` from each street's centre line. */
  private stamp: Uint32Array = new Uint32Array(0);
  private stampNow = 0;
  clear(rings: ReadonlyArray<ReadonlyArray<Pt>>, margin: number): boolean {
    const c = this.cell;
    if (this.stamp.length < this.segs.length) this.stamp = new Uint32Array(this.segs.length);
    for (const ring of rings) {
      const [x0, y0, x1, y1] = ringBbox(ring);
      // The ring's enclosing circle, to pass segments well clear of it cheaply.
      const mx = (x0 + x1) / 2;
      const my = (y0 + y1) / 2;
      const rr = Math.hypot(x1 - x0, y1 - y0) / 2;
      const now = ++this.stampNow;
      const e = margin + this.maxHalf + c / 3;
      for (let gx = Math.floor((x0 - e) / c); gx <= Math.floor((x1 + e) / c); gx++) {
        for (let gy = Math.floor((y0 - e) / c); gy <= Math.floor((y1 + e) / c); gy++) {
          const list = this.buckets.get(this.key(gx, gy));
          if (!list) continue;
          for (const idx of list) {
            if (this.stamp[idx] === now) continue;
            this.stamp[idx] = now;
            const [ax, ay, bx, by, half] = this.segs[idx]!;
            const reach = half + margin;
            if (Math.max(ax, bx) < x0 - reach || Math.min(ax, bx) > x1 + reach) continue;
            if (Math.max(ay, by) < y0 - reach || Math.min(ay, by) > y1 + reach) continue;
            if (distPointToSegmentSq(mx, my, ax, ay, bx, by) >= (rr + reach) * (rr + reach)) continue;
            if (polygonSegmentDistance(ring, ax, ay, bx, by) < reach) return false;
          }
        }
      }
    }
    return true;
  }
}

/**
 * Radius of a skyport's or teleportation circle's precinct as placeCityLandmarks draws it (its outer
 * ring), from the institution's scale (or the style's signature default), metres; null where the
 * town has none.
 */
export function transitPrecinctRadiusM(ctx: CitySiteContext, kind: 'skyport' | 'teleportation-circle'): number | null {
  const { settlement } = ctx;
  const inst = settlement.institutions.find((i) => i.kind === kind);
  const ward = inst?.anchoredWardId
    ? settlement.wards.find((w) => w.id === inst.anchoredWardId)
    : undefined;
  const lmStyle = ctx.palimpsest.landmarkStyle(kind, ward);
  const lmSpec = ctx.palimpsest.landmarkStyleSpec(kind, ward);
  let scale: InstitutionScale | null = inst?.scale ?? null;
  if (!scale) {
    const sig = selectStyleSignatureInstitutions(lmStyle, {
      scaleBand: ctx.scaleBand,
      terrainFeatures: settlement.physicalForm.terrainFeatures,
      waterFeatures: settlement.physicalForm.waterFeatures,
      biome: ctx.biome,
      administrativeTier: settlement.administrativeTier,
    }).find((r) => r.kind === kind);
    scale = sig?.defaultScale ?? null;
  }
  if (!scale) return null;
  return scaleSizeMeters(scale, lmSpec.tileAnchor.footprintScaleMultiplier) * 0.72;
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
  streets: StreetSegmentIndex | null = null,
  styleOverride?: ArchitecturalStyle,
  styleSpecOverride?: ArchitecturalStyleSpec,
): CityLandmarkPart[] {
  const style = styleOverride ?? ctx.style;
  const styleSpec = styleSpecOverride ?? ctx.styleSpec;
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
    } else if (style === 'sylvan-canopy' || style === 'living-flora') {
      // Elevated octagonal bough-sanctuary / living grove pavilion
      pushPart(regularPoly(8, s * 0.82, angleRad + Math.PI / 8, cx, cy), 'plinth', 1, 0);
      pushPart(regularPoly(8, s * 0.56, angleRad, cx, cy), 'main', 3, 1);
      pushPart(regularPoly(8, s * 0.24, angleRad + Math.PI / 8, cx, cy), 'dome', 4, 3);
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
        const canopyL = len * 0.45;
        const whole = rectPoly(canopyL, wid - 0.8, ang, c[0], c[1]);
        if (!streets || streets.clear([whole], LANDMARK_STREET_MARGIN_M / 2)) {
          pushPart(whole, 'wing', 1, 2);
          continue;
        }
        // A street bridged over the platform: the canopy stops either side of it (a canopy of at
        // least 6 m each side, E).
        const ux = Math.cos(ang);
        const uy = Math.sin(ang);
        const clearAt = (sv: number): boolean =>
          streets.clear([rectPoly(1, wid - 0.8, ang, c[0] + ux * sv, c[1] + uy * sv)], LANDMARK_STREET_MARGIN_M / 2);
        let from: number | null = null;
        const emit = (a: number, b: number): void => {
          const s0 = Math.max(-canopyL / 2, a);
          const s1 = Math.min(canopyL / 2, b);
          if (s1 - s0 < 6) return;
          const m = (s0 + s1) / 2;
          pushPart(rectPoly(s1 - s0, wid - 0.8, ang, c[0] + ux * m, c[1] + uy * m), 'wing', 1, 2);
        };
        for (let sv = -canopyL / 2; sv <= canopyL / 2 + 1e-9; sv += 1) {
          if (clearAt(sv)) {
            if (from === null) from = sv;
          } else if (from !== null) {
            emit(from - 0.5, sv - 0.5);
            from = null;
          }
        }
        if (from !== null) emit(from - 0.5, canopyL / 2);
      }
    }
  } else if (kind === 'harbor' || kind === 'naval-yard') {
    const isBoathouseOrDock =
      kind === 'naval-yard' ||
      style === 'norse-scandinavian' ||
      style === 'polynesian' ||
      style === 'living-flora' ||
      style === 'clockwork-automaton' ||
      style === 'naga-amphibious';
    if (isBoathouseOrDock) {
      // Boathouses, canoe sheds, docks & naval yards: compact landward shed with waterward slipway/jetty (+Y)
      const hallD = Math.min(9.5, s * 0.34);
      const hallOff = rotateTranslate([[0, -hallD * 0.25]], angleRad, cx, cy)[0]!;
      pushPart(rectPoly(s * 1.18, hallD, angleRad, hallOff[0], hallOff[1]), 'main', 2, 1);
      const pierLen = Math.min(24, s * 0.72);
      const pierOff = rotateTranslate([[0, hallD * 0.25 + pierLen * 0.42]], angleRad, cx, cy)[0]!;
      pushPart(rectPoly(Math.min(7, s * 0.22), pierLen, angleRad, pierOff[0], pierOff[1]), 'wing', 1, 2);
    } else {
      // Stone harbor quay: long masonry embankment running parallel along the shoreline, with a heavy
      // stone sea-wall coping along the waterward edge (+Y = +waterNormal) where vessels moor broadside
      // and a low customs portico / port storehouse set on the landward side of the quay deck.
      const quayL = Math.min(96, Math.max(36, s * 2.2));
      const quayD = Math.min(10.5, Math.max(6.5, s * 0.32));
      const wallD = Math.min(3.2, quayD * 0.3);
      pushPart(rectPoly(quayL, quayD, angleRad, cx, cy), 'plinth', 1, 0);
      const seaWallOff = rotateTranslate([[0, quayD * 0.5 - wallD * 0.5]], angleRad, cx, cy)[0]!;
      pushPart(rectPoly(quayL, wallD, angleRad, seaWallOff[0], seaWallOff[1]), 'wing', 1, 2);
      const houseD = Math.min(5.2, quayD * 0.48);
      const houseOff = rotateTranslate([[0, -quayD * 0.5 + houseD * 0.5 + 0.5]], angleRad, cx, cy)[0]!;
      pushPart(rectPoly(quayL * 0.48, houseD, angleRad, houseOff[0], houseOff[1]), 'main', 2, 1);
    }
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
  } else if (kind === 'mill' || kind === 'paper-mill') {
    const isWatermill =
      kind === 'paper-mill' ||
      ctx.localRiverRuns.length > 0 ||
      ctx.settlement.physicalForm.terrainFeatures.includes('river-crossing');
    if (isWatermill) {
      // Watermill / Paper mill: stone plinth + millhouse/drying loft + narrow side millrace channel
      pushPart(rectPoly(s * 1.08, s * 0.78, angleRad, cx, cy), 'plinth', 1, 0);
      const raceOff = rotateTranslate([[0, s * 0.24]], angleRad, cx, cy)[0]!;
      pushPart(rectPoly(s * 1.15, Math.max(3.5, s * 0.18), angleRad, raceOff[0], raceOff[1]), 'water', 1, 0);
      const houseOff = rotateTranslate([[0, -s * 0.10]], angleRad, cx, cy)[0]!;
      pushPart(rectPoly(s * 0.86, s * 0.44, angleRad, houseOff[0], houseOff[1]), 'main', 3, 1);
    } else {
      // Windmill: raised circular plinth + tall octagonal tower
      pushPart(regularPoly(12, s * 0.56, angleRad, cx, cy), 'plinth', 1, 0);
      pushPart(regularPoly(8, s * 0.34, angleRad, cx, cy), 'tower', 4, 2);
    }
  } else if (kind === 'bakery') {
    // Communal bakehouse: masonry hall with isolated domed hearth oven
    pushPart(rectPoly(s * 0.96, s * 0.70, angleRad, cx, cy), 'main', 2, 1);
    const ovenOff = rotateTranslate([[s * 0.22, 0]], angleRad, cx, cy)[0]!;
    pushPart(regularPoly(10, s * 0.24, angleRad, ovenOff[0], ovenOff[1]), 'dome', 3, 3);
  } else if (kind === 'brewery') {
    // Brewhouse / winery / sake kura: U- or L-shaped complex around a loading court
    pushPart(uShapePoly(s * 1.14, s * 0.88, 0.30, 0.34, angleRad, cx, cy), 'main', 3, 1);
    const vatOff = rotateTranslate([[0, -s * 0.14]], angleRad, cx, cy)[0]!;
    pushPart(rectPoly(s * 0.42, s * 0.28, angleRad, vatOff[0], vatOff[1]), 'courtyard', 1, 0);
  } else if (kind === 'smithy') {
    // Forge & smithy: compacted working plinth + forge hall + chimney stack
    pushPart(rectPoly(s * 1.02, s * 0.78, angleRad, cx, cy), 'plinth', 1, 0);
    pushPart(rectPoly(s * 0.84, s * 0.54, angleRad, cx, cy), 'main', 2, 2);
    const stackOff = rotateTranslate([[-s * 0.24, 0]], angleRad, cx, cy)[0]!;
    pushPart(rectPoly(s * 0.22, s * 0.22, angleRad, stackOff[0], stackOff[1]), 'tower', 4, 3);
  } else if (kind === 'tannery') {
    // Tannery: working yard plinth + twin sunken lime/bark soaking vats + long beam-house/drying loft
    pushPart(rectPoly(s * 1.16, s * 0.86, angleRad, cx, cy), 'plinth', 1, 0);
    const vatA = rotateTranslate([[-s * 0.22, s * 0.20]], angleRad, cx, cy)[0]!;
    const vatB = rotateTranslate([[s * 0.22, s * 0.20]], angleRad, cx, cy)[0]!;
    pushPart(rectPoly(s * 0.34, s * 0.20, angleRad, vatA[0], vatA[1]), 'water', 1, 0);
    pushPart(rectPoly(s * 0.34, s * 0.20, angleRad, vatB[0], vatB[1]), 'water', 1, 0);
    const loftOff = rotateTranslate([[0, -s * 0.18]], angleRad, cx, cy)[0]!;
    pushPart(rectPoly(s * 1.02, s * 0.34, angleRad, loftOff[0], loftOff[1]), 'main', 3, 2);
  } else if (kind === 'kiln') {
    // Pottery/brick/tile kilns: working yard + twin circular updraft kilns (or climbing dragon kiln) + drying shed
    pushPart(rectPoly(s * 1.14, s * 0.86, angleRad, cx, cy), 'plinth', 1, 0);
    if (style === 'east-asian') {
      const dragOff = rotateTranslate([[0, s * 0.18]], angleRad, cx, cy)[0]!;
      pushPart(rectPoly(s * 0.96, s * 0.24, angleRad, dragOff[0], dragOff[1]), 'main', 3, 3);
    } else {
      const kA = rotateTranslate([[-s * 0.22, s * 0.18]], angleRad, cx, cy)[0]!;
      const kB = rotateTranslate([[s * 0.22, s * 0.18]], angleRad, cx, cy)[0]!;
      pushPart(regularPoly(10, s * 0.19, angleRad, kA[0], kA[1]), 'dome', 3, 3);
      pushPart(regularPoly(10, s * 0.19, angleRad, kB[0], kB[1]), 'dome', 3, 3);
    }
    const shedOff = rotateTranslate([[0, -s * 0.20]], angleRad, cx, cy)[0]!;
    pushPart(rectPoly(s * 0.92, s * 0.28, angleRad, shedOff[0], shedOff[1]), 'wing', 2, 1);
  } else if (kind === 'bathhouse' || kind === 'waterworks') {
    pushPart(rectPoly(s * 1.05, s * 0.85, angleRad, cx, cy), 'main', 2, 1);
    pushPart(rectPoly(s * 0.55, s * 0.4, angleRad, cx, cy), 'water', 1, 0);
  } else if (kind === 'arcane-spire') {
    pushPart(regularPoly(8, s * 0.58, angleRad, cx, cy), 'plinth', 2, 1);
    pushPart(regularPoly(8, s * 0.3, angleRad, cx, cy), 'tower', 4, 3);
  } else if (style === 'subterranean-hold' && (kind === 'manufactory' || kind === 'armory' || kind === 'treasury')) {
    pushPart(rectPoly(s * 0.95, s * 0.72, angleRad, cx, cy), 'subterranean', 2, 2);
  } else if (style === 'sylvan-canopy' || style === 'living-flora') {
    // Octagonal canopy-deck hall / open-air bough market
    const useCourtyard = kind === 'caravanserai' || kind === 'market' || kind === 'university';
    const outer = regularPoly(8, s * 0.72, angleRad + Math.PI / 8, cx, cy);
    if (useCourtyard) {
      const inner = insetPoly(outer, 0.48, [cx, cy]);
      pushPart(outer, 'main', 2, 1, inner);
    } else {
      pushPart(outer, 'main', 2, 1);
      pushPart(regularPoly(8, s * 0.28, angleRad, cx, cy), 'dome', 3, 2);
    }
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

  const wardById = new Map(settlement.wards.map((w) => [w.id, w]));

  for (let i = 0; i < pending.length; i++) {
    const item = pending[i]!;
    const itemWard = wardById.get(item.wardId);
    const lmStyle = ctx.palimpsest.landmarkStyle(item.kind, itemWard);
    const lmSpec = ctx.palimpsest.landmarkStyleSpec(item.kind, itemWard);
    const lmStyleIndex = ctx.palimpsest.landmarkStyleIndex(item.kind, itemWard);
    const wardRing =
      wardPart.wardRingsById.get(item.wardId) ??
      wardPart.wardRingsById.values().next().value ??
      ctx.dryEnvelope;
    const wardCenter = polygonCentroid(wardRing);
    const s = scaleSizeMeters(item.scale, lmSpec.tileAnchor.footprintScaleMultiplier);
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
    } else if (item.kind === 'harbor' || item.kind === 'naval-yard') {
      // A harbor quay, boathouse, or naval yard belongs strictly on the waterfront (never inland in the
      // middle of town). Sample berths right along the real shoreline (waterward of the 16 m promenade
      // road) following shoreArc so curved coasts and riverbanks stay hugging the water's edge.
      if (ctx.harborWaterfront) {
        const wf = ctx.harborWaterfront;
        const arc = wf.shoreArc;
        const sampleShoreBerths = (): Array<{ p: Pt; ang: number; nx: number; ny: number }> => {
          const out: Array<{ p: Pt; ang: number; nx: number; ny: number }> = [];
          const orient = (rawAng: number, nx: number, ny: number): number => {
            const wDir = rotateTranslate([[0, 1]], rawAng, 0, 0)[0]!;
            return wDir[0] * nx + wDir[1] * ny < 0 ? rawAng + Math.PI : rawAng;
          };
          // 1. Primary berths along the tangent at anchorPoint (closest to harbor center first)
          const tx0 = -wf.waterNormal[1];
          const ty0 = wf.waterNormal[0];
          const ang0 = orient(wf.tangentAngleRad, wf.waterNormal[0], wf.waterNormal[1]);
          const step = Math.min(60, Math.max(22, s * 1.1));
          const offsets = [0, 0.5, -0.5, 1, -1, 1.5, -1.5, 2, -2, 3, -3];
          for (const k of offsets) {
            const off = k * step;
            out.push({
              p: [wf.anchorPoint[0] + tx0 * off, wf.anchorPoint[1] + ty0 * off],
              ang: ang0,
              nx: wf.waterNormal[0],
              ny: wf.waterNormal[1],
            });
          }
          // 2. Follow the actual curved shoreline segments of shoreArc
          for (let ai = 0; ai + 1 < arc.length; ai++) {
            const a = arc[ai]!;
            const b = arc[ai + 1]!;
            const dx = b[0] - a[0];
            const dy = b[1] - a[1];
            const segL = Math.hypot(dx, dy);
            if (segL < 8) continue;
            let nx = -dy / segL;
            let ny = dx / segL;
            if (nx * wf.waterNormal[0] + ny * wf.waterNormal[1] < 0) {
              nx = -nx;
              ny = -ny;
            }
            const segAng = orient(Math.atan2(-nx, ny), nx, ny);
            const steps = Math.max(1, Math.min(6, Math.ceil(segL / 35)));
            for (let k = 0; k <= steps; k++) {
              const t = k / steps;
              out.push({
                p: [a[0] + dx * t, a[1] + dy * t],
                ang: segAng,
                nx,
                ny,
              });
            }
          }
          return out;
        };
        const berths = sampleShoreBerths();
        const SMALLER_HARBOR: Record<InstitutionScale, InstitutionScale | null> = {
          monumental: 'major',
          major: 'standard',
          standard: 'minor',
          minor: null,
        };
        let found = false;
        const nudges = wf.isOcean ? [1, 3, -1, 5, -3] : [0, 2, -2, 4];
        for (let sc: InstitutionScale | null = item.scale; sc && !found; sc = SMALLER_HARBOR[sc]) {
          const scSize = scaleSizeMeters(sc, lmSpec.tileAnchor.footprintScaleMultiplier);
          for (const nudge of nudges) {
            for (const b of berths) {
              const px = b.p[0] + b.nx * nudge;
              const py = b.p[1] + b.ny * nudge;
              // Keep ocean harbor quays clear of river mouths and rail station footprints
              if (wf.isOcean && ctx.localRiverRuns.length > 0 && ctx.isInRiver(px, py, 14)) continue;
              if (onStationFootprint(ctx.station, px, py, scSize * 0.65)) continue;
              if (occupancy.overlaps(px, py, scSize * 0.45, 2)) continue;
              if (!clearOfStreets(item.kind, sc, px, py, b.ang, lmStyle, lmSpec)) continue;
              // Verify berth actually sits on the water's edge (waterward side near water, landward side dry)
              if (!ctx.isDry(px - b.nx * 6, py - b.ny * 6, 0)) continue;
              if (!ctx.isInWater(px + b.nx * 18, py + b.ny * 18, 0)) continue;
              pos = [px, py];
              angle = b.ang;
              item.scale = sc;
              found = true;
              break;
            }
            if (found) break;
          }
        }
      } else if (ctx.shorelinePoints.length > 0) {
        const sp = ctx.shorelinePoints[i % ctx.shorelinePoints.length]!;
        const wx = Math.cos(ctx.waterBearingRad ?? Math.atan2(sp[1] - center[1], sp[0] - center[0]));
        const wy = Math.sin(ctx.waterBearingRad ?? Math.atan2(sp[1] - center[1], sp[0] - center[0]));
        const candAng = Math.atan2(-wx, wy);
        if (clearOfStreets(item.kind, item.scale, sp[0], sp[1], candAng, lmStyle, lmSpec)) {
          pos = sp;
          angle = candAng;
        }
      }
      // Never place a harbor quay or naval yard inland away from water.
      if (!pos) continue;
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

      // Functional support landmarks prefer street anchors tightly clustered near their parent hub:
      // - Warehouses & customs-houses -> harbor, rail station, or market
      // - Granaries -> mill first (dry inland grain chain), else market (never damp ocean harbor)
      // - Bakeries -> granary first, else market (forming a dry inland Mill -> Granary -> Bakery cluster)
      // - General stores & jewelers -> market
      const preferredHubPoints: Pt[] = [];
      if (item.kind === 'warehouse' || item.kind === 'customs-house') {
        for (const lm of landmarks) {
          if (lm.kind === 'harbor' || lm.kind === 'rail-station' || lm.kind === 'market') {
            preferredHubPoints.push(lm.centroid);
          }
        }
      } else if (item.kind === 'granary') {
        for (const lm of landmarks) {
          if (lm.kind === 'mill') preferredHubPoints.push(lm.centroid);
        }
        if (preferredHubPoints.length === 0) {
          for (const lm of landmarks) {
            if (lm.kind === 'market') preferredHubPoints.push(lm.centroid);
          }
        }
      } else if (item.kind === 'bakery') {
        for (const lm of landmarks) {
          if (lm.kind === 'granary') preferredHubPoints.push(lm.centroid);
        }
        if (preferredHubPoints.length === 0) {
          for (const lm of landmarks) {
            if (lm.kind === 'market' || lm.kind === 'mill') preferredHubPoints.push(lm.centroid);
          }
        }
      } else if (item.kind === 'general-store' || item.kind === 'jeweler') {
        for (const lm of landmarks) {
          if (lm.kind === 'market') preferredHubPoints.push(lm.centroid);
        }
      }

      // Dry grain- and paper-handling landmarks stay inland away from damp ocean salt air.
      const avoidOceanAir =
        item.kind === 'mill' ||
        item.kind === 'paper-mill' ||
        item.kind === 'granary' ||
        item.kind === 'bakery';
      const preferRiverBank =
        (item.kind === 'mill' || item.kind === 'paper-mill') && ctx.localRiverRuns.length > 0;

      // First try freshwater riverbanks (for watermills), then street segments closest to a parent
      // functional hub, then inside the institution's assigned ward (so Artisans Quarter, Temple Precinct,
      // Collegiate Precinct, and Trades & Market Ward contain their own landmarks), then city-wide streets.
      const preferAssignedWard =
        wardRing.length >= 3 &&
        (itemWard?.landUse === 'artisanal' ||
          itemWard?.landUse === 'industrial' ||
          itemWard?.landUse === 'academic' ||
          itemWard?.landUse === 'sacred' ||
          itemWard?.landUse === 'commercial' ||
          itemWard?.landUse === 'maritime');
      const minDistToHub = (x: number, y: number): number => {
        let best = Infinity;
        for (const hp of preferredHubPoints) {
          const d = Math.hypot(x - hp[0], y - hp[1]);
          if (d < best) best = d;
        }
        return best;
      };
      const besideStreet = (scale: InstitutionScale): { pos: Pt; angle: number } | null => {
        const rad = scaleSizeMeters(scale, lmSpec.tileAnchor.footprintScaleMultiplier) * 0.72;
        const pools =
          (item.scale === 'monumental' || item.scale === 'major') && mainStreetAnchors.length > 0
            ? [mainStreetAnchors, streetAnchors]
            : [streetAnchors];
        const passes: Array<'river' | 'hub' | 'ward' | 'any-dry' | 'any'> = [];
        if (preferRiverBank) passes.push('river');
        if (preferredHubPoints.length > 0) passes.push('hub');
        if (preferAssignedWard) passes.push('ward');
        if (avoidOceanAir) passes.push('any-dry');
        passes.push('any');
        for (const mode of passes) {
          const enforceOceanMargin = avoidOceanAir && mode !== 'any';
          for (const pool of pools) {
            let candidates = pool;
            if (mode === 'river') {
              candidates = pool
                .filter((a) => distToFreshwaterRiverBank(a.pos[0], a.pos[1]) <= 145)
                .sort(
                  (a, b) =>
                    distToFreshwaterRiverBank(a.pos[0], a.pos[1]) -
                    distToFreshwaterRiverBank(b.pos[0], b.pos[1]),
                );
            } else if (mode === 'hub') {
              candidates = pool
                .filter((a) => minDistToHub(a.pos[0], a.pos[1]) <= 210)
                .sort(
                  (a, b) =>
                    minDistToHub(a.pos[0], a.pos[1]) - minDistToHub(b.pos[0], b.pos[1]),
                );
            }
            let checkedAnchors = 0;
            const scanLimit = mode === 'any' || mode === 'any-dry' ? 36 : candidates.length;
            const tryBothSides = mode === 'river' || mode === 'hub';
            for (let sa = 0; sa < candidates.length && checkedAnchors < scanLimit; sa++) {
              const cand =
                mode === 'river' || mode === 'hub'
                  ? candidates[sa]!
                  : candidates[(sa + i * 3) % candidates.length]!;
              if (
                (mode === 'any' || mode === 'any-dry') &&
                (cand.distFromCenter < minR || cand.distFromCenter > maxR)
              )
                continue;
              if (mode === 'ward' && !pointInPoly(cand.pos[0], cand.pos[1], wardRing)) continue;
              checkedAnchors++;
              const firstSide = sa % 2 === 0 ? 1 : -1;
              const sides = tryBothSides ? [firstSide, -firstSide] : [firstSide];
              const off = Math.max(rad + 10, reachOf(item.kind, scale, lmStyle, lmSpec) + cand.halfW + LANDMARK_STREET_MARGIN_M + 0.5);
              for (const side of sides) {
                const cx = cand.pos[0] - Math.sin(cand.angleRad) * off * side;
                const cy = cand.pos[1] + Math.cos(cand.angleRad) * off * side;
                if (mode === 'ward' && !pointInPoly(cx, cy, wardRing)) continue;
                if (enforceOceanMargin && isNearOceanHarbor(cx, cy, 190)) continue;
                if (!clearOfStreets(item.kind, scale, cx, cy, cand.angleRad, lmStyle, lmSpec)) continue;
                if (ctx.isInWater(cx, cy, rad * 0.45)) continue;
                if (!ctx.isInsideEnvelope(cx, cy)) continue;
                if (occupancy.overlaps(cx, cy, rad, 6)) continue;
                if (isBlockedSpot(cx, cy, rad)) continue;
                return { pos: [cx, cy], angle: cand.angleRad };
              }
            }
          }
        }
        return null;
      };
      const first = besideStreet(item.scale);
      if (first) {
        pos = first.pos;
        angle = first.angle;
      }

      if (!pos) {
        const anchor: Pt = isCore ? center : wardCenter;
        for (let attempt = 0; attempt < 28; attempt++) {
          const a = primaryAxisRad + ((attempt + i * 5) / 28) * Math.PI * 2 + rng.range(-0.12, 0.12);
          const r = minR * (isCore ? 1.0 : 0.45) + (attempt / 28) * (maxR - minR) * 0.75;
          const cx = anchor[0] + Math.cos(a) * r;
          const cy = anchor[1] + Math.sin(a) * r;
          if (!clearOfStreets(item.kind, item.scale, cx, cy, angle, lmStyle, lmSpec)) continue;
          if (ctx.isInWater(cx, cy, radius * 0.45)) continue;
          if (!ctx.isInsideEnvelope(cx, cy)) continue;
          if (attempt < 14 && !pointInPoly(cx, cy, wardRing)) continue;
          if (occupancy.overlaps(cx, cy, radius, 6)) continue;
          if (isBlockedSpot(cx, cy, radius)) continue;
          pos = [cx, cy];
          break;
        }
      }

      // A landmark too large for the blocks there is built a size smaller (a Victorian institution
      // fitted the block it was given) before it is sent further out.
      const SMALLER: Record<InstitutionScale, InstitutionScale | null> = { monumental: 'major', major: 'standard', standard: 'minor', minor: null };
      for (let sc = SMALLER[item.scale]; !pos && sc; sc = SMALLER[sc]) {
        const got = besideStreet(sc);
        if (got) {
          pos = got.pos;
          angle = got.angle;
          item.scale = sc;
        }
      }

      if (!pos) {
        for (let attempt = 0; attempt < 20; attempt++) {
          const a = rng.range(0, Math.PI * 2);
          const r = rng.range(wardPart.plazaRadiusM + 18, baseRadiusM * 0.58);
          const cx = center[0] + Math.cos(a) * r;
          const cy = center[1] + Math.sin(a) * r;
          if (!clearOfStreets(item.kind, item.scale, cx, cy, angle, lmStyle, lmSpec)) continue;
          if (ctx.isInWater(cx, cy, radius * 0.4)) continue;
          if (occupancy.overlaps(cx, cy, radius * 0.75, 2)) continue;
          if (isBlockedSpot(cx, cy, radius * 0.8)) continue;
          pos = [cx, cy];
          break;
        }
      }
      if (!pos) {
        // Last: rings out from the town's centre to its edge, any dry spot clear of the rail and of
        // every street (a landmark never stands on a street).
        const ringStep = Math.max(12, radius);
        search: for (let r = ringStep; r <= baseRadiusM; r += ringStep) {
          const n = Math.max(8, Math.ceil((2 * Math.PI * r) / ringStep));
          for (let k = 0; k < n; k++) {
            const a = primaryAxisRad + (k / n) * Math.PI * 2;
            const cx = center[0] + Math.cos(a) * r;
            const cy = center[1] + Math.sin(a) * r;
            if (!clearOfStreets(item.kind, item.scale, cx, cy, angle, lmStyle, lmSpec)) continue;
            if (ctx.isInWater(cx, cy, radius * 0.45)) continue;
            if (!ctx.isInsideEnvelope(cx, cy)) continue;
            if (isBlockedSpot(cx, cy, radius * 0.6)) continue;
            pos = [cx, cy];
            break search;
          }
        }
      }
      // Nowhere in the town clear of its streets: the landmark is not drawn.
      if (!pos) continue;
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
      streetIndex,
      lmStyle,
      lmSpec,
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

    const localizedLabel = resolveInstitutionLabel(item.kind, lmStyle, item.scale);
    const minZoom = 10;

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
      styleIndex: lmStyleIndex,
    });
  }

  // Reoccupied ruins: place 2-3 inspectable ancient precursor ruin monuments (broken sanctum /
  // ruined watchtower / crumbling colonnade) right in the inner-to-mid town with breached silhouettes
  // and z15 micro-labels so the ruin heritage is unmistakable on the map.
  if (
    ctx.palimpsest.layeringMode === 'reoccupied-ruin' &&
    ctx.palimpsest.substrateStyle !== undefined &&
    ctx.palimpsest.substrateStyleIndex !== undefined
  ) {
    const ruinStyleIndex = ctx.palimpsest.substrateStyleIndex;
    const ruinCount = scaleBand === 'village' ? 2 : 3;
    const ruinLabels = ['Ruined Sanctuary', 'Ancient Watchtower', 'Crumbling Colonnade'] as const;
    const primaryWardId = settlement.wards[0]?.id ?? 'ward-0';

    for (let ri = 0; ri < ruinCount; ri++) {
      const s = ri === 0 ? (scaleBand === 'village' ? 24 : 34) : scaleBand === 'village' ? 20 : 26;
      const rad = s * 0.76;
      let pos: Pt | null = null;
      const ang = primaryAxisRad + ri * 0.95;

      // Place primary ruins prominently inside the inner-to-mid urban core (visible immediately at z15)
      const minR = Math.max(wardPart.plazaRadiusM + rad + 10, baseRadiusM * (ri === 0 ? 0.16 : 0.24));
      const maxR = Math.max(minR + 55, baseRadiusM * (ri === 0 ? 0.42 : 0.56));
      for (let attempt = 0; attempt < 42; attempt++) {
        const a = primaryAxisRad + ri * 2.1 + (attempt / 42) * Math.PI * 2;
        const r = minR + ((attempt % 7) / 7) * (maxR - minR);
        const rx = center[0] + Math.cos(a) * r;
        const ry = center[1] + Math.sin(a) * r;
        if (!ctx.isInsideEnvelope(rx, ry)) continue;
        if (ctx.isInWater(rx, ry, rad * 0.5)) continue;
        if (occupancy.overlaps(rx, ry, rad, 5)) continue;
        if (isBlockedSpot(rx, ry, rad)) continue;
        const testOuter =
          ri === 0
            ? rectPoly(s * 1.32, s * 1.04, ang, rx, ry)
            : ri === 1
              ? regularPoly(10, s * 0.78, ang, rx, ry)
              : rectPoly(s * 1.28, s * 0.66, ang, rx, ry);
        if (!streetIndex.clear([testOuter], LANDMARK_STREET_MARGIN_M)) continue;
        pos = [rx, ry];
        break;
      }
      if (!pos) continue;

      occupancy.insert(pos[0], pos[1], rad);
      const parts: CityLandmarkPart[] = [];
      const pushRuinPart = (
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

      const atLocal = (lx: number, ly: number): Pt =>
        rotateTranslate([[lx, ly]], ang, pos![0], pos![1])[0]!;

      if (ri === 0) {
        // Breached ancient sanctuary: pale stone rubble plinth + two opposing broken wall-wings with a wide breach + corner tower + fallen pillars
        pushRuinPart(rectPoly(s * 1.30, s * 1.02, ang, pos[0], pos[1]), 'precinct', 1, 0);
        const westWing = atLocal(-s * 0.36, 0);
        pushRuinPart(rectPoly(s * 0.24, s * 0.78, ang, westWing[0], westWing[1]), 'main', 2, 2);
        const northWing = atLocal(s * 0.08, s * 0.30);
        pushRuinPart(rectPoly(s * 0.72, s * 0.22, ang, northWing[0], northWing[1]), 'main', 2, 2);
        const stub = atLocal(s * 0.36, -s * 0.24);
        pushRuinPart(regularPoly(8, s * 0.22, ang, stub[0], stub[1]), 'tower', 3, 3);
        const pillar = atLocal(-s * 0.02, -s * 0.24);
        pushRuinPart(rectPoly(s * 0.16, s * 0.16, ang + 0.3, pillar[0], pillar[1]), 'main', 2, 2);
      } else if (ri === 1) {
        // Shattered watchtower: weathered circular plinth + breached outer bastion arc + remnant keep core
        pushRuinPart(regularPoly(10, s * 0.74, ang, pos[0], pos[1]), 'precinct', 1, 0);
        const keep = atLocal(-s * 0.16, s * 0.10);
        pushRuinPart(regularPoly(8, s * 0.34, ang, keep[0], keep[1]), 'tower', 3, 3);
        const wallStub = atLocal(s * 0.30, -s * 0.18);
        pushRuinPart(rectPoly(s * 0.42, s * 0.18, ang + 0.65, wallStub[0], wallStub[1]), 'main', 2, 2);
      } else {
        // Crumbling colonnade: plinth + row of 3 surviving stone pillar blocks
        pushRuinPart(rectPoly(s * 1.24, s * 0.62, ang, pos[0], pos[1]), 'precinct', 1, 0);
        for (const ox of [-s * 0.38, 0, s * 0.38]) {
          const p = atLocal(ox, s * 0.04);
          pushRuinPart(rectPoly(s * 0.18, s * 0.24, ang, p[0], p[1]), 'tower', 3, 3);
        }
      }

      if (parts.length === 0) continue;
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

      landmarks.push({
        id: lmSeq++,
        institutionId: `ruin-${ri + 1}`,
        wardId: primaryWardId,
        kind: ri === 0 ? 'temple' : 'citadel',
        localizedLabel: ruinLabels[ri % ruinLabels.length]!,
        scale: ri < 2 ? 'major' : 'standard',
        parts,
        centroid: pos,
        boundsMeters: [minX, minY, maxX, maxY],
        minZoom: 10,
        styleIndex: ruinStyleIndex,
        ruined: true,
      });
    }
  }

  return landmarks;
}
