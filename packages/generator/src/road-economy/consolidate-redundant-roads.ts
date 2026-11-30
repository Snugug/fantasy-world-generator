// `consolidateRedundantRoads`, `bendLinesThroughTowns`, `medianEdgeKmByCache`, `medianDryEdgeKm`, `SMALL_LOOP_EDGES`.
import { buildCost, type LandLink, type LandNetwork, type RoadSurface } from '../land-network.js';
import { MinHeap } from '../min-heap.js';
import { getRouteSpatialCache, halfEdgeIndex, isDryLandCell, roadEdgeKey } from '../road-graph.js';
import { REDUNDANT_DETOUR_RATIO, SURFACE_RANK, surfaceOf } from './build-transport.js';
import { buildEdgeUsers, edgeKeysOf, moveLink, settleSurfaces } from './find-upgrade-line.js';
import { withoutLoops } from './run-paved-step.js';
import { meshStep, throughTownsOnTheWay } from './through-towns-on-the-way.js';
import type { WorldState } from '@fantasy-maps/core';

/**
 * Fix round 1, rule 1 after the fact: a later line can make a stretch of an earlier one redundant.
 * Link lines are cut at settlement cells and where the surface or the lowest-id link using an edge
 * changes (as emitted routes are). A road stretch whose ends are joined by other road of its surface or better no longer than
 * REDUNDANT_DETOUR_RATIO times the stretch is given up: every link running all of it moves onto the
 * other road and what no link uses any more goes back to trail (no one pays its upkeep). The other road may include cart road
 * that can be raised to the stretch's surface; it is raised (paving the existing road instead of
 * keeping a parallel one; this is not charged to any budget). Repeats until nothing changes.
 * Returns the number of stretches given up.
 */
export function consolidateRedundantRoads(state: WorldState, net: LandNetwork, riverThreshold: number): number {
  const dist = getRouteSpatialCache(state).halfEdgeDistMeters;
  const settlementCells = new Set(state.settlements.map((s) => s.cellId));
  const km = (u: number, v: number): number => dist[halfEdgeIndex(state, u, v)]! / 1000;
  let removed = 0;
  // Edges on some link line and their users: built once, and kept up as links are moved below.
  const users = buildEdgeUsers(net);
  const usersOf = users.usersOf;
  const linkById = users.linkById;
  for (let changed = true; changed; ) {
    changed = false;
    for (const link of [...net.links].sort((x, y) => x.id - y.id)) {
      const cells = link.cells;
      const cellKeys = edgeKeysOf(cells);
      const lowestUser = (key: string): number => {
        let low = Infinity;
        for (const id of usersOf.get(key)!) if (id < low) low = id;
        return low;
      };
      /** Whether edges k - 1 and k of the line differ in surface or in their lowest user. */
      const differ = (k: number): boolean => {
        const before = cellKeys[k - 1]!;
        const after = cellKeys[k]!;
        return (net.surfaceOfEdge.get(before) ?? 'trail') !== (net.surfaceOfEdge.get(after) ?? 'trail') || lowestUser(before) !== lowestUser(after);
      };
      const isBreak = (k: number): boolean =>
        k === 0 ||
        k === cells.length - 1 ||
        settlementCells.has(cells[k]!) ||
        differ(k);
      let start = 0;
      for (let k = 1; k < cells.length && !changed; k++) {
        if (!isBreak(k)) continue;
        const a = start;
        start = k;
        const stretch = cells.slice(a, k + 1);
        const keys = stretch.slice(1).map((c, j) => roadEdgeKey(stretch[j]!, c));
        const surface = net.surfaceOfEdge.get(keys[0]!) ?? 'trail';
        if (surface === 'trail') continue;
        if (keys.some((key) => net.pinnedEdges.has(key))) continue;
        let len = 0;
        for (let j = 0; j < stretch.length - 1; j++) len += km(stretch[j]!, stretch[j + 1]!);
        const own = new Set(keys);
        const from = stretch[0]!;
        const to = stretch[stretch.length - 1]!;
        if (from === to) continue;
        const limit = REDUNDANT_DETOUR_RATIO * len * (1 + 1e-12);
        const best = new Map<number, number>([[from, 0]]);
        const prev = new Map<number, number>();
        const heap = new MinHeap();
        heap.push(from, 0);
        let reached = false;
        while (heap.size > 0) {
          const { id: c, key } = heap.pop()!;
          if (key > best.get(c)!) continue;
          if (c === to) {
            reached = true;
            break;
          }
          for (const nb of net.roadGraph.nodeNeighbors.get(c) ?? []) {
            const ek = roadEdgeKey(c, nb);
            const sf = net.surfaceOfEdge.get(ek) ?? 'trail';
            if (own.has(ek) || sf === 'trail' || net.pinnedEdges.has(ek)) continue;
            // Cart road may stand in for a paved stretch if it could be paved: the links move onto it
            // and it is paved (not charged: it replaces a road the state already keeps).
            if (SURFACE_RANK[sf] < SURFACE_RANK[surface]) {
              if (!Number.isFinite(buildCost(state, c, nb, halfEdgeIndex(state, c, nb), surface, riverThreshold))) continue;
            }
            const d = key + km(c, nb);
            if (d > limit || d >= (best.get(nb) ?? Infinity)) continue;
            best.set(nb, d);
            prev.set(nb, c);
            heap.push(nb, d);
          }
        }
        if (!reached) continue;
        const alt = [to];
        while (alt[alt.length - 1] !== from) alt.push(prev.get(alt[alt.length - 1]!)!);
        alt.reverse();
        // Rule 2 comes first: never move a line onto road that passes next to a town without entering it.
        const onAlt = new Set(alt);
        const skirts = alt.slice(1, -1).some((c) => {
          for (let q = state.mesh.cellNeighborOffsets[c]!; q < state.mesh.cellNeighborOffsets[c + 1]!; q++) {
            const nb = state.mesh.cellNeighborIds[q]!;
            if (settlementCells.has(nb) && !onAlt.has(nb)) return true;
          }
          return false;
        });
        if (skirts) continue;
        /** True when `town` has an edge of the stretch's surface or better used by a link other than `except` (and not in the stretch). */
        const spurStays = (town: number, except: number): boolean => {
          for (const nb of net.roadGraph.nodeNeighbors.get(town) ?? []) {
            const ek = roadEdgeKey(town, nb);
            if (own.has(ek) || SURFACE_RANK[net.surfaceOfEdge.get(ek) ?? 'trail'] < SURFACE_RANK[surface]) continue;
            const users = usersOf.get(ek);
            if (users && [...users].some((id) => id !== except)) return true;
          }
          return false;
        };
        const allPaved = (line: readonly number[]): boolean =>
          line.slice(1).every((c, q) => {
            const ek = roadEdgeKey(line[q]!, c);
            return (own.has(ek) ? surface : surfaceOf(net, line[q]!, c)) === 'paved-road' || (alt.includes(line[q]!) && alt.includes(c) && surface === 'paved-road');
          });
        const passesNext = (line: readonly number[], town: number): boolean =>
          line.slice(1, -1).some((c) => meshStep(state, c, town) >= 0);
        // Every link running a whole stretch moves onto the other road. A line that would then visit
        // a cell twice drops the loop between the two visits, so it stays a simple path.
        const planMoves = (
          give: readonly number[],
          take: readonly number[],
        ): Array<{ user: LandLink; cells: number[] }> | null => {
          const giveKeys = give.slice(1).map((c, q) => roadEdgeKey(give[q]!, c));
          const users = usersOf.get(giveKeys[0]!);
          if (!users) return null;
          const whole = [...users].filter((id) => giveKeys.every((key) => usersOf.get(key)?.has(id)));
          if (whole.length === 0) return null;
          const out: Array<{ user: LandLink; cells: number[] }> = [];
          for (const id of whole.sort((x, y) => x - y)) {
            const user = linkById.get(id)!;
            const i = user.cells.indexOf(give[0]!);
            const j = user.cells.indexOf(give[give.length - 1]!);
            if (i < 0 || j < 0 || Math.abs(i - j) !== give.length - 1) return null;
            const lo = Math.min(i, j);
            const hi = Math.max(i, j);
            const middle = i < j ? take : [...take].reverse();
            const moved = withoutLoops([...user.cells.slice(0, lo), ...middle, ...user.cells.slice(hi + 1)]);
            // A line keeps every town it went through (rule 2), unless the town stays on road by a
            // spur another link still uses and the moved line does not then pass next to it paved.
            const kept = new Set(moved);
            const dropped = user.cells.filter((c) => settlementCells.has(c) && !kept.has(c));
            if (dropped.some((town) => !spurStays(town, user.id) || (allPaved(moved) && passesNext(moved, town)))) return null;
            out.push({ user, cells: moved });
          }
          return out;
        };
        let moves = planMoves(stretch, alt);
        let take: readonly number[] = alt;
        let give: readonly string[] = keys;
        if (!moves) {
          // The stretch goes through a town the other road skirts: keep the stretch and give up the
          // other road instead, when it is one stretch of the same surface run by whole links.
          const altKeys = alt.slice(1).map((c, q) => roadEdgeKey(alt[q]!, c));
          const sameSurface = altKeys.every((key) => net.surfaceOfEdge.get(key) === surface && !net.pinnedEdges.has(key));
          const reverse = sameSurface ? planMoves(alt, stretch) : null;
          if (!reverse) continue;
          moves = reverse;
          take = stretch;
          give = altKeys;
        }
        for (let q = 0; q < take.length - 1; q++) {
          const ek = roadEdgeKey(take[q]!, take[q + 1]!);
          if (SURFACE_RANK[net.surfaceOfEdge.get(ek) ?? 'trail'] < SURFACE_RANK[surface]) net.surfaceOfEdge.set(ek, surface);
        }
        const before = new Set<string>(give);
        for (const m of moves) {
          for (let q = 0; q < m.user.cells.length - 1; q++) before.add(roadEdgeKey(m.user.cells[q]!, m.user.cells[q + 1]!));
          moveLink(users, m.user, m.cells);
        }
        settleSurfaces(net, before, users);
        removed++;
        changed = true;
      }
      if (changed) break;
    }
  }
  return removed;
}

/**
 * Fix round 1, rule 2 after the fact: a town that gained road after a line was built beside it. Every
 * stretch of road on a link line is bent through the towns it passes next to (`throughTownsOnTheWay`);
 * the new steps are raised to the lowest surface of the stretch they replace (only where that is
 * buildable) and road no link uses any more goes back to trail. Not charged to any budget: the bends
 * are a few cells. Returns the number of lines bent.
 */
export function bendLinesThroughTowns(state: WorldState, net: LandNetwork, riverThreshold: number): number {
  const settlementCells = new Set(state.settlements.map((s) => s.cellId));
  let bent = 0;
  for (const link of [...net.links].sort((a, b) => a.id - b.id)) {
    // A link may only bend (and raise new steps) up to its own lowest surface: a trail link that
    // borrows a paved stretch from another link must never invent unowned paved detour edges.
    let linkTier: RoadSurface = 'paved-road';
    for (let k = 0; k < link.cells.length - 1; k++) {
      const sf = net.surfaceOfEdge.get(roadEdgeKey(link.cells[k]!, link.cells[k + 1]!)) ?? 'trail';
      if (SURFACE_RANK[sf] < SURFACE_RANK[linkTier]) linkTier = sf;
    }
    if (linkTier === 'trail') continue;
    // Only stretches of road are bent; the legs take the lowest surface of the stretch they replace,
    // capped at the link's own surface.
    const windowTier = (p: readonly number[], a: number, b: number): RoadSurface | null => {
      let t: RoadSurface = linkTier;
      for (let k = a; k < b; k++) {
        const key = roadEdgeKey(p[k]!, p[k + 1]!);
        if (net.pinnedEdges.has(key)) return null;
        const sf = net.surfaceOfEdge.get(key) ?? 'trail';
        if (SURFACE_RANK[sf] < SURFACE_RANK[t]) t = sf;
      }
      return t === 'trail' ? null : t;
    };
    const { path: cells, raised } = throughTownsOnTheWay(
      state,
      net,
      link.cells,
      settlementCells,
      (u, v, i, t) =>
        t !== 'trail' &&
        (SURFACE_RANK[surfaceOf(net, u, v)] >= SURFACE_RANK[t] || Number.isFinite(buildCost(state, u, v, i, t, riverThreshold))),
      windowTier,
    );
    if (raised.size === 0) continue;
    const before = link.cells;
    net.roadGraph.addPath(cells);
    for (const [key, t] of raised) {
      if (SURFACE_RANK[net.surfaceOfEdge.get(key) ?? 'trail'] < SURFACE_RANK[t]) net.surfaceOfEdge.set(key, t);
    }
    link.cells = cells;
    settleSurfaces(net, before.slice(1).map((c, k) => roadEdgeKey(before[k]!, c)));
    bent++;
  }
  return bent;
}

/**
 * A loop of road shorter than this many median mesh edges round is a small loop: two roads a cell or
 * two apart (fix round 2). About 105 km on seed 2026 continents.
 */
export const SMALL_LOOP_EDGES = 7;

const medianEdgeKmByCache = new WeakMap<object, number>();

/** Median length (km) of a half-edge between two dry land cells. */
export function medianDryEdgeKm(state: WorldState): number {
  const spatial = getRouteSpatialCache(state);
  const hit = medianEdgeKmByCache.get(spatial);
  if (hit !== undefined) return hit;
  const { mesh } = state;
  const all: number[] = [];
  for (let u = 0; u < mesh.cellCount; u++) {
    if (!isDryLandCell(state, u)) continue;
    for (let i = mesh.cellNeighborOffsets[u]!; i < mesh.cellNeighborOffsets[u + 1]!; i++) {
      if (isDryLandCell(state, mesh.cellNeighborIds[i]!)) all.push(spatial.halfEdgeDistMeters[i]!);
    }
  }
  all.sort((x, y) => x - y);
  const km = all.length > 0 ? all[all.length >> 1]! / 1000 : 0;
  medianEdgeKmByCache.set(spatial, km);
  return km;
}
