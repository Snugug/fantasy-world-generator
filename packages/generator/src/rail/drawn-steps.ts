// Steps of a plan that, as drawn, run too long underground or too steep in the open air.
import { haversineMeters } from '../det-geo.js';
import { RAIL_ECONOMICS, tunnelCapMeters } from '../rail-economics.js';
import { groundElevationAt } from '../terrain-ground.js';
import { findNearestCell } from '../voronoi-geom.js';
import { isDryLandCell } from './dry-land.js';
import { EARTHWORKS_METERS, type PairProfiles } from './plan-memo.js';
import { RAILWAY_ENGINEERING_RULES } from './rules.js';
import { groundProfileOfCellPair } from './step-ground.js';
import type { Route, TransportTechParams, WorldState } from '@fantasy-maps/core';

export function twinHalfEdge(state: WorldState, he: number): number {
  const { mesh } = state;
  let u = -1;
  // The half-edge's origin: the cell whose neighbour range holds it.
  let lo = 0;
  let hi = mesh.cellCount - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (mesh.cellNeighborOffsets[mid]! <= he) {
      u = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  const v = mesh.cellNeighborIds[he]!;
  for (let k = mesh.cellNeighborOffsets[v]!; k < mesh.cellNeighborOffsets[v + 1]!; k++) if (mesh.cellNeighborIds[k] === u) return k;
  return -1;
}

/**
 * For each drawn tunnel longer than the cap of the tunnels where it lies (the cap the planner holds a
 * step to, with its tolerance), the planned step with the greatest fall beside where the drawn line
 * crosses, under that tunnel, a step too steep to climb in the open. Barring it moves the line.
 * A crossing's tunnel is placed as `withTunnelSpans` places it.
 */
export function stepsTunnelledOverCap(
  state: WorldState,
  routes: ReadonlyArray<Route>,
  tech: TransportTechParams,
  barred: ReadonlySet<number>,
  pairProfiles: PairProfiles,
): number[] {
  const { mesh, cells } = state;
  const R = state.meta.planetRadiusMeters;
  const tunnellerCultures = new Set(
    state.cultures
      .filter((c) => (c.status ?? 'living') === 'living' && RAIL_ECONOMICS.tunnellerStyles.includes(c.architecturalStyle))
      .map((c) => c.id),
  );
  const tunnellerPolities = new Set(state.polities.filter((p) => tunnellerCultures.has(p.dominantCultureId)).map((p) => p.id));
  const out: number[] = [];
  for (const r of routes) {
    const spans = r.tunnelSpans;
    const path = r.cellPath;
    if (!spans || spans.length === 0 || !path || path.length < 2) continue;
    const c = r.coordinates;
    const n = c.length / 2;
    const along = new Float64Array(n);
    for (let k = 1; k < n; k++) along[k] = along[k - 1]! + haversineMeters(c[2 * k - 2]!, c[2 * k - 1]!, c[2 * k]!, c[2 * k + 1]!, R);
    // Every crossing of the drawn line from one cell to the next over ground too steep to climb in the open.
    const crossings: Array<{ from: number; to: number; cap: number; cells: [number, number] }> = [];
    let prev = findNearestCell(mesh, c[0]!, c[1]!, path[0]!);
    for (let k = 1; k < n; k++) {
      const next = findNearestCell(mesh, c[2 * k]!, c[2 * k + 1]!, prev);
      if (next === prev) continue;
      const u = prev;
      prev = next;
      if (!isDryLandCell(state, u) || !isDryLandCell(state, next)) continue;
      const piece = groundProfileOfCellPair(state, pairProfiles, u, next);
      if (!(piece.sustainedGrade > RAILWAY_ENGINEERING_RULES.rulingGradient) || !(piece.tunnelMeters > 0)) continue;
      const at = (along[k - 1]! + along[k]!) / 2;
      const upward = cells.elevationMeters[next]! >= cells.elevationMeters[u]!;
      const half = piece.lengthMeters / 2;
      const tunneller = tunnellerPolities.has(cells.polityId[u]!) || tunnellerPolities.has(cells.polityId[next]!);
      crossings.push({
        from: upward ? at + half - piece.tunnelMeters : at - half,
        to: upward ? at + half : at - half + piece.tunnelMeters,
        cap: tunnelCapMeters(tech.railMaturity, tunneller) * (1 + RAIL_ECONOMICS.tunnelCapTolerance),
        cells: [u, next],
      });
    }
    for (const [a, b] of spans) {
      const lo = along[Math.min(a, b)]!;
      const hi = along[Math.max(a, b)]!;
      const under = crossings.filter((x) => x.from <= hi + 1 && x.to >= lo - 1);
      if (under.length === 0 || hi - lo <= Math.max(...under.map((x) => x.cap))) continue;
      // The planned steps beside the crossing; where none can be barred (over water, or already barred), those a ring further out.
      let near = new Set<number>(under.flatMap((x) => x.cells));
      let best = -1;
      for (let ring = 0; ring < 3 && best < 0; ring++) {
        let bestFall = -1;
        for (let i = 0; i + 1 < path.length; i++) {
          const u = path[i]!;
          const v = path[i + 1]!;
          if (!near.has(u) && !near.has(v)) continue;
          // A step over water is a bridge; the planner prices only dry steps, so only those can be barred.
          if (!isDryLandCell(state, u) || !isDryLandCell(state, v)) continue;
          const fall = Math.abs(cells.elevationMeters[v]! - cells.elevationMeters[u]!);
          if (fall <= bestFall) continue;
          for (let h = mesh.cellNeighborOffsets[u]!; h < mesh.cellNeighborOffsets[u + 1]!; h++) {
            if (mesh.cellNeighborIds[h] === v && !barred.has(h)) {
              best = h;
              bestFall = fall;
            }
          }
        }
        const wider = new Set<number>(near);
        for (const u of near) for (let h = mesh.cellNeighborOffsets[u]!; h < mesh.cellNeighborOffsets[u + 1]!; h++) wider.add(mesh.cellNeighborIds[h]!);
        near = wider;
      }
      if (best >= 0) out.push(best);
    }
  }
  return out;
}

/**
 * For each drawn line that climbs faster than the ruling gradient on the ground the map shows
 * (earthworks allowed, over 2–30 km, outside its tunnels; the measure the drawing is held to), the
 * half-edge of its planned step with the greatest fall where it does so.
 */
export function stepsTooSteepAsDrawn(state: WorldState, routes: ReadonlyArray<Route>): number[] {
  const { mesh, cells } = state;
  const R = state.meta.planetRadiusMeters;
  const out: number[] = [];
  for (const r of routes) {
    const path = r.cellPath;
    if (!path || path.length < 2) continue;
    const c = r.coordinates;
    const n = c.length / 2;
    const tunnels = r.tunnelSpans ?? [];
    const inTunnel = (k: number): boolean => tunnels.some(([a, b]) => k >= Math.min(a, b) && k <= Math.max(a, b));
    const h: number[] = [];
    const at: number[] = [];
    const ok: boolean[] = [];
    const cellAt: number[] = [];
    let hint = path[0]!;
    for (let k = 0; k < n; k++) {
      const seg = k === 0 ? 0 : haversineMeters(c[2 * k - 2]!, c[2 * k - 1]!, c[2 * k]!, c[2 * k + 1]!, R);
      const steps = k === 0 ? 1 : Math.max(1, Math.ceil(seg / 1000));
      for (let s = 1; s <= steps; s++) {
        const t = s / steps;
        const lon = k === 0 ? c[0]! : c[2 * k - 2]! + (c[2 * k]! - c[2 * k - 2]!) * t;
        const lat = k === 0 ? c[1]! : c[2 * k - 1]! + (c[2 * k + 1]! - c[2 * k - 1]!) * t;
        at.push(k === 0 ? 0 : at[at.length - 1]! + seg / steps);
        h.push(Math.max(0, groundElevationAt(state, lon, lat)));
        ok.push(k === 0 ? !inTunnel(0) : !inTunnel(k - 1) && !inTunnel(k));
        hint = findNearestCell(mesh, Math.fround(lon), Math.fround(lat), hint);
        cellAt.push(hint);
      }
    }
    let worst = 0;
    let wi = -1;
    let wj = -1;
    for (let i = 0; i < h.length; i++) {
      if (!ok[i]) continue;
      for (let j = i + 1; j < h.length && ok[j]; j++) {
        const run = at[j]! - at[i]!;
        if (run > 30_000) break;
        if (run < 2000) continue;
        const g = Math.max(0, Math.abs(h[j]! - h[i]!) - 2 * EARTHWORKS_METERS) / run;
        if (g > worst) (worst = g), (wi = i), (wj = j);
      }
    }
    if (worst <= RAILWAY_ENGINEERING_RULES.rulingGradient) continue;
    const near = new Set<number>(cellAt.slice(wi, wj + 1));
    let best = -1;
    let bestFall = -1;
    for (let i = 0; i + 1 < path.length; i++) {
      const u = path[i]!;
      const v = path[i + 1]!;
      if (!near.has(u) && !near.has(v)) continue;
      const fall = Math.abs(cells.elevationMeters[v]! - cells.elevationMeters[u]!);
      if (fall <= bestFall) continue;
      for (let k = mesh.cellNeighborOffsets[u]!; k < mesh.cellNeighborOffsets[u + 1]!; k++) {
        if (mesh.cellNeighborIds[k] === v) {
          best = k;
          bestFall = fall;
        }
      }
    }
    if (best >= 0) out.push(best);
  }
  return out;
}
