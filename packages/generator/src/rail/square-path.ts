import type { SquareSearch, SquareSearchRun } from './square-search.js';
import type { SquareSeeds } from './square-seeds.js';
import type { SquareSegmentArgs } from './square-segment-args.js';
import type { SquareStretch, SquareWatch } from './square-segment.js';

/** The way found, read back from the search and checked against the track it shares. */
export function squarePath(
  given: SquareSegmentArgs, stretchPart: SquareStretch, watchPart: SquareWatch, searchPart: SquareSearch, seedsPart: SquareSeeds,
  searchRunPart: SquareSearchRun,
) {
  const { g, path } = given;
  const {
    MAX_STATION_TURN_COS, MAX_TURN_COS, a, b, cosSq, dirOf, dot, halfEdgeOf, mesh, rasterLine, riverCost, sqPrev, straightGroundCost,
    wayGroundCost,
  } = stretchPart;
  const { intoStart, nextAfter } = watchPart;
  const { stepOk } = searchPart;
  const { sqPrefix } = seedsPart;
  const { bestHe, bestSuffix } = searchRunPart;
  const r: number[] = [];
  let first = bestHe.now;
  for (let h = bestHe.now; h >= 0; h = sqPrev[h]!) (r.push(mesh.cellNeighborIds[h]!), (first = h));
  const pre = sqPrefix.get(first) ?? [a];
  r.push(...[...pre].reverse());
  r.reverse();
  if (bestSuffix.now) r.push(...bestSuffix.now);
  // Pulled tight between its square ends (the way it leaves and the way it comes in stay as found):
  // a re-routed stretch is a search's chain of cells, and drawn through every one it weaves
  // (owner, 2026-11-22: Pakanaskia's line "curving towards Okintelle then back out to curve back in").
  {
    // A station no other line uses has no axis to meet yet (it takes its axis from this line):
    // the stretch is pulled tight right into it.
    // So is one with a single other track, where the stretch then carries straight on from it (the
    // station takes its axis from the two as laid): Abilley, between Natchillicoo and Jing.
    // Only where the station then has just two tracks in all (this line's own, one or two, and the
    // others'): with more, it keeps the axis it was planned with, and the stretch must meet that.
    const ownAt = (st: number): number => (st === path[0] || st === path[path.length - 1] ? 1 : 2);
    const freeA = pre.length === 1 && (g.nodeNeighbors.get(a)?.size ?? 0) + ownAt(a) === 2;
    const freeB = !bestSuffix.now && (g.nodeNeighbors.get(b)?.size ?? 0) + ownAt(b) === 2;
    /**
     * Whether arriving at (or leaving) station `st` from cell `nb` carries on from its one other track,
     * if it has one, within the station limit and no more bent than the way found (`was`).
     */
    const carriesOn = (st: number, nb: number, was: number): boolean => {
      const tr = g.nodeNeighbors.get(st);
      if (!tr || tr.size === 0) return true;
      const o = dirOf(st, [...tr][0]!);
      const through = (c: number): number => -dot(dirOf(st, c), o);
      return through(nb) >= Math.min(cosSq, Math.max(MAX_STATION_TURN_COS, through(was)));
    };
    const i0 = freeA ? 0 : pre.length;
    const iLast = freeB ? r.length - 1 : r.length - 2 - (bestSuffix.now ? bestSuffix.now.length : 0);
    const tight: number[] = r.slice(0, i0 + 1);
    let i = i0;
    while (i < iLast) {
      let took = false;
      for (let j = iLast; j > i + 1; j--) {
        const line = rasterLine(r[i]!, r[j]!, 0);
        if (!line) continue;
        const used = new Set<number>([...tight, ...r.slice(j)]);
        let ok = true;
        for (let k = 1; k < line.length && ok; k++) {
          const he = halfEdgeOf(line[k - 1]!, line[k]!);
          if (he < 0 || (k < line.length - 1 && used.has(line[k]!)) || !stepOk(line[k - 1]!, line[k]!, he)) ok = false;
        }
        if (!ok || !(straightGroundCost(r[i]!, r[j]!) + riverCost(line, 0, line.length - 1) <= wayGroundCost(r, i, j) + riverCost(r, i, j))) continue;
        if (i === 0 && !carriesOn(a, line[1]!, r[1]!)) continue;
        if (j === r.length - 1 && !carriesOn(b, line[line.length - 2]!, r[r.length - 2]!)) continue;
        const prev = i === 0 ? intoStart : tight[tight.length - 2];
        if (prev !== undefined && prev >= 0 && dot(dirOf(prev, r[i]!), dirOf(r[i]!, line[1]!)) < (i === 0 ? MAX_STATION_TURN_COS : MAX_TURN_COS)) continue;
        const after = j === r.length - 1 ? nextAfter : r[j + 1];
        if (after !== undefined && after >= 0 && dot(dirOf(line[line.length - 2]!, r[j]!), dirOf(r[j]!, after)) < (j === r.length - 1 ? MAX_STATION_TURN_COS : MAX_TURN_COS)) continue;
        tight.push(...line.slice(1));
        i = j;
        took = true;
        break;
      }
      if (!took) tight.push(r[++i]!);
    }
    tight.push(...r.slice(iLast + 1));
    if (new Set(tight).size === tight.length) r.splice(0, r.length, ...tight);
  }
  return { r };
}

export type SquarePath = ReturnType<typeof squarePath>;
