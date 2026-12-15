import { CITY_METER_SCALE, type RealizedSettlementGeometry } from '@fantasy-maps/core';
import type { Pt2 } from './clip-polygon-to-rect.js';

export interface BufferStopGeom {
  /** Center of the dead-end track terminal in city-local meters. */
  center: Pt2;
  /** Two endpoints of the perpendicular 2.9 m bumper crossbar in city-local meters. */
  bar: readonly [Pt2, Pt2];
}

const BUFFER_HALF_SPAN_M = 1.45;
const CONNECT_TOL_SQ_M = 1.35 * 1.35;
const THROAT_TOL_SQ_M = 3.8 * 3.8;
const bufferStopCache = new WeakMap<RealizedSettlementGeometry, ReadonlyArray<BufferStopGeom>>();

function pointToSegDistSq(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy;
  const t = l2 > 1e-9 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2)) : 0;
  const qx = ax + dx * t;
  const qy = ay + dy * t;
  return (px - qx) * (px - qx) + (py - qy) * (py - qy);
}

function isNearAnyAnchor(pt: Pt2, anchors: ReadonlyArray<Pt2>, tolSq: number): boolean {
  for (let i = 0; i < anchors.length; i++) {
    const a = anchors[i]!;
    const dx = pt[0] - a[0];
    const dy = pt[1] - a[1];
    if (dx * dx + dy * dy <= tolSq) return true;
  }
  return false;
}

/**
 * Finds every genuine dead-end railway terminal (bay platform, exchange/goods siding, headshunt,
 * reversing neck) by checking endpoint connectivity against all sibling tracks, station throat ends,
 * and turntable pits. Returns perpendicular 2.9 m buffer-stop crossbars in city-local meters.
 */
export function detectStationBufferStops(
  tracks: ReadonlyArray<ReadonlyArray<readonly [number, number]>>,
  throatAnchors: ReadonlyArray<Pt2>,
  turntablePits: ReadonlyArray<{ cx: number; cy: number; r: number }> = [],
): BufferStopGeom[] {
  const stops: BufferStopGeom[] = [];
  for (let ti = 0; ti < tracks.length; ti++) {
    const pts = tracks[ti]!;
    if (pts.length < 2) continue;
    const endpoints: ReadonlyArray<{ pt: Pt2; adj: Pt2 }> = [
      { pt: [pts[0]![0], pts[0]![1]], adj: [pts[1]![0], pts[1]![1]] },
      {
        pt: [pts[pts.length - 1]![0], pts[pts.length - 1]![1]],
        adj: [pts[pts.length - 2]![0], pts[pts.length - 2]![1]],
      },
    ];
    for (let ei = 0; ei < endpoints.length; ei++) {
      const { pt, adj } = endpoints[ei]!;
      if (isNearAnyAnchor(pt, throatAnchors, THROAT_TOL_SQ_M)) continue;
      let onTurntable = false;
      for (let pi = 0; pi < turntablePits.length; pi++) {
        const pit = turntablePits[pi]!;
        const d = Math.hypot(pt[0] - pit.cx, pt[1] - pit.cy);
        if (d <= pit.r + 2.0) {
          onTurntable = true;
          break;
        }
      }
      if (onTurntable) continue;

      let connected = false;
      for (let oi = 0; oi < tracks.length && !connected; oi++) {
        if (oi === ti) continue;
        const other = tracks[oi]!;
        for (let si = 0; si + 1 < other.length; si++) {
          const a = other[si]!;
          const b = other[si + 1]!;
          if (pointToSegDistSq(pt[0], pt[1], a[0], a[1], b[0], b[1]) <= CONNECT_TOL_SQ_M) {
            connected = true;
            break;
          }
        }
      }
      if (connected) continue;

      const dx = pt[0] - adj[0];
      const dy = pt[1] - adj[1];
      const len = Math.hypot(dx, dy);
      if (len < 1e-4) continue;
      const nx = -dy / len;
      const ny = dx / len;
      stops.push({
        center: pt,
        bar: [
          [pt[0] - nx * BUFFER_HALF_SPAN_M, pt[1] - ny * BUFFER_HALF_SPAN_M],
          [pt[0] + nx * BUFFER_HALF_SPAN_M, pt[1] + ny * BUFFER_HALF_SPAN_M],
        ],
      });
    }
  }
  return stops;
}

/** Cached dead-end buffer stops in city-local meters for a realized settlement geometry. */
export function getSettlementBufferStops(geom: RealizedSettlementGeometry): ReadonlyArray<BufferStopGeom> {
  const cached = bufferStopCache.get(geom);
  if (cached) return cached;

  const tracks: Pt2[][] = [];
  for (let i = 0; i < geom.streets.length; i++) {
    const st = geom.streets[i]!;
    if (st.railCrossing || st.railBridge) continue;
    if (!st.freight && st.tier !== 'rail-spur') continue;
    if (st.coords.length < 4) continue;
    const pts: Pt2[] = [];
    for (let k = 0; k + 1 < st.coords.length; k += 2) {
      pts.push([st.coords[k]! / CITY_METER_SCALE, st.coords[k + 1]! / CITY_METER_SCALE]);
    }
    if (pts.length >= 2) tracks.push(pts);
  }
  if (tracks.length === 0) {
    bufferStopCache.set(geom, []);
    return [];
  }

  const throatAnchors: Pt2[] = [];
  const hubs = geom.transitHubs;
  if (hubs?.railHubMeters && hubs.railThroatEndsM && hubs.railAxisRad !== undefined) {
    const [hx, hy] = hubs.railHubMeters;
    const ux = Math.cos(hubs.railAxisRad);
    const uy = Math.sin(hubs.railAxisRad);
    if (hubs.railThroatEndsM.a > 0) {
      throatAnchors.push([hx + ux * hubs.railThroatEndsM.a, hy + uy * hubs.railThroatEndsM.a]);
    }
    if (hubs.railThroatEndsM.b > 0) {
      throatAnchors.push([hx - ux * hubs.railThroatEndsM.b, hy - uy * hubs.railThroatEndsM.b]);
    }
  }

  const turntablePits: Array<{ cx: number; cy: number; r: number }> = [];
  for (let i = 0; i < geom.groundAreas.length; i++) {
    const g = geom.groundAreas[i]!;
    if (g.kind !== 'platform' || g.ring.length < 24) continue;
    let sx = 0;
    let sy = 0;
    const n = g.ring.length >> 1;
    for (let k = 0; k < n; k++) {
      sx += g.ring[k * 2]! / CITY_METER_SCALE;
      sy += g.ring[k * 2 + 1]! / CITY_METER_SCALE;
    }
    const cx = sx / n;
    const cy = sy / n;
    let maxR = 0;
    for (let k = 0; k < n; k++) {
      const r = Math.hypot(g.ring[k * 2]! / CITY_METER_SCALE - cx, g.ring[k * 2 + 1]! / CITY_METER_SCALE - cy);
      if (r > maxR) maxR = r;
    }
    if (maxR >= 6 && maxR <= 24) turntablePits.push({ cx, cy, r: maxR });
  }

  const stops = detectStationBufferStops(tracks, throatAnchors, turntablePits);
  bufferStopCache.set(geom, stops);
  return stops;
}
