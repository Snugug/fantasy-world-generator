import {
  type CityLocalRiverGuard,
  classifyPointInRiver,
  type LocalRiverPolygon,
  type LocalRiverSegment,
} from './city-local-river-index.js';
import { distSqPointToSegment, pointInFlatPoly, segSegDistSq } from './local-poly-geom.js';

export const MIN_BRIDGE_WET_SPAN_M = 6;

function segmentHitsRiverPoly(ax: number, ay: number, bx: number, by: number, p: LocalRiverPolygon, padM: number): boolean {
  const sMinX = (ax < bx ? ax : bx) - padM;
  const sMaxX = (ax > bx ? ax : bx) + padM;
  const sMinY = (ay < by ? ay : by) - padM;
  const sMaxY = (ay > by ? ay : by) + padM;
  if (p.maxX < sMinX || p.minX > sMaxX || p.maxY < sMinY || p.minY > sMaxY) return false;
  const pad2 = padM * padM;
  const n = p.outer.length >>> 1;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const ex0 = p.outer[j * 2]!;
    const ey0 = p.outer[j * 2 + 1]!;
    const ex1 = p.outer[i * 2]!;
    const ey1 = p.outer[i * 2 + 1]!;
    if ((ex0 > ex1 ? ex0 : ex1) < sMinX || (ex0 < ex1 ? ex0 : ex1) > sMaxX) continue;
    if ((ey0 > ey1 ? ey0 : ey1) < sMinY || (ey0 < ey1 ? ey0 : ey1) > sMaxY) continue;
    const d2 = segSegDistSq(ax, ay, bx, by, ex0, ey0, ex1, ey1);
    if (padM > 0 ? d2 < pad2 : d2 <= 1e-12) return true;
  }
  return pointInFlatPoly(bx, by, p.outer);
}

/** Collects all river IDs crossed or grazed by segment `(ax, ay) -> (bx, by)` within `padM`. */
export function findChordHitRiverIds(
  guard: CityLocalRiverGuard,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  padM: number,
): number[] {
  if (!guard.hasRivers) return [];
  const sMinX = (ax < bx ? ax : bx) - padM;
  const sMaxX = (ax > bx ? ax : bx) + padM;
  const sMinY = (ay < by ? ay : by) - padM;
  const sMaxY = (ay > by ? ay : by) + padM;
  if (guard.riverMaxX < sMinX || guard.riverMinX > sMaxX || guard.riverMaxY < sMinY || guard.riverMinY > sMaxY) return [];
  const hitIds: number[] = [];
  const addId = (id: number) => {
    if (!hitIds.includes(id)) hitIds.push(id);
  };
  for (let i = 0; i < guard.segments.length; i++) {
    const s = guard.segments[i]!;
    const r = s.halfW + padM;
    if (s.maxX + r < sMinX || s.minX - r > sMaxX || s.maxY + r < sMinY || s.minY - r > sMaxY) continue;
    if (segSegDistSq(ax, ay, bx, by, s.ax, s.ay, s.bx, s.by) < r * r) addId(s.riverId);
  }
  for (let i = 0; i < guard.polygons.length; i++) {
    const p = guard.polygons[i]!;
    if (hitIds.includes(p.riverId)) continue;
    if (segmentHitsRiverPoly(ax, ay, bx, by, p, padM)) addId(p.riverId);
  }
  return hitIds;
}

/** Returns true if segment `(ax, ay) -> (bx, by)` hits any river in `blockedIds` within `padM`. */
export function segmentHitsBlockedRivers(
  guard: CityLocalRiverGuard,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  padM: number,
  blockedIds: ReadonlyArray<number>,
): boolean {
  const sMinX = (ax < bx ? ax : bx) - padM;
  const sMaxX = (ax > bx ? ax : bx) + padM;
  const sMinY = (ay < by ? ay : by) - padM;
  const sMaxY = (ay > by ? ay : by) + padM;
  for (let i = 0; i < guard.segments.length; i++) {
    const s = guard.segments[i]!;
    if (!blockedIds.includes(s.riverId)) continue;
    const r = s.halfW + padM;
    if (s.maxX + r < sMinX || s.minX - r > sMaxX || s.maxY + r < sMinY || s.minY - r > sMaxY) continue;
    if (segSegDistSq(ax, ay, bx, by, s.ax, s.ay, s.bx, s.by) < r * r) return true;
  }
  for (let i = 0; i < guard.polygons.length; i++) {
    const p = guard.polygons[i]!;
    if (!blockedIds.includes(p.riverId)) continue;
    if (segmentHitsRiverPoly(ax, ay, bx, by, p, padM)) return true;
  }
  return false;
}

/**
 * Determines whether `pOrig` and `hub` lie on the SAME bank of `riverId`.
 * Uses exact half-open crossing parity of `O -> H` against the river's main stem, falling back
 * to a single consistent reference segment (closest to `mid(O, W)`) when a river mouth/source
 * terminates inside the city neighborhood (never two different segments across a meander bend).
 */
export function isSameBankAsHub(
  guard: CityLocalRiverGuard,
  oxM: number,
  oyM: number,
  wxM: number,
  wyM: number,
  hxM: number,
  hyM: number,
  riverId: number,
): boolean {
  const dxOH = hxM - oxM;
  const dyOH = hyM - oyM;
  const l2OH = dxOH * dxOH + dyOH * dyOH;
  if (l2OH < 1e-6) return true;
  const nOx = -dyOH;
  const nOy = dxOH;
  let crossCount = 0;
  let hasMainSeg = false;
  const midX = (oxM + wxM) * 0.5;
  const midY = (oyM + wyM) * 0.5;
  let refD2 = Infinity;
  let refSeg: LocalRiverSegment | null = null;

  for (let i = 0; i < guard.segments.length; i++) {
    const s = guard.segments[i]!;
    if (s.riverId !== riverId) continue;
    const d2Mid = distSqPointToSegment(midX, midY, s.ax, s.ay, s.bx, s.by);
    if (d2Mid < refD2) {
      refD2 = d2Mid;
      refSeg = s;
    }
    if (s.channelIdx !== 0) continue;
    hasMainSeg = true;
    const da = (s.ax - oxM) * nOx + (s.ay - oyM) * nOy;
    const db = (s.bx - oxM) * nOx + (s.by - oyM) * nOy;
    if ((da > 0) !== (db > 0)) {
      const u = da / (da - db);
      const ix = s.ax + u * (s.bx - s.ax);
      const iy = s.ay + u * (s.by - s.ay);
      const t = ((ix - oxM) * dxOH + (iy - oyM) * dyOH) / l2OH;
      if (t > 0 && t < 1) crossCount++;
    }
  }

  if (hasMainSeg) {
    if ((crossCount & 1) === 1) return false;
    if (crossCount >= 2) return true;
    const eps = guard.mainEndpoints.get(riverId);
    if (!eps || eps.length === 0) return true;
    const nearLim2 = (Math.sqrt(l2OH) * 0.65 + 150) ** 2;
    let endpointNear = false;
    for (let i = 0; i < eps.length; i++) {
      const ep = eps[i]!;
      if (distSqPointToSegment(ep[0], ep[1], oxM, oyM, hxM, hyM) < nearLim2) {
        endpointNear = true;
        break;
      }
    }
    if (!endpointNear) return true;
  }

  if (!refSeg) return false;
  const rdx = refSeg.bx - refSeg.ax;
  const rdy = refSeg.by - refSeg.ay;
  const sOrig = -(oxM - refSeg.ax) * rdy + (oyM - refSeg.ay) * rdx;
  const sHub = -(hxM - refSeg.ax) * rdy + (hyM - refSeg.ay) * rdx;
  if (Math.abs(sOrig) < 1e-4 || Math.abs(sHub) < 1e-4) return false;
  return (sOrig > 0) === (sHub > 0);
}

/**
 * Classifies whether segment `(axM, ayM) -> (bxM, byM)` in city-local meters crosses river/estuary water
 * with at least `MIN_BRIDGE_WET_SPAN_M` (6 m) wet span, returning exact entry/exit parameters in `[0, 1]`.
 */
export function classifySegmentCrossesRiverWater(
  guard: CityLocalRiverGuard,
  axM: number,
  ayM: number,
  bxM: number,
  byM: number,
): { crosses: boolean; wetLengthM: number; entryT: number; exitT: number } {
  if (!guard.hasRivers) return { crosses: false, wetLengthM: 0, entryT: -1, exitT: -1 };
  const dx = bxM - axM;
  const dy = byM - ayM;
  const len = Math.hypot(dx, dy);
  if (len < 1e-3) return { crosses: false, wetLengthM: 0, entryT: -1, exitT: -1 };
  const steps = Math.max(2, Math.min(256, Math.ceil(len / 2.5)));
  const wetAt = (t: number): boolean => classifyPointInRiver(guard, axM + dx * t, ayM + dy * t, 0).inWater;
  const bisect = (t0: number, t1: number, wet0: boolean): number => {
    let lo = t0;
    let hi = t1;
    for (let k = 0; k < 10; k++) {
      const m = (lo + hi) * 0.5;
      if (wetAt(m) === wet0) lo = m;
      else hi = m;
    }
    return (lo + hi) * 0.5;
  };
  let prevT = 0;
  let prevWet = wetAt(0);
  let curStart = prevWet ? 0 : -1;
  let wetLengthM = 0;
  let entryT = -1;
  let exitT = -1;
  for (let s = 1; s <= steps; s++) {
    const t = s / steps;
    const w = wetAt(t);
    if (w !== prevWet) {
      const crossT = bisect(prevT, t, prevWet);
      if (w) {
        curStart = crossT;
        if (entryT < 0) entryT = crossT;
      } else if (curStart >= 0) {
        wetLengthM += (crossT - curStart) * len;
        exitT = crossT;
        curStart = -1;
      }
    }
    prevT = t;
    prevWet = w;
  }
  if (curStart >= 0) {
    wetLengthM += (1 - curStart) * len;
    if (entryT < 0) entryT = curStart;
    exitT = 1;
  }
  return { crosses: wetLengthM >= MIN_BRIDGE_WET_SPAN_M, wetLengthM, entryT, exitT };
}
