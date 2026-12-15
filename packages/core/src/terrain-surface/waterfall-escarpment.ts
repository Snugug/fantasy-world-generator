import type { WorldState } from '../world-state.js';
import {
  buildWorldEscarpmentList,
  ESCARPMENT_PROFILE_INTERVALS,
  type WaterfallEscarpmentRecord,
} from './build-waterfall-escarpment-records.js';
import { type GroundField, smoothstep01 } from './compute-cell-elevation-gradients.js';

export type { WaterfallEscarpmentRecord } from './build-waterfall-escarpment-records.js';

/** Maximum radial influence of a sub-cell waterfall escarpment gorge in meters. */
export const WATERFALL_ESCARPMENT_RADIUS_M = 1_500;

const escarpmentByStateCache = new WeakMap<WorldState, WaterfallEscarpmentRecord[]>();
const escarpmentByFieldCache = new WeakMap<GroundField, WaterfallEscarpmentRecord[]>();

/** Returns cached precomputed pure-incision escarpment records for every waterfall in `state`. */
export function getWorldWaterfallEscarpments(
  state: WorldState,
  ground?: GroundField,
): readonly WaterfallEscarpmentRecord[] {
  if (ground) {
    let list = escarpmentByFieldCache.get(ground);
    if (!list) {
      list = buildWorldEscarpmentList(state, ground);
      escarpmentByFieldCache.set(ground, list);
    }
    return list;
  }
  let list = escarpmentByStateCache.get(state);
  if (!list) {
    list = buildWorldEscarpmentList(state);
    escarpmentByStateCache.set(state, list);
  }
  return list;
}

/** Filters world waterfall escarpments whose bounding box overlaps a tile's geographic extent. */
export function collectTileWaterfallEscarpments(
  state: WorldState,
  minLon: number,
  maxLon: number,
  minLat: number,
  maxLat: number,
  ground?: GroundField,
): WaterfallEscarpmentRecord[] {
  const all = getWorldWaterfallEscarpments(state, ground);
  if (all.length === 0) return [];
  const hits: WaterfallEscarpmentRecord[] = [];
  for (let i = 0; i < all.length; i++) {
    const rec = all[i]!;
    if (
      rec.active &&
      rec.maxLon >= minLon &&
      rec.minLon <= maxLon &&
      rec.maxLat >= minLat &&
      rec.minLat <= maxLat
    ) {
      hits.push(rec);
    }
  }
  return hits;
}

/**
 * Evaluates the deterministic $C^1$ continuous pure-incision downstream knickpoint gorge offset
 * (in meters, strictly `<= 0` everywhere) around nearby waterfalls at `(lon, lat)`.
 * Leaves upstream terrain (`s <= -cliffHalfLenM`) 100% untouched (zero dipole mound) and confines
 * downward gorge carving to the river gorge scale (`|t| < latHalfW <= 220 m`) while keeping the
 * carved centerline strictly monotonically non-increasing into the downstream valley floor.
 */
export function evaluateWaterfallEscarpmentDelta(
  escarpments: readonly WaterfallEscarpmentRecord[],
  lon: number,
  lat: number,
): number {
  let delta = 0;
  for (let i = 0; i < escarpments.length; i++) {
    const e = escarpments[i]!;
    if (!e.active || lon < e.minLon || lon > e.maxLon || lat < e.minLat || lat > e.maxLat) continue;
    const dx = (lon - e.lon) * e.mPerDegLon;
    const dy = (lat - e.lat) * e.mPerDegLat;

    // Project into flow-aligned coordinates: s > 0 downstream, t lateral across the gorge.
    // Upstream (s <= -cliffHalfLenM) is strictly untouched (delta = 0).
    const s = dx * e.fx + dy * e.fy;
    if (s <= -e.cliffHalfLenM || s >= e.longEnvM) continue;
    const t = dx * e.px + dy * e.py;
    const absT = Math.abs(t);
    if (absT >= e.latHalfW) continue;

    const u = (s + e.cliffHalfLenM) / e.spanM;
    const oneMinusU = 1 - u;
    const u2 = u * u;
    const u4 = u2 * u2;
    const u12 = u4 * u4 * u4;
    const m2 = oneMinusU * oneMinusU;
    const m4 = m2 * m2;
    const m12 = m4 * m4 * m4;

    const latNorm = absT / e.latHalfW;
    const latFade = 1 - smoothstep01(latNorm);
    // Subtle concave horseshoe setback toward the gorge walls (>= 0 so upstream remains strictly untouched).
    const uStart = (e.lipCurveM * latNorm * latNorm) / e.spanM;
    const stepT = smoothstep01((u - uStart) / e.uCliff);
    const midT = smoothstep01(u);

    const hTarget =
      e.hLip -
      e.aTail * u -
      e.aUp * (1 - m12) -
      e.aDown * u12 -
      e.aMid * midT -
      e.aCliff * stepT;

    const uIdx = u * ESCARPMENT_PROFILE_INTERVALS;
    const k = uIdx >= ESCARPMENT_PROFILE_INTERVALS ? ESCARPMENT_PROFILE_INTERVALS - 1 : uIdx < 0 ? 0 : uIdx | 0;
    const frac = uIdx - k;
    const baseRef = e.baseProfile[k]! + (e.baseProfile[k + 1]! - e.baseProfile[k]!) * frac;

    const incision = hTarget - baseRef;
    if (incision < 0) {
      delta += incision * latFade;
    }
  }
  return delta;
}

/** Applies local pure-incision waterfall gorge relief while keeping dry land above sea level. */
export function applyWaterfallEscarpmentElevation(
  baseElev: number,
  escarpments: readonly WaterfallEscarpmentRecord[],
  lon: number,
  lat: number,
): number {
  if (escarpments.length === 0 || baseElev < 0) return baseElev;
  const delta = evaluateWaterfallEscarpmentDelta(escarpments, lon, lat);
  if (delta === 0) return baseElev;
  const adjusted = baseElev + delta;
  return baseElev >= 0.5 ? Math.max(0.5, adjusted) : adjusted;
}
