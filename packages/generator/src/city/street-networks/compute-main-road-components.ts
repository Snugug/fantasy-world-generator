import { distPointToSegmentSq, polylineLength, type Pt, segmentIntersection } from '../geom-helpers.js';
import type { StreetNetworkAddSpoke } from './add-spoke.js';
import type { StreetNetworkIsInRailEminentDomain } from './is-in-rail-eminent-domain.js';

/** Part of `generateStreetNetwork`: `computeMainRoadComponents`. */
export function streetNetworkComputeMainRoadComponents(
  isInRailEminentDomainPart: StreetNetworkIsInRailEminentDomain, addSpokePart: StreetNetworkAddSpoke,
) {
  const { emittedBridges, rawLines } = isInRailEminentDomainPart;
  const { cachedMainCompBridgeLen, cachedMainCompRawLen, cachedMainCompResult, flushNewBridges, isMainRoadTier } = addSpokePart;
  /**
   * Computes connected components of all actually-emitted main paved roads (arterial, causeway,
   * and bridge) so every hub, gate, and major institution joins the true primary arterial network.
   * Cached by `(rawLines.length, emittedBridges.length)` to avoid repeated O(N^2) work.
   */
  const computeMainRoadComponents = (): {
    indices: number[];
    components: number[][];
    primaryComponent: number[];
  } => {
    flushNewBridges();
    if (
      cachedMainCompResult.now &&
      cachedMainCompRawLen.now === rawLines.length &&
      cachedMainCompBridgeLen.now === emittedBridges.length
    ) {
      return cachedMainCompResult.now;
    }
    const indices: number[] = [];
    for (let i = 0; i < rawLines.length; i++) {
      if (isMainRoadTier(rawLines[i]!.tier) && rawLines[i]!.pts.length >= 2) {
        indices.push(i);
      }
    }
    const n = indices.length;
    if (n === 0) return { indices: [], components: [], primaryComponent: [] };

    const bboxes: Array<[number, number, number, number]> = new Array(n);
    for (let i = 0; i < n; i++) {
      const pts = rawLines[indices[i]!]!.pts;
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (let k = 0; k < pts.length; k++) {
        const p = pts[k]!;
        if (p[0] < minX) minX = p[0];
        if (p[1] < minY) minY = p[1];
        if (p[0] > maxX) maxX = p[0];
        if (p[1] > maxY) maxY = p[1];
      }
      bboxes[i] = [minX, minY, maxX, maxY];
    }

    const parent = Array.from({ length: n }, (_, i) => i);
    const find = (x: number): number => (parent[x] === x ? x : (parent[x] = find(parent[x]!)));
    const unite = (a: number, b: number) => {
      const ra = find(a);
      const rb = find(b);
      if (ra !== rb) parent[ra] = rb;
    };

    const touchTol = 11;
    const touchTolSq = touchTol * touchTol;
    const linesTouch = (ptsA: Pt[], ptsB: Pt[]): boolean => {
      // Check vertex-to-segment proximity
      for (let i = 0; i < ptsA.length; i++) {
        const p = ptsA[i]!;
        for (let j = 0; j < ptsB.length - 1; j++) {
          const b0 = ptsB[j]!;
          const b1 = ptsB[j + 1]!;
          if (distPointToSegmentSq(p[0], p[1], b0[0], b0[1], b1[0], b1[1]) <= touchTolSq) return true;
        }
      }
      for (let i = 0; i < ptsB.length; i++) {
        const p = ptsB[i]!;
        for (let j = 0; j < ptsA.length - 1; j++) {
          const a0 = ptsA[j]!;
          const a1 = ptsA[j + 1]!;
          if (distPointToSegmentSq(p[0], p[1], a0[0], a0[1], a1[0], a1[1]) <= touchTolSq) return true;
        }
      }
      // Check true segment intersections (e.g. Cardo crossing Decumanus mid-segment) with fast bbox reject
      for (let i = 0; i < ptsA.length - 1; i++) {
        const a0 = ptsA[i]!;
        const a1 = ptsA[i + 1]!;
        const aMinX = a0[0] < a1[0] ? a0[0] : a1[0];
        const aMaxX = a0[0] > a1[0] ? a0[0] : a1[0];
        const aMinY = a0[1] < a1[1] ? a0[1] : a1[1];
        const aMaxY = a0[1] > a1[1] ? a0[1] : a1[1];
        for (let j = 0; j < ptsB.length - 1; j++) {
          const b0 = ptsB[j]!;
          const b1 = ptsB[j + 1]!;
          if (
            (b0[0] < aMinX && b1[0] < aMinX) ||
            (b0[0] > aMaxX && b1[0] > aMaxX) ||
            (b0[1] < aMinY && b1[1] < aMinY) ||
            (b0[1] > aMaxY && b1[1] > aMaxY)
          ) {
            continue;
          }
          if (segmentIntersection(a0[0], a0[1], a1[0], a1[1], b0[0], b0[1], b1[0], b1[1]) !== null) {
            return true;
          }
        }
      }
      return false;
    };

    for (let i = 0; i < n; i++) {
      const bi = bboxes[i]!;
      const ptsA = rawLines[indices[i]!]!.pts;
      for (let j = i + 1; j < n; j++) {
        if (find(i) === find(j)) continue;
        const bj = bboxes[j]!;
        if (
          bi[2] + touchTol < bj[0] ||
          bi[0] - touchTol > bj[2] ||
          bi[3] + touchTol < bj[1] ||
          bi[1] - touchTol > bj[3]
        ) {
          continue;
        }
        if (linesTouch(ptsA, rawLines[indices[j]!]!.pts)) {
          unite(i, j);
        }
      }
    }

    const byRoot = new Map<number, { idxs: number[]; totalLen: number }>();
    for (let i = 0; i < n; i++) {
      const r = find(i);
      let entry = byRoot.get(r);
      if (!entry) {
        entry = { idxs: [], totalLen: 0 };
        byRoot.set(r, entry);
      }
      const rawIdx = indices[i]!;
      entry.idxs.push(rawIdx);
      entry.totalLen += polylineLength(rawLines[rawIdx]!.pts);
    }

    const sorted = [...byRoot.values()].sort((a, b) => b.totalLen - a.totalLen);
    cachedMainCompRawLen.now = rawLines.length;
    cachedMainCompBridgeLen.now = emittedBridges.length;
    cachedMainCompResult.now = {
      indices,
      components: sorted.map((c) => c.idxs),
      primaryComponent: sorted[0]?.idxs ?? [],
    };
    return cachedMainCompResult.now;
  };
  return { computeMainRoadComponents };
}

export type StreetNetworkComputeMainRoadComponents = ReturnType<typeof streetNetworkComputeMainRoadComponents>;
