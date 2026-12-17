import { type Route, VICTORIAN_RAIL_PARAMS } from '@fantasy-maps/core';
import { flatCoordsToLine, type Point2D } from './group-rings-into-polygons.js';

/** Grid cell of the drawn-track index, degrees (about 110 m of latitude). */
const CELL_DEG = 1e-3;

/** A drawn segment of an earlier route: its ends and the route it belongs to. */
interface TrackSeg {
  a: Point2D;
  b: Point2D;
  routeId: number;
}

/** Each rail route's points moved onto earlier routes' track where they run on it, and which points were moved. */
export interface RailTrackSnap {
  pts: Map<number, Point2D[]>;
  onOther: Map<number, Uint8Array>;
  /** Where a route point (by its exact position) is drawn: on the track it runs on, or where it is. */
  onTrack: (p: Point2D) => Point2D;
}

const cellKey = (cx: number, cy: number): number => (cx + 400_000) * 1_000_000 + (cy + 200_000);

/** Nearest point to `p` on segment a–b and its distance, in metres at `mPerDegLon` x `mPerDegLat`. */
function nearestOnSeg(p: Point2D, s: TrackSeg, mPerDegLon: number, mPerDegLat: number): { q: Point2D; dM: number } {
  const dx = (s.b[0] - s.a[0]) * mPerDegLon;
  const dy = (s.b[1] - s.a[1]) * mPerDegLat;
  const px = (p[0] - s.a[0]) * mPerDegLon;
  const py = (p[1] - s.a[1]) * mPerDegLat;
  const l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, (px * dx + py * dy) / l2)) : 0;
  const q: Point2D = t === 0 ? s.a : t === 1 ? s.b : [s.a[0] + (s.b[0] - s.a[0]) * t, s.a[1] + (s.b[1] - s.a[1]) * t];
  return { q, dM: Math.hypot(px - dx * t, py - dy * t) };
}

/** A grid of drawn track segments, queried for the nearest one of another route within `tolM`. */
class TrackIndex {
  private cells = new Map<number, TrackSeg[]>();
  constructor(private readonly mPerDegLat: number) {}

  /** Files `seg` under every cell its line passes through (queries search the cells round a point). */
  add(seg: TrackSeg): void {
    const steps = Math.max(1, Math.ceil(Math.hypot(seg.b[0] - seg.a[0], seg.b[1] - seg.a[1]) / (CELL_DEG / 2)));
    let last = NaN;
    for (let k = 0; k <= steps; k++) {
      const t = k / steps;
      const key = cellKey(
        Math.floor((seg.a[0] + (seg.b[0] - seg.a[0]) * t) / CELL_DEG),
        Math.floor((seg.a[1] + (seg.b[1] - seg.a[1]) * t) / CELL_DEG),
      );
      if (key === last) continue;
      last = key;
      const list = this.cells.get(key);
      if (!list) this.cells.set(key, [seg]);
      else if (list[list.length - 1] !== seg) list.push(seg);
    }
  }

  nearestOther(p: Point2D, routeId: number, tolM: number): Point2D | null {
    const mPerDegLon = Math.max(1e-3, this.mPerDegLat * Math.cos((p[1] * Math.PI) / 180));
    const cx = Math.floor(p[0] / CELL_DEG);
    const cy = Math.floor(p[1] / CELL_DEG);
    let best: Point2D | null = null;
    let bestM = tolM;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (const s of this.cells.get(cellKey(cx + dx, cy + dy)) ?? []) {
          if (s.routeId === routeId) continue;
          const { q, dM } = nearestOnSeg(p, s, mPerDegLon, this.mPerDegLat);
          if (dM <= bestM) {
            bestM = dM;
            best = q;
          }
        }
      }
    }
    return best;
  }
}

/**
 * Two running lines are never nearer than the track spacing, so a route's point within half of it
 * of a route drawn earlier is on that route's track: it is moved onto it (the nearest point of that
 * track), and the route runs on that track until it leaves it. Routes are taken in drawing order;
 * the track and the train services drawn along it read the same moved points.
 */
export function snapRailRoutesToTrack(routes: readonly Route[], mPerDegLat: number): RailTrackSnap {
  const tolM = VICTORIAN_RAIL_PARAMS.trackSpacingM / 2;
  const index = new TrackIndex(mPerDegLat);
  const pts = new Map<number, Point2D[]>();
  const onOther = new Map<number, Uint8Array>();
  const byRaw = new Map<string, Point2D>();
  for (const r of routes) {
    const raw = flatCoordsToLine(r.coordinates);
    const moved = new Uint8Array(raw.length);
    const out = raw.map((p, i) => {
      const q = index.nearestOther(p, r.id, tolM);
      if (!q) return p;
      moved[i] = 1;
      return q;
    });
    for (let i = 0; i < raw.length; i++) {
      const key = `${raw[i]![0]},${raw[i]![1]}`;
      if (!byRaw.has(key)) byRaw.set(key, out[i]!);
    }
    for (let i = 0; i + 1 < out.length; i++) index.add({ a: out[i]!, b: out[i + 1]!, routeId: r.id });
    pts.set(r.id, out);
    onOther.set(r.id, moved);
  }
  return { pts, onOther, onTrack: (p) => byRaw.get(`${p[0]},${p[1]}`) ?? p };
}
