import { describe, expect, it } from 'vitest';
import { haversineMeters, lonLatToMercatorNormalized, type Route, type Settlement, type WorldState } from '@fantasy-maps/core';
import { railPlanReportFor, rebuildTransportNetworks } from '../src/index.js';
import { findNearestCell } from '../src/voronoi-geom.js';
import { CALIBRATION_WORLDS } from './helpers/golden-worlds.js';
import { RAIL_WORLDS, railWorld } from './helpers/rail-worlds.js';

/**
 * The rail network is a set of lines through stations (rail rework, design §10):
 * stations are existing settlements, one route per stretch of track between two consecutive
 * stations, tracks meet only at stations, and lines call at the towns they pass. (Which pieces a
 * network may be in is in rail-economics.test.ts: one grows from every capital, and they join later.)
 */

const cache = new Map<string, WorldState>();
const world = (name: string): WorldState => {
  let w = cache.get(name);
  if (!w) {
    w = CALIBRATION_WORLDS[name]!();
    cache.set(name, w);
  }
  return w;
};

const railOf = (w: WorldState): Route[] => w.routes.filter((r) => r.medium === 'rail');

function trackNeighbours(rail: readonly Route[]): Map<number, Set<number>> {
  const adj = new Map<number, Set<number>>();
  const link = (u: number, v: number) => {
    let s = adj.get(u);
    if (!s) adj.set(u, (s = new Set()));
    s.add(v);
  };
  for (const r of rail) {
    for (let i = 0; i + 1 < r.cellPath.length; i++) {
      link(r.cellPath[i]!, r.cellPath[i + 1]!);
      link(r.cellPath[i + 1]!, r.cellPath[i]!);
    }
  }
  return adj;
}

function stationsOf(rail: readonly Route[]): Set<number> {
  const out = new Set<number>();
  for (const r of rail) {
    out.add(r.fromSettlementId);
    out.add(r.toSettlementId);
  }
  return out;
}

const names = Object.keys(CALIBRATION_WORLDS);

/**
 * The junction a triangle's chord stretch bypasses: a station it passes that is the far end of a
 * stretch from each of its two stations (the two lines the chord joins), and only for a stretch that
 * marks the track it shares (`sharedSpans`). Undefined for every other stretch.
 */
function chordJunction(r: Route, rail: readonly Route[], byId: ReadonlyMap<number, Settlement>): number | undefined {
  if (!r.sharedSpans || r.sharedSpans.length === 0) return undefined;
  const meets = (a: number, b: number): boolean => rail.some((o) => (o.fromSettlementId === a && o.toSettlementId === b) || (o.fromSettlementId === b && o.toSettlementId === a));
  for (let i = 1; i + 1 < r.cellPath.length; i++) {
    const s = [...byId.values()].find((x) => x.cellId === r.cellPath[i]);
    if (s && meets(s.id, r.fromSettlementId) && meets(s.id, r.toSettlementId)) return s.cellId;
  }
  return undefined;
}

describe('rail network: lines through stations', () => {
  it.each(names)('%s: tracks join or part only at a settlement (no fork in open country)', (name) => {
    const w = world(name);
    const settlementCells = new Set(w.settlements.map((s) => s.cellId));
    const forks: number[] = [];
    for (const [cell, nbs] of trackNeighbours(railOf(w))) {
      if (nbs.size >= 3 && !settlementCells.has(cell)) forks.push(cell);
    }
    expect(forks).toEqual([]);
  }, 300_000);

  // Owner ruling 2026-11-19: a triangle at a junction is wanted, and trains share track outside
  // stations. A triangle's chord stretch runs from the station beyond the junction on one line to
  // the one beyond it on the other, on those lines' track either side of the chord: it passes the
  // junction it bypasses and no other settlement, and shares track only with those two lines.
  it.each(names)('%s: every rail route runs from its station to the next, passing no settlement between (a triangle chord passes only its junction)', (name) => {
    const w = world(name);
    const byId = new Map(w.settlements.map((s) => [s.id, s]));
    const settlementCells = new Set(w.settlements.map((s) => s.cellId));
    const rail = railOf(w);
    const bad: string[] = [];
    for (const r of rail) {
      const p = r.cellPath;
      if (p[0] !== byId.get(r.fromSettlementId)!.cellId) bad.push(`route ${r.id} does not start at its station`);
      if (p[p.length - 1] !== byId.get(r.toSettlementId)!.cellId) bad.push(`route ${r.id} does not end at its station`);
      const junction = chordJunction(r, rail, byId);
      for (let i = 1; i + 1 < p.length; i++) {
        if (settlementCells.has(p[i]!) && p[i] !== junction) bad.push(`route ${r.id} passes settlement cell ${p[i]}`);
      }
    }
    expect(bad).toEqual([]);
  }, 300_000);

  it.each(names)('%s: no two rail routes join the same two stations or share track outside a station', (name) => {
    const w = world(name);
    const settlementCells = new Set(w.settlements.map((s) => s.cellId));
    const pairs = new Map<string, number>();
    const cellOwner = new Map<number, number>();
    const bad: string[] = [];
    const rail = railOf(w);
    const byId = new Map(w.settlements.map((s) => [s.id, s]));
    for (const r of rail) {
      const key = `${Math.min(r.fromSettlementId, r.toSettlementId)}-${Math.max(r.fromSettlementId, r.toSettlementId)}`;
      if (pairs.has(key)) bad.push(`routes ${pairs.get(key)} and ${r.id} both join ${key}`);
      pairs.set(key, r.id);
      // A triangle's chord stretch shares track with the two lines it joins (checked below).
      if (chordJunction(r, rail, byId) !== undefined) continue;
      for (const c of r.cellPath) {
        if (settlementCells.has(c)) continue;
        const owner = cellOwner.get(c);
        if (owner !== undefined && owner !== r.id) bad.push(`cell ${c} is on routes ${owner} and ${r.id}`);
        cellOwner.set(c, r.id);
      }
    }
    // Each chord stretch's track off the chord is its two lines' track and no other route's.
    for (const r of rail) {
      const j = chordJunction(r, rail, byId);
      if (j === undefined) continue;
      const jId = w.settlements.find((s) => s.cellId === j)!.id;
      const lines = new Set(
        rail
          .filter((o) => o !== r && [o.fromSettlementId, o.toSettlementId].includes(jId) && [o.fromSettlementId, o.toSettlementId].some((x) => x === r.fromSettlementId || x === r.toSettlementId))
          .map((o) => o.id),
      );
      for (const c of r.cellPath) {
        if (settlementCells.has(c)) continue;
        const owner = cellOwner.get(c);
        if (owner !== undefined && !lines.has(owner)) bad.push(`cell ${c} is on routes ${owner} and chord ${r.id}`);
      }
    }
    expect(bad).toEqual([]);
  }, 300_000);

  it.each(names)('%s: a settlement next to the track is a station on it (a line calls or stays clear)', (name) => {
    const w = world(name);
    const rail = railOf(w);
    const track = trackNeighbours(rail);
    const stations = stationsOf(rail);
    const { mesh } = w;
    const passedBy: string[] = [];
    for (const s of w.settlements) {
      if (stations.has(s.id)) continue;
      if (track.has(s.cellId)) passedBy.push(`${s.name} is on the track but not a station`);
      for (let k = mesh.cellNeighborOffsets[s.cellId]!; k < mesh.cellNeighborOffsets[s.cellId + 1]!; k++) {
        if (track.has(mesh.cellNeighborIds[k]!)) {
          passedBy.push(`${s.name} (${s.administrativeTier}) lies next to track with no station`);
          break;
        }
      }
    }
    expect(passedBy).toEqual([]);
  }, 300_000);

});

describe('rail network: paved road is all rail reads of a road', () => {
  it('with the same paved roads, changing which other roads are cart roads and which are trails does not change where rail goes', () => {
    const w = structuredClone(world('continents-2026'));
    const before = railOf(w).map((r) => [r.fromSettlementId, r.toSettlementId, Array.from(r.cellPath)]);
    expect(before.length).toBeGreaterThan(0);
    let swapped = 0;
    for (const r of w.routes) {
      if (r.medium !== 'land' || r.surface === 'paved-road') continue;
      r.surface = r.surface === 'trail' ? 'unpaved-road' : 'trail';
      swapped++;
    }
    expect(swapped).toBeGreaterThan(0);
    rebuildTransportNetworks(w, 'rail');
    const after = railOf(w).map((r) => [r.fromSettlementId, r.toSettlementId, Array.from(r.cellPath)]);
    expect(after).toEqual(before);
  }, 300_000);
});

describe('rail network: pinned routes', () => {
  it('a pinned rail route is kept exactly when rail is rebuilt with rail on', () => {
    const w = structuredClone(world('continents-2026'));
    const pinned = railOf(w)[0]!;
    pinned.pinned = true;
    const snapshot = JSON.stringify({ ...pinned, cellPath: Array.from(pinned.cellPath), coordinates: Array.from(pinned.coordinates) });
    rebuildTransportNetworks(w, 'rail');
    const kept = w.routes.find((r) => r.id === pinned.id)!;
    expect(kept).toBeDefined();
    expect(JSON.stringify({ ...kept, cellPath: Array.from(kept.cellPath), coordinates: Array.from(kept.coordinates) })).toBe(snapshot);
    // No new rail route repeats the pinned route's station pair.
    const key = (r: Route) => `${Math.min(r.fromSettlementId, r.toSettlementId)}-${Math.max(r.fromSettlementId, r.toSettlementId)}`;
    expect(railOf(w).filter((r) => key(r) === key(pinned))).toHaveLength(1);
  }, 300_000);
});

// ---------------------------------------------------------------------------------------------
// Stage 2 is the track (spec docs/superpowers/specs/2026-11-20-rail-free-alignment-design.md, goal
// 5 and "What is decided"): a stretch's cells are the cells its drawn track passes through, in
// order; there is never a fallback to cell centres.
// ---------------------------------------------------------------------------------------------

/**
 * The cells a polyline (lon/lat pairs) passes through, in order, with the metres of it inside each
 * visit. Cells are the nearest mesh sites in lon/lat, so each is convex: a straight segment between
 * two points goes directly from one point's cell to the other's unless a third site is nearer where
 * it crosses their bisector, and then it passes through that one between (found exactly, not by
 * sampling).
 */
function cellsWalked(w: WorldState, coords: ArrayLike<number>): Array<{ cell: number; meters: number }> {
  const R = w.meta.planetRadiusMeters;
  const { mesh } = w;
  const out: Array<{ cell: number; meters: number }> = [];
  const visit = (cell: number, from: [number, number], to: [number, number]): void => {
    const m = haversineMeters(from[0], from[1], to[0], to[1], R);
    const last = out[out.length - 1];
    if (last && last.cell === cell) last.meters += m;
    else out.push({ cell, meters: m });
  };
  const walk = (p: [number, number], cp: number, q: [number, number], cq: number, depth: number): void => {
    if (cp === cq) return visit(cp, p, q);
    const [ax, ay] = [mesh.cellLon[cp]!, mesh.cellLat[cp]!];
    const [cx, cy] = [mesh.cellLon[cq]!, mesh.cellLat[cq]!];
    const [dx, dy] = [q[0] - p[0], q[1] - p[1]];
    const den = 2 * (dx * (cx - ax) + dy * (cy - ay));
    const t = Math.abs(den) > 1e-24 ? Math.max(0, Math.min(1, (cx * cx + cy * cy - ax * ax - ay * ay - 2 * (p[0] * (cx - ax) + p[1] * (cy - ay))) / den)) : 0.5;
    const x: [number, number] = [p[0] + t * dx, p[1] + t * dy];
    const m = findNearestCell(mesh, x[0], x[1], cp);
    if (m === cp || m === cq || depth > 40) {
      visit(cp, p, x);
      visit(cq, x, q);
      return;
    }
    walk(p, cp, x, m, depth + 1);
    walk(x, m, q, cq, depth + 1);
  };
  let prev: [number, number] = [coords[0]!, coords[1]!];
  let cPrev = findNearestCell(mesh, prev[0], prev[1], 0);
  out.push({ cell: cPrev, meters: 0 });
  for (let k = 2; k + 1 < coords.length; k += 2) {
    const next: [number, number] = [coords[k]!, coords[k + 1]!];
    const cNext = findNearestCell(mesh, next[0], next[1], cPrev);
    walk(prev, cPrev, next, cNext, 0);
    prev = next;
    cPrev = cNext;
  }
  return out;
}

const neighbours = (w: WorldState, a: number, b: number): boolean => {
  for (let k = w.mesh.cellNeighborOffsets[a]!; k < w.mesh.cellNeighborOffsets[a + 1]!; k++) if (w.mesh.cellNeighborIds[k] === b) return true;
  return false;
};

const railNames = Object.keys(RAIL_WORLDS);

describe('rail network: the laid line is the track', () => {
  // Every cell the drawn line runs through for 25 m or more is in the route's cells, and the route's
  // cells are cells it passes, in the order passed. A cell listed that the stored line (rounded to
  // Float32) misses must neighbour the listed cells either side: a corner the laid line clipped.
  it.each(railNames)("%s: every rail route's cells are the cells its drawn line passes through", (name) => {
    const w = railWorld(name);
    const bad: string[] = [];
    for (const r of railOf(w)) {
      if (r.sharedSpans && r.sharedSpans.length > 0) continue; // a triangle's chord rides two lines' track
      const walked = cellsWalked(w, r.coordinates);
      const path = Array.from(r.cellPath);
      for (let i = 0; i + 1 < path.length; i++) if (!neighbours(w, path[i]!, path[i + 1]!)) bad.push(`route ${r.id}: cells ${path[i]} and ${path[i + 1]} are not neighbours`);
      let j = 0;
      for (let i = 0; i < path.length; i++) {
        const c = path[i]!;
        let k = j;
        while (k < walked.length && walked[k]!.cell !== c) k++;
        if (k < walked.length) {
          j = k + 1;
          continue;
        }
        const clipped = i > 0 && i + 1 < path.length && neighbours(w, path[i - 1]!, c) && neighbours(w, c, path[i + 1]!);
        if (!clipped) bad.push(`route ${r.id}: cell ${c} is not passed by its line (in order)`);
      }
      const listed = new Set(path);
      for (const v of walked) if (v.meters >= 25 && !listed.has(v.cell)) bad.push(`route ${r.id}: its line runs ${Math.round(v.meters)} m through cell ${v.cell}, which is not in its cells`);
    }
    expect(bad).toEqual([]);
  }, 900_000);

  // Review Focus 4: the same seed gives byte-identical routes, whatever the order of Map iteration,
  // across two runs in one process (a rail rebuild equals a fresh generation).
  it('the same seed lays byte-identical rail twice in one process', () => {
    const base = railWorld('continents-2026');
    const once = structuredClone(base);
    const twice = structuredClone(base);
    rebuildTransportNetworks(once, 'rail');
    rebuildTransportNetworks(twice, 'rail');
    const dump = (x: WorldState): string =>
      JSON.stringify(
        railOf(x).map((r) => ({ ...r, cellPath: Array.from(r.cellPath), coordinates: Array.from(r.coordinates) })),
      );
    expect(railOf(once).length).toBeGreaterThan(0);
    expect(dump(twice)).toBe(dump(once));
    expect(dump(once)).toBe(dump(base));
  }, 900_000);

  // Spec "Settled after the builder check", when stage 2 fails: widen the band, then bar the stage 1
  // step nearest the failure and plan stage 1 again; there is never a fallback to cell centres. A
  // line drawn through centres bends at them (a smoothed staircase of cells); a freely laid line
  // bends only on its curves, drawn every 5° at most.
  it('a line stage 2 cannot lay is planned again without the step it failed on, never laid through centres', () => {
    const withFailures = railNames.filter((n) => (railPlanReportFor(railWorld(n))?.alignmentFailures ?? []).length > 0);
    expect(withFailures.length, 'a rail world where stage 2 failed on some step').toBeGreaterThan(0);
    const bad: string[] = [];
    for (const name of withFailures) {
      const w = railWorld(name);
      const R = w.meta.planetRadiusMeters;
      for (const r of railOf(w)) {
        const c = r.coordinates;
        const n = c.length / 2;
        let hint = r.cellPath[0]!;
        for (let k = 1; k + 1 < n; k++) {
          hint = findNearestCell(w.mesh, c[2 * k]!, c[2 * k + 1]!, hint);
          const d = haversineMeters(c[2 * k]!, c[2 * k + 1]!, w.mesh.cellLon[hint]!, w.mesh.cellLat[hint]!, R);
          if (d > 1000) continue;
          const [ax, ay] = lonLatToMercatorNormalized(c[2 * k - 2]!, c[2 * k - 1]!);
          const [bx, by] = lonLatToMercatorNormalized(c[2 * k]!, c[2 * k + 1]!);
          const [cx, cy] = lonLatToMercatorNormalized(c[2 * k + 2]!, c[2 * k + 3]!);
          const l1 = Math.hypot(bx - ax, by - ay);
          const l2 = Math.hypot(cx - bx, cy - by);
          if (l1 < 1e-12 || l2 < 1e-12) continue;
          const cos = ((bx - ax) * (cx - bx) + (by - ay) * (cy - by)) / (l1 * l2);
          const deg = (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI;
          if (deg > 20) bad.push(`${name} route ${r.id}: bends ${deg.toFixed(1)}° ${Math.round(d)} m from the centre of cell ${hint}`);
        }
      }
    }
    expect(bad).toEqual([]);
  }, 900_000);
});
