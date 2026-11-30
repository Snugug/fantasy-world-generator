import type { Pt } from '../geom-helpers.js';
import { onStationFootprint, segmentNearStation } from '../station-layout.js';
import type { StreetNetworkAddLine } from './add-line.js';
import type { StreetNetworkAddSpoke } from './add-spoke.js';
import type { StreetNetworkComputeMainRoadComponents } from './compute-main-road-components.js';
import type { StreetNetworkIsInRailEminentDomain } from './is-in-rail-eminent-domain.js';
import type { CityStreetTier } from '@fantasy-maps/core';

/** Part of `generateStreetNetwork`: `connectPointToMainRoadNetwork`, `segmentHitsStation`. */
export function streetNetworkConnectPointToMainRoadNetwork(
  isInRailEminentDomainPart: StreetNetworkIsInRailEminentDomain, addLinePart: StreetNetworkAddLine, addSpokePart: StreetNetworkAddSpoke,
  computeMainRoadComponentsPart: StreetNetworkComputeMainRoadComponents,
) {
  const { cx, cy, innerRingR, rawLines, station } = isInRailEminentDomainPart;
  const { addLine } = addLinePart;
  const { segmentCrossesOceanOrLake, segmentCrossesRiver } = addSpokePart;
  const { computeMainRoadComponents } = computeMainRoadComponentsPart;
  /**
   * Connects a hub, external gate, or major institution cleanly onto the actually-emitted primary
   * paved arterial network:
   *  1. Prefers collinear/near-axis continuation of an existing open arterial endpoint (eliminating
   *     parallel side-by-side double avenues like Kenas's harbor approach).
   *  2. Otherwise joins with a flush T-junction strictly onto an emitted arterial/causeway segment
   *     (NEVER an unpaved secondary street or an assumed-but-clipped grid axis), avoiding ocean water
   *     and extending slightly past the centerline so two-pass rendering welds seamlessly.
   */
  const connectPointToMainRoadNetwork = (
    hubPt: Pt,
    tier: CityStreetTier,
    w: number,
    options: {
      allowStation?: boolean;
      edgeOffsetM?: number;
      skipDistM?: number;
      prependPts?: Pt[];
      allowSecondaryFallback?: boolean;
    } = {},
  ): boolean => {
    const allowStation = options.allowStation ?? true;
    const edgeOffsetM = options.edgeOffsetM ?? 0;
    const skipDistM = options.skipDistM ?? edgeOffsetM + 10;
    const { primaryComponent } = computeMainRoadComponents();

    const targetIdxs = primaryComponent.filter((idx) => {
      const t = rawLines[idx]!.tier;
      return t === 'arterial' || t === 'causeway';
    });

    const emitPath = (pathPts: Pt[]): boolean => {
      const fullPts = options.prependPts ? [...options.prependPts, ...pathPts] : pathPts;
      if (fullPts.length < 2) return false;
      const before = rawLines.length;
      addLine(tier, fullPts, w, true, false, allowStation);
      return rawLines.length > before;
    };

    if (targetIdxs.length > 0) {
      // 1. Find closest point & best scored T-junction on the primary arterial network
      let rawMinDist = Infinity;
      let bestJoin: { pt: Pt; dist: number; score: number; crossesOcean: boolean } | null = null;
      for (let ti = 0; ti < targetIdxs.length; ti++) {
        const line = rawLines[targetIdxs[ti]!]!;
        const pts = line.pts;
        for (let pi = 0; pi < pts.length - 1; pi++) {
          const a = pts[pi]!;
          const b = pts[pi + 1]!;
          const sdx = b[0] - a[0];
          const sdy = b[1] - a[1];
          const l2 = sdx * sdx + sdy * sdy;
          if (l2 < 1e-4) continue;
          const u = Math.max(0, Math.min(1, ((hubPt[0] - a[0]) * sdx + (hubPt[1] - a[1]) * sdy) / l2));
          const jx = a[0] + u * sdx;
          const jy = a[1] + u * sdy;
          const d = Math.hypot(jx - hubPt[0], jy - hubPt[1]);
          if (d < rawMinDist) rawMinDist = d;
          if (d < 1.5) continue;
          // Branch-and-bound: all penalties are non-negative, so skip water checks if d already loses
          if (bestJoin && d >= bestJoin.score) continue;
          // Discourage acute near-parallel grazing merges into the middle of a segment
          let parallelPenalty = 0;
          if (u > 0.05 && u < 0.95) {
            const segLen = Math.sqrt(l2);
            const dot = Math.abs(((jx - hubPt[0]) * sdx + (jy - hubPt[1]) * sdy) / (d * segLen));
            if (dot > 0.85) parallelPenalty = (dot - 0.85) * 900;
          }
          if (bestJoin && d + parallelPenalty >= bestJoin.score) continue;
          const crossesOcean = segmentCrossesOceanOrLake(hubPt, [jx, jy]);
          if (bestJoin && d + parallelPenalty + (crossesOcean ? 12_000 : 0) >= bestJoin.score) continue;
          const crossesRiv = !crossesOcean && segmentCrossesRiver(hubPt, [jx, jy]);
          const score = d + (crossesOcean ? 12_000 : 0) + (crossesRiv ? 210 : 0) + parallelPenalty;
          if (!bestJoin || score < bestJoin.score) {
            bestJoin = { pt: [jx, jy], dist: d, score, crossesOcean };
          }
        }
      }

      if (rawMinDist <= skipDistM && !options.prependPts) {
        return true; // Already directly adjacent to a main paved road
      }

      // 2. Check for collinear / near-axis continuation of an existing open arterial endpoint
      //    (prevents parallel double-roads beside an existing main avenue, e.g., Kenas harbor!)
      let bestExt: { ep: Pt; dir: Pt; dist: number; score: number } | null = null;
      for (let ti = 0; ti < targetIdxs.length; ti++) {
        const pts = rawLines[targetIdxs[ti]!]!.pts;
        if (pts.length < 2) continue;
        // Skip closed loops (perimeter/inner rings)
        const first = pts[0]!;
        const last = pts[pts.length - 1]!;
        if (Math.hypot(first[0] - last[0], first[1] - last[1]) < 14) continue;

        const endpoints: Array<{ ep: Pt; prev: Pt }> = [
          { ep: first, prev: pts[1]! },
          { ep: last, prev: pts[pts.length - 2]! },
        ];
        for (const { ep, prev } of endpoints) {
          const edx = ep[0] - prev[0];
          const edy = ep[1] - prev[1];
          const eLen = Math.hypot(edx, edy);
          if (eLen < 6) continue;
          const ux = edx / eLen;
          const uy = edy / eLen;
          const vx = hubPt[0] - ep[0];
          const vy = hubPt[1] - ep[1];
          const fwd = vx * ux + vy * uy;
          if (fwd <= 10) continue;
          const lat = Math.abs(vx * -uy + vy * ux);
          const distEp = Math.hypot(vx, vy);
          // Near-axis forward continuation: lateral offset small relative to road spacing & forward run
          if (lat > Math.max(58, distEp * 0.28) || fwd < lat * 0.85) continue;
          if (distEp > rawMinDist + 95) continue;
          const baseScore = distEp + lat * 1.35;
          if (bestExt && baseScore >= bestExt.score) continue;
          if (segmentCrossesOceanOrLake(ep, hubPt)) continue;
          const crossesRiv = segmentCrossesRiver(ep, hubPt);
          const score = baseScore + (crossesRiv ? 190 : 0);
          if (!bestExt || score < bestExt.score) {
            bestExt = { ep, dir: [ux, uy], dist: distEp, score };
          }
        }
      }

      if (bestExt && (!bestJoin || bestExt.score <= bestJoin.score + 85)) {
        const vx = hubPt[0] - bestExt.ep[0];
        const vy = hubPt[1] - bestExt.ep[1];
        const dist = Math.hypot(vx, vy);
        const ux = vx / dist;
        const uy = vy / dist;
        // Overlap 2m back along the continued road's own centerline (collinear, never crossing out)
        const startOnRoad: Pt = [bestExt.ep[0] - bestExt.dir[0] * 2, bestExt.ep[1] - bestExt.dir[1] * 2];
        const endAtHub: Pt =
          edgeOffsetM > 0 && dist > edgeOffsetM + 4
            ? [hubPt[0] - ux * edgeOffsetM, hubPt[1] - uy * edgeOffsetM]
            : hubPt;
        if (options.prependPts) {
          return emitPath([endAtHub, bestExt.ep, startOnRoad]);
        }
        return emitPath([startOnRoad, bestExt.ep, endAtHub]);
      }

      // 3. Emit flush T-junction terminating EXACTLY at the receiving road's centerline (0m overshoot,
      //    so two-pass rendering welds seamlessly with ZERO stub poking out the far side!)
      if (bestJoin && (!bestJoin.crossesOcean || bestJoin.dist < 60)) {
        const dux = (bestJoin.pt[0] - hubPt[0]) / bestJoin.dist;
        const duy = (bestJoin.pt[1] - hubPt[1]) / bestJoin.dist;
        const startPt: Pt =
          edgeOffsetM > 0 && bestJoin.dist > edgeOffsetM + 4
            ? [hubPt[0] + dux * edgeOffsetM, hubPt[1] + duy * edgeOffsetM]
            : hubPt;
        return emitPath([startPt, bestJoin.pt]);
      }
    }

    // Fallback when no dry arterial exists yet (e.g., purely radial fallback)
    const dx = hubPt[0] - cx;
    const dy = hubPt[1] - cy;
    const dist = Math.hypot(dx, dy);
    if (dist < Math.max(20, edgeOffsetM + 8)) return false;
    const ux = dx / dist;
    const uy = dy / dist;
    const startPt: Pt =
      edgeOffsetM > 0
        ? [hubPt[0] - ux * edgeOffsetM, hubPt[1] - uy * edgeOffsetM]
        : hubPt;
    const ringPt: Pt = [cx + ux * Math.min(innerRingR, dist * 0.5), cy + uy * Math.min(innerRingR, dist * 0.5)];
    if (segmentCrossesOceanOrLake(startPt, ringPt)) return false;
    return emitPath([startPt, ringPt]);
  };
  /**
   * Exact station-footprint hit check for a road segment: uses `segmentNearStation` as a fast
   * broad-phase reject, then verifies actual contact with `onStationFootprint(..., true)` so a
   * long diagonal freight branch cannot turn the rotated station bounding box into a city-wide
   * false-positive exclusion zone.
   */
  const segmentHitsStation = (a: Pt, b: Pt, r: number): boolean => {
    if (!station || !segmentNearStation(station, a[0], a[1], b[0], b[1], r)) return false;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const steps = Math.max(1, Math.ceil(len / 3));
    for (let k = 0; k <= steps; k++) {
      const t = k / steps;
      if (onStationFootprint(station, a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, r, true)) return true;
    }
    return false;
  };
  return { connectPointToMainRoadNetwork, segmentHitsStation };
}

export type StreetNetworkConnectPointToMainRoadNetwork = ReturnType<typeof streetNetworkConnectPointToMainRoadNetwork>;
