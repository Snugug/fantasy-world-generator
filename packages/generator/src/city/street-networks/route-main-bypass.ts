import { polylineLength, type Pt, segmentIntersection } from '../geom-helpers.js';
import { onStationFootprint, onStationPlatform, onStationStreetBlock, segmentNearStation } from '../station-layout.js';
import type { RawLine } from './add-crossing.js';
import type { ValidBypass } from './cut-line.js';
import type { StreetNetworkCutLineArgs } from './street-network-cut-line-args.js';

/** Part of `streetNetworkCutLine`: `ctx`, `profile`, `baseRadiusM`, `rawLines`, `station`, `flushNewBridges` and what goes with them. */
export function streetNetworkCutLineRouteMainBypass(given: StreetNetworkCutLineArgs) {
  const { addCrossingPart, addSpokePart, args, ensureMainRoadConnectivityPart, isInRailEminentDomainPart } = given;
  const { ctx, profile } = args;
  const { baseRadiusM, rawLines, station } = isInRailEminentDomainPart;
  const { flushNewBridges, isMainRoadTier } = addSpokePart;
  const { ensureMainRoadConnectivity } = ensureMainRoadConnectivityPart;
  const { addCrossing, crossingEnds, crossings, minCrossingAngleRad, yardRoadLines } = addCrossingPart;
  const sb = station!.bbox;
  const blockM = profile.blockSizeM;
  /** Longest street crossing of the station (its whole width at the skew allowed), a sanity bound. E. */
  const maxStationCrossingM = 240;
  const out: RawLine[] = [];
  const pieces: Array<{ line: RawLine; cutStart: boolean; cutEnd: boolean }> = [];
  const isMainLine = (l: RawLine): boolean => l.tier === 'arterial' || l.tier === 'causeway';
  const alongOf = (p: Pt): number => (p[0] - station!.hub[0]) * station!.u[0] + (p[1] - station!.hub[1]) * station!.u[1];
  const acrossOf = (p: Pt): number => (p[0] - station!.hub[0]) * station!.l[0] + (p[1] - station!.hub[1]) * station!.l[1];
  const toWorld = (s: number, y: number): Pt => [
    station!.hub[0] + s * station!.u[0] + y * station!.l[0],
    station!.hub[1] + s * station!.u[1] + y * station!.l[1],
  ];
  const near = (a: Pt, b: Pt, pad: number): boolean =>
    Math.max(a[0], b[0]) >= sb[0] - pad &&
    Math.min(a[0], b[0]) <= sb[2] + pad &&
    Math.max(a[1], b[1]) >= sb[1] - pad &&
    Math.min(a[1], b[1]) <= sb[3] + pad &&
    segmentNearStation(station!, a[0], a[1], b[0], b[1], pad + 2);
  const freightTracks = new Set(station!.freightTracks);
  /** The station's tracks (not the freight branch, which streets cross on the level anyway) crossed between two points of a street. */
  const railsBetween = (p: Pt, q: Pt): Array<{ at: Pt; dir: Pt }> => {
    const hits: Array<{ at: Pt; dir: Pt }> = [];
    station!.tracks.forEach((t, ti) => {
      if (freightTracks.has(ti)) return;
      for (let i = 0; i + 1 < t.pts.length; i++) {
        const a = t.pts[i]!;
        const b = t.pts[i + 1]!;
        const hit = segmentIntersection(p[0], p[1], q[0], q[1], a[0], a[1], b[0], b[1]);
        if (!hit) continue;
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        hits.push({ at: [hit.x, hit.y], dir: [(b[0] - a[0]) / len, (b[1] - a[1]) / len] });
      }
    });
    return hits;
  };
  // Building + forecourt bounds in station local (s, y) coordinates, for routing arterials smoothly around them.
  let bS0 = Infinity;
  let bS1 = -Infinity;
  let bY0 = Infinity;
  let bY1 = -Infinity;
  if (station!.building) {
    for (const p of [...station!.building.ring, ...station!.building.forecourt]) {
      const s = alongOf(p);
      const y = acrossOf(p);
      if (s < bS0) bS0 = s;
      if (s > bS1) bS1 = s;
      if (y < bY0) bY0 = y;
      if (y > bY1) bY1 = y;
    }
  }
  const validateMainBypass = (candPts: Pt[], pad: number): ValidBypass | null => {
    // Collapse consecutive duplicate points
    const clean: Pt[] = [candPts[0]!];
    for (let i = 1; i < candPts.length; i++) {
      const p = candPts[i]!;
      const last = clean[clean.length - 1]!;
      if (Math.hypot(p[0] - last[0], p[1] - last[1]) > 0.5) clean.push(p);
    }
    if (clean.length < 2) return null;
    const foundCrossings: ValidBypass['crossings'] = [];
    let gap: { from: Pt; platform: boolean } | null = null;
    let prevClear: Pt | null = null;
    const checkPt = (p: Pt): boolean => {
      if (!ctx.isDry(p[0], p[1], 0.5)) return false;
      if (onStationStreetBlock(station!, p[0], p[1], pad)) return false;
      const onFp = onStationFootprint(station, p[0], p[1], pad, true);
      if (!onFp) {
        if (gap) {
          const span = Math.hypot(p[0] - gap.from[0], p[1] - gap.from[1]);
          const along =
            span > 1e-9
              ? Math.abs(((p[0] - gap.from[0]) * station!.u[0] + (p[1] - gap.from[1]) * station!.u[1]) / span)
              : 1;
          if (span > maxStationCrossingM || along > Math.cos(minCrossingAngleRad)) return false;
          const mid: Pt = [(gap.from[0] + p[0]) / 2, (gap.from[1] + p[1]) / 2];
          const end = station!.terminus || alongOf(mid) < 0 ? 'a' : 'b';
          foundCrossings.push({
            from: gap.from,
            to: p,
            bridge: gap.platform || station!.doubleTrackAt[end],
            rails: railsBetween(gap.from, p),
          });
          gap = null;
        }
        prevClear = p;
      } else {
        if (!gap) {
          if (!prevClear) return false;
          gap = { from: prevClear, platform: false };
        }
        if (!gap.platform) gap.platform = onStationPlatform(station!, p[0], p[1], pad - 1.5);
      }
      return true;
    };
    if (!checkPt(clean[0]!)) return null;
    for (let i = 1; i < clean.length; i++) {
      // Never bend a street while inside the station footprint: every crossing must be a straight
      // bridge or level crossing lying directly on its street segment.
      if (gap !== null) return null;
      const a = clean[i - 1]!;
      const b = clean[i]!;
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const steps = Math.max(1, Math.ceil(len / 1.5));
      for (let k = 1; k <= steps; k++) {
        const t = k / steps;
        if (!checkPt([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t])) return null;
      }
    }
    if (gap !== null) return null;
    const len = polylineLength(clean);
    return { pts: clean, crossings: foundCrossings, score: len + foundCrossings.length * 35 };
  };
  /**
   * Fallback diversion for the rare constrained site where a main road still cannot cross the station
   * straight: sweeps gently around the station (1-2 waypoints) or across on a perpendicular overbridge,
   * never emitting tight multi-corner zig-zags glued to the building walls.
   */
  const routeMainBypass = (from: Pt, to: Pt, pad: number): ValidBypass | null => {
    const s0 = alongOf(from);
    const y0 = acrossOf(from);
    const s1 = alongOf(to);
    const y1 = acrossOf(to);
    const [sMin, sMax, yMin, yMax] = station!.localBox;
    let best: ValidBypass | null = null;

    for (const extraM of [8, 16, 26]) {
      const m = pad + extraM;
      const sLo = sMin - m;
      const sHi = sMax + m;
      const yLo = yMin - m;
      const yHi = yMax + m;
      const ySides: number[] = [yHi, yLo];
      const cands: Array<{ pts: Pt[]; len: number }> = [];
      const addCand = (pts: Pt[]): void => {
        for (let i = 1; i + 1 < pts.length; i++) {
          const p = pts[i]!;
          if (!ctx.isDry(p[0], p[1], 0.5) || onStationStreetBlock(station!, p[0], p[1], pad)) return;
        }
        // Penalize extra bends so clean 1-waypoint sweeps beat multi-bend routes
        const bendPenalty = Math.max(0, pts.length - 3) * 18;
        cands.push({ pts, len: polylineLength(pts) + bendPenalty });
      };

      if (station!.building && Number.isFinite(bS0)) {
        const yFront = station!.townSide > 0 ? bY1 + m : bY0 - m;
        const yBack = station!.townSide > 0 ? bY0 - m : bY1 + m;
        const bLo = bS0 - m;
        const bHi = bS1 + m;
        ySides.push(yFront, yBack);
        addCand([from, toWorld((s0 + s1) * 0.5, yFront), to]);
        addCand([from, toWorld(bLo, yFront), to]);
        addCand([from, toWorld(bHi, yFront), to]);
        addCand([from, toWorld(s0, yFront), toWorld(s1, yFront), to]);
      }

      // Gentle 1- or 2-waypoint sweep around the station flank or buffer/throat end
      for (const ySide of ySides) {
        addCand([from, toWorld((s0 + s1) * 0.5, ySide), to]);
        addCand([from, toWorld(s0, ySide), toWorld(s1, ySide), to]);
        for (const sEnd of [sHi, sLo]) {
          addCand([from, toWorld(sEnd, ySide), to]);
          addCand([from, toWorld(s0, ySide), toWorld(sEnd, ySide), to]);
          addCand([from, toWorld(sEnd, ySide), toWorld(s1, ySide), to]);
        }
      }
      for (const sEnd of [sHi, sLo]) {
        addCand([from, toWorld(sEnd, (y0 + y1) * 0.5), to]);
        addCand([from, toWorld(sEnd, y0), toWorld(sEnd, y1), to]);
      }

      // Clean perpendicular overbridge across the tracks (when `from` and `to` lie on opposite sides)
      const yA = y0 >= 0 ? yHi : yLo;
      const yB = y1 >= 0 ? yHi : yLo;
      if (yA !== yB) {
        const sCrosses: number[] = [(s0 + s1) * 0.5, s0, s1, 0, sMin + 16, sMax - 16];
        if (station!.building && Number.isFinite(bS0)) {
          sCrosses.push(bS0 - m - 4, bS1 + m + 4);
        }
        for (let k = 1; k <= 5; k++) sCrosses.push(sMin + ((sMax - sMin) * k) / 6);
        for (const sC of sCrosses) {
          addCand([from, toWorld(sC, yA), toWorld(sC, yB), to]);
        }
      }

      cands.sort((a, b) => a.len - b.len);
      for (const c of cands) {
        if (best && c.len >= best.score) break;
        const res = validateMainBypass(c.pts, pad);
        if (res && (!best || res.score < best.score)) best = res;
      }
      if (best) break;
    }
    return best;
  };
  return {
    addCrossing, alongOf, baseRadiusM, blockM, crossingEnds, crossings, ctx, ensureMainRoadConnectivity, flushNewBridges, freightTracks,
    isMainLine, isMainRoadTier, maxStationCrossingM, minCrossingAngleRad, near, out, pieces, railsBetween, rawLines, routeMainBypass, sb,
    station, yardRoadLines,
  };
}

export type StreetNetworkCutLineRouteMainBypass = ReturnType<typeof streetNetworkCutLineRouteMainBypass>;
