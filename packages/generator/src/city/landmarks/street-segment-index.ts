// `PendingInstitution`, `landmarkPartRing`, `polygonSegmentDistance`, `StreetSegmentIndex`, `transitPrecinctRadiusM`, `scaleSizeMeters` and what goes with them.
import { selectStyleSignatureInstitutions } from '../../architectural-styles.js';
import { distPointToSegmentSq, pointInPoly, type Pt, ringBbox, segmentIntersection } from '../geom-helpers.js';
import type { CitySiteContext } from '../site-context.js';
import { type CityLandmarkPart, dequantizeCityMeters, type InstitutionKind, type InstitutionScale } from '@fantasy-maps/core';

export interface PendingInstitution {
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
export class StreetSegmentIndex {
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

export function scaleSizeMeters(scale: InstitutionScale, mult: number): number {
  const base = scale === 'monumental' ? 46 : scale === 'major' ? 34 : scale === 'standard' ? 24 : 16;
  return base * Math.max(0.75, Math.min(2.6, mult));
}
