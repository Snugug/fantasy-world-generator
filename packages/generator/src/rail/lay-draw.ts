// Draws a laid stretch as a smooth line.
import { haversineMeters } from '../det-geo.js';
import { detAcos, detCos, detSin } from '../det-math.js';
import { groundElevationAt } from '../terrain-ground.js';
import { findNearestCell } from '../voronoi-geom.js';
import {
  ARC_STEP_RAD,
  type Cand,
  type Chord,
  type LaidStretch,
  type LayRules,
  MAX_RADIUS_METERS,
  MIN_RADIUS_METERS,
  PLATFORM_METERS,
  turnAt,
} from './lay-rules.js';
import type { WorldState } from '@fantasy-maps/core';

/** Tightest radius of a drawn curve, m: each inner point's shorter piece over the angle it turns. */
function tightestRadius(planetRadius: number, pts: ReadonlyArray<[number, number]>): number {
  let best = Infinity;
  for (let k = 1; k + 1 < pts.length; k++) {
    const [x0, y0] = pts[k - 1]!;
    const [x1, y1] = pts[k]!;
    const [x2, y2] = pts[k + 1]!;
    const cosLat = detCos((y1 * Math.PI) / 180);
    const ax = (x1 - x0) * cosLat;
    const ay = y1 - y0;
    const bx = (x2 - x1) * cosLat;
    const by = y2 - y1;
    const la = Math.sqrt(ax * ax + ay * ay);
    const lb = Math.sqrt(bx * bx + by * by);
    if (la === 0 || lb === 0) continue;
    const turn = detAcos(Math.max(-1, Math.min(1, (ax * bx + ay * by) / (la * lb))));
    if (turn <= 1e-6) continue;
    const piece = Math.min(haversineMeters(x0, y0, x1, y1, planetRadius), haversineMeters(x1, y1, x2, y2, planetRadius));
    best = Math.min(best, piece / turn);
  }
  return best;
}

/** Inner points of the quadratic Bézier p0–ctrl–p2, placed so the heading turns at most ARC_STEP_RAD between them. */
function bezierByAngle(p0: [number, number], ctrl: [number, number], p2: [number, number]): Array<[number, number]> {
  const cosLat = detCos((ctrl[1] * Math.PI) / 180);
  const at = (t: number): [number, number] => {
    const u = 1 - t;
    return [u * u * p0[0] + 2 * u * t * ctrl[0] + t * t * p2[0], u * u * p0[1] + 2 * u * t * ctrl[1] + t * t * p2[1]];
  };
  const dirAt = (t: number): [number, number] => {
    const dx = (2 * (1 - t) * (ctrl[0] - p0[0]) + 2 * t * (p2[0] - ctrl[0])) * cosLat;
    const dy = 2 * (1 - t) * (ctrl[1] - p0[1]) + 2 * t * (p2[1] - ctrl[1]);
    const l = Math.sqrt(dx * dx + dy * dy);
    return l > 0 ? [dx / l, dy / l] : [0, 0];
  };
  const out: Array<[number, number]> = [];
  const FINE = 256;
  let last = dirAt(0);
  let prevT = 0;
  for (let k = 1; k < FINE; k++) {
    const t = k / FINE;
    const d = dirAt(t);
    const turn = detAcos(Math.max(-1, Math.min(1, d[0] * last[0] + d[1] * last[1])));
    // Emit the point half way (in angle) between the last kept tangent and here, once the step is full.
    if (turn >= ARC_STEP_RAD) {
      out.push(at((prevT + t) / 2));
      last = d;
      prevT = t;
    }
  }
  out.push(at((prevT + 1) / 2));
  return out;
}

/**
 * The drawn line: the laid points with each bend rounded on a curve no tighter than the minimum
 * radius, kept inside the two cells either side of the bend, clear of tunnel portals, and no higher
 * or steeper on the ground than the corner it replaces.
 */
export function drawLaid(
  state: WorldState,
  rules: LayRules,
  pts: ReadonlyArray<Cand>,
  chords: ReadonlyArray<Chord>,
  tunnelOn: ReadonlyArray<boolean>,
  cellOf: ReadonlyArray<number>,
  holds: boolean,
  throatStart: boolean,
  throatEnd: boolean,
  junctionEnds: { start?: boolean; end?: boolean; throatMeters?: number } = {},
): LaidStretch {
  const { mesh } = state;
  const R = state.meta.planetRadiusMeters;
  const out: number[] = [];
  const spans: Array<[number, number]> = [];
  let openTunnel = -1;
  /** Points closer than this to the one before are dropped (stored as float32, they would make false corners), degrees. */
  const MIN_STEP_DEG = 5 / ((Math.PI / 180) * R);
  const push = (lon: number, lat: number, keep = false): void => {
    const x = Math.fround(lon);
    const y = Math.fround(lat);
    const n = out.length;
    if (n >= 2) {
      const dx = (x - out[n - 2]!) * detCos((y * Math.PI) / 180);
      const dy = y - out[n - 1]!;
      if (Math.sqrt(dx * dx + dy * dy) < MIN_STEP_DEG) {
        // The station's own point is kept exactly; the one just before it gives way.
        if (keep && n >= 4) (out[n - 2] = x), (out[n - 1] = y);
        return;
      }
    }
    out.push(x, y);
  };
  const lerp = (a: Cand, b: Cand, t: number): [number, number] => [a.lon + (b.lon - a.lon) * t, a.lat + (b.lat - a.lat) * t];
  push(pts[0]!.lon, pts[0]!.lat);
  // The bend at each point (0 at the ends).
  const bend = pts.map((_, k) => (k === 0 || k === pts.length - 1 ? 0 : turnAt(pts[k - 1]!, pts[k]!, pts[k + 1]!)));
  const lastChord = chords.length - 1;
  /** Most of chord i a curve may take at either end (a station throat keeps its platform end straight). */
  const cap = (i: number): number =>
    (i === 0 && throatStart && junctionEnds.start) || (i === lastChord && throatEnd && junctionEnds.end)
      ? 1
      : (i === 0 && throatStart) || (i === lastChord && throatEnd)
        ? 1 - Math.min(PLATFORM_METERS / chords[i]!.lengthMeters, 1 / 3)
        : 0.95;
  /** Share of chord i the bend at its far end (point i + 1) may take. */
  const endShare = (i: number): number => {
    const a = bend[i]!;
    const b = bend[i + 1]!;
    return a + b > 0 ? Math.min(cap(i), b / (a + b)) : 0;
  };
  /** Share of chord i the bend at its near end (point i) may take. */
  const startShare = (i: number): number => {
    const a = bend[i]!;
    const b = bend[i + 1]!;
    return a + b > 0 ? Math.min(cap(i), a / (a + b)) : 0;
  };
  // Where each chord's drawn part starts (after the previous bend's curve), as a fraction of the chord.
  let startFrac = 0;
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    const ch = chords[i]!;
    // The bend at b (if any) shortens this chord's end.
    let endFrac = 1;
    let arc: Array<[number, number]> = [];
    let nextStart = 0;
    if (i + 2 < pts.length) {
      const c = pts[i + 2]!;
      const theta = turnAt(a, b, c);
      if (theta > (0.5 * Math.PI) / 180) {
        const next = chords[i + 1]!;
        const half = theta / 2;
        const tanHalf = detSin(half) / detCos(half);
        // Room for the curve on either chord: under half of it (all of a station throat, so a line
        // turning off a station's axis curves away from the platform end), and clear of a tunnel on it.
        // Each bend takes a share of the chords either side in proportion to its angle against the bend
        // at the chord's other end, so a sharp bend beside a gentle one sweeps round over most of the
        // chord rather than hooking in a corner (owner, 2026-11-21: Menbornborms–Suvarvarak).
        let roomA = endShare(i) * ch.lengthMeters;
        let roomB = startShare(i + 1) * next.lengthMeters;
        if (tunnelOn[i]) roomA = Math.min(roomA, (1 - ch.tunnelTo) * ch.lengthMeters * 0.9);
        if (tunnelOn[i + 1]) roomB = Math.min(roomB, next.tunnelFrom * next.lengthMeters * 0.9);
        let tA = Math.min(roomA, MAX_RADIUS_METERS * tanHalf);
        let tB = Math.min(roomB, MAX_RADIUS_METERS * tanHalf);
        /** The curve from tA before b to tB after it: a quadratic Bézier tangent to both chords, split by angle. */
        const curveFor = (ta0: number, tb0: number): { fa: number; fb: number; pts: Array<[number, number]> } => {
          // A lopsided curve is tight at its short end: the arms differ by at most 3 to 1.
          const ta = Math.min(ta0, 3 * tb0);
          const tb = Math.min(tb0, 3 * ta0);
          const fa = 1 - ta / ch.lengthMeters;
          const fb = tb / next.lengthMeters;
          return { fa, fb, pts: bezierByAngle(lerp(a, b, fa), [b.lon, b.lat], lerp(b, c, fb)) };
        };
        let chosen: { fa: number; fb: number; pts: Array<[number, number]> } | null = null;
        // Broadest first; inside the two cells either side of the bend, then (rather than a visible
        // corner) allowed to clip a neighbouring cell's corner.
        const tA0 = tA;
        const tB0 = tB;
        // A junction's throat runs beside the track it leaves, out of its own cell: the curve off its end
        // is held to the ground, not to the cells (or it is cut down to the tightest radius and hooks).
        const offJunction = (i === 0 && throatStart && !!junctionEnds.start) || (i + 1 === lastChord && throatEnd && !!junctionEnds.end);
        for (let tries = offJunction ? 5 : 0; tries < 10 && Math.min(tA, tB) / tanHalf >= MIN_RADIUS_METERS; tries++, tA /= 2, tB /= 2) {
          if (tries === 5) (tA = tA0), (tB = tB0);
          const strict = tries < 5;
          const cand = curveFor(tA, tB);
          // Inside the two cells either side of the bend.
          let inside = true;
          for (const [lon, lat] of strict ? cand.pts : []) {
            const cell = findNearestCell(mesh, lon, lat, cellOf[i + 1]!);
            if (cell !== cellOf[i]! && cell !== cellOf[i + 1]!) {
              inside = false;
              break;
            }
          }
          if (!inside) continue;
          if (tightestRadius(R, [lerp(a, b, cand.fa), ...cand.pts, lerp(b, c, cand.fb)]) < MIN_RADIUS_METERS) continue;
          // The curve keeps to the ground of the corner it cuts: no higher than it beyond the earthworks, and no steeper than track may climb.
          const p0 = lerp(a, b, cand.fa);
          const p2 = lerp(b, c, cand.fb);
          const curve: Array<[number, number]> = [p0, ...cand.pts, p2];
          let cornerHi = -Infinity;
          for (const [x0, y0, x1, y1] of [
            [p0[0], p0[1], b.lon, b.lat],
            [b.lon, b.lat, p2[0], p2[1]],
          ] as const) {
            for (let s = 0; s <= 4; s++) cornerHi = Math.max(cornerHi, groundElevationAt(state, x0 + ((x1 - x0) * s) / 4, y0 + ((y1 - y0) * s) / 4));
          }
          let ok = true;
          let hPrev = Math.max(0, groundElevationAt(state, p0[0], p0[1]));
          let run = 0;
          for (let k = 1; k < curve.length && ok; k++) {
            const h = Math.max(0, groundElevationAt(state, curve[k]![0], curve[k]![1]));
            if (h > cornerHi + rules.earthworksMeters) ok = false;
            run += haversineMeters(curve[k - 1]![0], curve[k - 1]![1], curve[k]![0], curve[k]![1], R);
            if (run >= 2000) {
              if ((Math.abs(h - hPrev) - 2 * rules.earthworksMeters) / run > rules.rulingGradient) ok = false;
              hPrev = h;
              run = 0;
            }
          }
          if (!ok) continue;
          chosen = cand;
          break;
        }
        // A bend is never left as a corner: where no broader curve fits the cells and the ground, the
        // track takes the tightest curve a line may (the minimum radius), or as much as the chords allow.
        if (!chosen) {
          // Symmetric, so its tightest point is the arc's own radius (2 × the minimum's tangent, for the Bézier's tighter middle).
          const t = Math.max(1, Math.min(roomA, roomB, 2 * MIN_RADIUS_METERS * tanHalf));
          chosen = curveFor(t, t);
        }
        endFrac = chosen.fa;
        arc = chosen.pts;
        nextStart = chosen.fb;
      }
    }
    // The chord's own part, with its tunnel portals.
    if (tunnelOn[i] && ch.tunnelTo > ch.tunnelFrom) {
      const f0 = Math.max(startFrac, ch.tunnelFrom);
      const f1 = Math.min(endFrac, ch.tunnelTo);
      if (f1 > f0) {
        const p0 = lerp(a, b, f0);
        push(p0[0], p0[1]);
        const i0 = out.length / 2 - 1;
        const p1 = lerp(a, b, f1);
        push(p1[0], p1[1]);
        const i1 = out.length / 2 - 1;
        // A tunnel that runs on from the one before (back to back) is one tunnel.
        if (openTunnel >= 0 && spans.length > 0 && spans[spans.length - 1]![1] === i0) spans[spans.length - 1]![1] = i1;
        else if (i1 > i0) spans.push([i0, i1]);
        openTunnel = ch.tunnelTo >= 0.999 ? i1 : -1;
      }
    } else openTunnel = -1;
    if (i + 1 === pts.length - 1) {
      push(b.lon, b.lat, true);
    } else if (endFrac < 1) {
      const p = lerp(a, b, endFrac);
      push(p[0], p[1]);
      for (const q of arc) push(q[0], q[1]);
      const c = pts[i + 2]!;
      const p2 = lerp(b, c, nextStart);
      push(p2[0], p2[1]);
    } else push(b.lon, b.lat);
    startFrac = nextStart;
  }
  // The ends are the stations exactly.
  return { coords: Float32Array.from(out), tunnelSpans: spans, holds };
}
