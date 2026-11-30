import { polylineLength, type Pt } from '../geom-helpers.js';
import { onStationFootprint, onStationPlatform, onStationStreetBlock } from '../station-layout.js';
import type { RawLine } from './add-crossing.js';
import type { StreetNetworkCutLineRouteMainBypass } from './route-main-bypass.js';

/** Part of `streetNetworkCutLine`: `cutLine`. */
export function streetNetworkCutLineCutLine(routeMainBypassPart: StreetNetworkCutLineRouteMainBypass) {
  const {
    addCrossing, alongOf, isMainLine, maxStationCrossingM, minCrossingAngleRad, near, out, pieces, railsBetween, rawLines,
    routeMainBypass, station, yardRoadLines,
  } = routeMainBypassPart;
  const cutLine = (item: RawLine): void => {
    if (item.tier === 'rail-spur' || yardRoadLines.has(item)) {
      out.push(item);
      return;
    }
    const pad = item.widthM * 0.5 + 1.5;
    let touches = false;
    for (let i = 0; i + 1 < item.pts.length && !touches; i++) touches = near(item.pts[i]!, item.pts[i + 1]!, pad);
    if (!touches) {
      out.push(item);
      return;
    }
    const isOk = (p: Pt): boolean => !onStationFootprint(station, p[0], p[1], pad, true);

    // Rotate closed loops (perimeter/inner ring boulevards) so their seam vertex lies clear of the
    // station; otherwise a seam inside the station turns an interior crossing into two open ends.
    let srcPts = item.pts;
    if (srcPts.length >= 4 && Math.hypot(srcPts[0]![0] - srcPts[srcPts.length - 1]![0], srcPts[0]![1] - srcPts[srcPts.length - 1]![1]) < 1 && !isOk(srcPts[0]!)) {
      const ring = srcPts.slice(0, -1);
      const okIdx = ring.findIndex(isOk);
      if (okIdx > 0) srcPts = [...ring.slice(okIdx), ...ring.slice(0, okIdx), ring[okIdx]!];
    }

    const simplifyRun = (pts: Pt[]): Pt[] => {
      if (pts.length <= 2) return pts;
      const kept: Pt[] = [pts[0]!];
      for (let i = 1; i + 1 < pts.length; i++) {
        const o = kept[kept.length - 1]!;
        const p = pts[i]!;
        const q = pts[i + 1]!;
        const cross = (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0]);
        if (Math.abs(cross) > 1e-3 * Math.hypot(q[0] - o[0], q[1] - o[1])) kept.push(p);
      }
      kept.push(pts[pts.length - 1]!);
      return kept;
    };

    // For main roads (arterial / causeway), sample once and merge closely-spaced station gaps so
    // a road clipping both the tracks and the station building/forecourt (e.g. Kenas) gets ONE
    // smooth bypass instead of being shattered into stubs.
    if (isMainLine(item)) {
      const samples: Pt[] = [srcPts[0]!];
      for (let i = 1; i < srcPts.length; i++) {
        const a = srcPts[i - 1]!;
        const b = srcPts[i]!;
        if (!near(a, b, pad)) {
          samples.push(b);
          continue;
        }
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const steps = Math.max(1, Math.ceil(len / 1.5));
        for (let k = 1; k <= steps; k++) {
          const t = k / steps;
          samples.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
        }
      }
      const okFlags = samples.map(isOk);
      interface GapSpan {
        s: number; // first bad index
        e: number; // last bad index
        blocked: boolean;
        platform: boolean;
        canStraight: boolean;
      }
      const evalGap = (s: number, e: number): GapSpan => {
        let blocked = false;
        let platform = false;
        for (let k = s; k <= e; k++) {
          const p = samples[k]!;
          if (!blocked && onStationStreetBlock(station!, p[0], p[1], pad)) blocked = true;
          if (!platform && onStationPlatform(station!, p[0], p[1], pad - 1.5)) platform = true;
        }
        let canStraight = false;
        if (!blocked && s > 0 && e + 1 < samples.length) {
          const from = samples[s - 1]!;
          const to = samples[e + 1]!;
          const span = Math.hypot(to[0] - from[0], to[1] - from[1]);
          const along =
            span > 1e-9
              ? Math.abs(((to[0] - from[0]) * station!.u[0] + (to[1] - from[1]) * station!.u[1]) / span)
              : 1;
          canStraight = span <= maxStationCrossingM && along <= Math.cos(minCrossingAngleRad);
        }
        return { s, e, blocked, platform, canStraight };
      };
      const rawGaps: GapSpan[] = [];
      for (let i = 0; i < samples.length; ) {
        if (okFlags[i]) {
          i++;
          continue;
        }
        let j = i;
        while (j + 1 < samples.length && !okFlags[j + 1]) j++;
        rawGaps.push(evalGap(i, j));
        i = j + 1;
      }
      // Merge consecutive gaps separated by a trapped clear pocket (< 55 m) whenever either gap cannot cross straight
      const mergedGaps: GapSpan[] = [];
      for (const g of rawGaps) {
        const prevG = mergedGaps[mergedGaps.length - 1];
        if (prevG && (!prevG.canStraight || !g.canStraight)) {
          let pocketLen = 0;
          for (let k = prevG.e + 1; k + 1 < g.s; k++) {
            pocketLen += Math.hypot(samples[k + 1]![0] - samples[k]![0], samples[k + 1]![1] - samples[k]![1]);
          }
          if (pocketLen < 55) {
            mergedGaps[mergedGaps.length - 1] = evalGap(prevG.s, g.e);
            continue;
          }
        }
        mergedGaps.push(g);
      }

      let run: Pt[] = [];
      let runCutStart = false;
      const pushPt = (p: Pt): void => {
        const last = run[run.length - 1];
        if (!last || Math.abs(last[0] - p[0]) + Math.abs(last[1] - p[1]) > 1e-6) run.push(p);
      };
      const finish = (cutEnd: boolean): void => {
        run = simplifyRun(run);
        if (run.length >= 2 && polylineLength(run) >= 5) {
          const line: RawLine = { tier: item.tier, pts: run, widthM: item.widthM };
          out.push(line);
          if (runCutStart || cutEnd) pieces.push({ line, cutStart: runCutStart, cutEnd });
        }
        run = [];
        runCutStart = false;
      };

      let cursor = 0;
      for (let gi = 0; gi < mergedGaps.length; gi++) {
        const g = mergedGaps[gi]!;
        if (g.s === 0) {
          runCutStart = true;
          cursor = g.e + 1;
          continue;
        }
        if (g.e + 1 >= samples.length) {
          for (let k = cursor; k < g.s; k++) pushPt(samples[k]!);
          finish(true);
          cursor = g.e + 1;
          continue;
        }
        if (g.canStraight) {
          for (let k = cursor; k < g.s; k++) pushPt(samples[k]!);
          const from = samples[g.s - 1]!;
          const to = samples[g.e + 1]!;
          const mid: Pt = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2];
          const end = station!.terminus || alongOf(mid) < 0 ? 'a' : 'b';
          addCrossing(from, to, item, g.platform || station!.doubleTrackAt[end], railsBetween(from, to));
          cursor = g.e + 1;
          continue;
        }
        // Pull anchor points back up to 45 m along the road so any unavoidable realignment sweeps
        // smoothly instead of kinking sharply at the station fence.
        const pullM = 45;
        let fromIdx = g.s - 1;
        let walkedBack = 0;
        while (fromIdx > cursor && walkedBack < pullM) {
          const d = Math.hypot(
            samples[fromIdx]![0] - samples[fromIdx - 1]![0],
            samples[fromIdx]![1] - samples[fromIdx - 1]![1],
          );
          if (walkedBack + d > pullM && fromIdx < g.s - 1) break;
          walkedBack += d;
          fromIdx--;
        }
        const nextLimit = gi + 1 < mergedGaps.length ? mergedGaps[gi + 1]!.s - 1 : samples.length - 1;
        let toIdx = g.e + 1;
        let walkedFwd = 0;
        while (toIdx < nextLimit && walkedFwd < pullM) {
          const d = Math.hypot(
            samples[toIdx + 1]![0] - samples[toIdx]![0],
            samples[toIdx + 1]![1] - samples[toIdx]![1],
          );
          if (walkedFwd + d > pullM && toIdx > g.e + 1) break;
          walkedFwd += d;
          toIdx++;
        }
        const bypass =
          routeMainBypass(samples[fromIdx]!, samples[toIdx]!, pad) ??
          (fromIdx !== g.s - 1 || toIdx !== g.e + 1 ? routeMainBypass(samples[g.s - 1]!, samples[g.e + 1]!, pad) : null);
        if (bypass) {
          const usePulled = bypass.pts[0] === samples[fromIdx]!;
          const startPush = usePulled ? fromIdx : g.s - 1;
          const endResume = usePulled ? toIdx : g.e + 1;
          for (let k = cursor; k <= startPush; k++) pushPt(samples[k]!);
          for (let k = 1; k + 1 < bypass.pts.length; k++) pushPt(bypass.pts[k]!);
          for (const cr of bypass.crossings) addCrossing(cr.from, cr.to, item, cr.bridge, cr.rails);
          cursor = endResume;
        } else {
          for (let k = cursor; k < g.s; k++) pushPt(samples[k]!);
          finish(true);
          runCutStart = true;
          cursor = g.e + 1;
        }
      }
      for (let k = cursor; k < samples.length; k++) pushPt(samples[k]!);
      finish(false);
      return;
    }

    let run: Pt[] = [];
    let runCutStart = false;
    const pushPt = (p: Pt): void => {
      const last = run[run.length - 1];
      if (!last || Math.abs(last[0] - p[0]) + Math.abs(last[1] - p[1]) > 1e-6) run.push(p);
    };
    const finish = (cutEnd: boolean): void => {
      run = simplifyRun(run);
      if (run.length >= 2 && polylineLength(run) >= 5) {
        const line: RawLine = { tier: item.tier, pts: run, widthM: item.widthM };
        out.push(line);
        if (runCutStart || cutEnd) pieces.push({ line, cutStart: runCutStart, cutEnd });
      }
      run = [];
      runCutStart = false;
    };
    // The gap the street is in, from its last clear point: whether it met the building or forecourt, and a platform or shed.
    let gap: { from: Pt; blocked: boolean; platform: boolean } | null = null;
    let prev: Pt = srcPts[0]!;
    const visit = (p: Pt): void => {
      if (isOk(p)) {
        if (gap) {
          const span = Math.hypot(p[0] - gap.from[0], p[1] - gap.from[1]);
          const along = span > 1e-9 ? Math.abs(((p[0] - gap.from[0]) * station!.u[0] + (p[1] - gap.from[1]) * station!.u[1]) / span) : 1;
          if (!gap.blocked && run.length > 0 && span <= maxStationCrossingM && along <= Math.cos(minCrossingAngleRad)) {
            // Across the tracks: the street goes on, over a bridge or on the level.
            const mid: Pt = [(gap.from[0] + p[0]) / 2, (gap.from[1] + p[1]) / 2];
            const end = station!.terminus || alongOf(mid) < 0 ? 'a' : 'b';
            addCrossing(gap.from, p, item, gap.platform || station!.doubleTrackAt[end], railsBetween(gap.from, p));
          } else {
            finish(true);
            runCutStart = true;
          }
          gap = null;
        }
        pushPt(p);
      } else {
        if (!gap) {
          if (run.length === 0) runCutStart = true;
          gap = { from: run[run.length - 1] ?? prev, blocked: false, platform: false };
        }
        if (!gap.blocked) gap.blocked = onStationStreetBlock(station!, p[0], p[1], pad);
        if (!gap.platform) gap.platform = onStationPlatform(station!, p[0], p[1], pad - 1.5);
      }
      prev = p;
    };
    visit(srcPts[0]!);
    for (let i = 1; i < srcPts.length; i++) {
      const a = srcPts[i - 1]!;
      const b = srcPts[i]!;
      if (!gap && !near(a, b, pad)) {
        // Wholly clear of the station: straight on (a is already in the run).
        pushPt(b);
        prev = b;
        continue;
      }
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const steps = Math.max(1, Math.ceil(len / 1.5));
      for (let k = 1; k <= steps; k++) {
        const t = k / steps;
        visit([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      }
    }
    finish(gap !== null);
  };
  for (const item of rawLines) cutLine(item);
}

export type StreetNetworkCutLineCutLine = ReturnType<typeof streetNetworkCutLineCutLine>;
