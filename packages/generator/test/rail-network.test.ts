import { describe, expect, it } from 'vitest';
import type { Route, Settlement, WorldState } from '@fantasy-maps/core';
import { rebuildTransportNetworks } from '../src/index.js';
import { railPlanReportFor } from '../src/rail.js';
import { forgetGround } from '../src/terrain-ground.js';
import { findNearestCell } from '../src/voronoi-geom.js';
import { CALIBRATION_WORLDS } from './helpers/golden-worlds.js';
import { railWorld as world, smallRailWorld } from './helpers/rail-worlds.js';

/**
 * The rail network is a set of lines through stations (rail rework, design §10):
 * stations are existing settlements, one route per stretch of track between two consecutive
 * stations, and lines call at the towns they pass. Tracks meet at stations, or at a junction in open
 * country where a branch leaves the track it ran out on (owner, 2026-11-21: "tracks only meeting at
 * stations is strictly wrong"); the branch marks the track it shares (`sharedSpans`). (Which pieces a
 * network may be in is in rail-economics.test.ts: one grows from every capital, and they join later.)
 */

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

/** Every step of track (cell to cell) of the routes other than `r`. */
function stepsOfOthers(r: Route, rail: readonly Route[]): Set<string> {
  const out = new Set<string>();
  for (const o of rail) {
    if (o === r) continue;
    for (let i = 0; i + 1 < o.cellPath.length; i++) {
      const [u, v] = [o.cellPath[i]!, o.cellPath[i + 1]!];
      out.add(u < v ? `${u}:${v}` : `${v}:${u}`);
    }
  }
  return out;
}

/**
 * Where a route marked as sharing track runs on another's: for each run it marks shared at one of its
 * ends, the cells its drawn line lies in along that run, and the cell holding the run's far point
 * (the junction, where its own track goes on).
 */
function sharedRuns(w: WorldState, r: Route, others?: ReadonlySet<string>): { cells: Set<number>; junctions: number[] } {
  const cells = new Set<number>();
  const junctions: number[] = [];
  const c = r.coordinates;
  const last = c.length / 2 - 1;
  for (const [a0, b0] of r.sharedSpans ?? []) {
    const lo = Math.min(a0, b0);
    const hi = Math.max(a0, b0);
    if (lo !== 0 && hi !== last) continue;
    let hint = r.cellPath[lo === 0 ? 0 : r.cellPath.length - 1]!;
    for (let k = lo; k <= hi; k++) {
      // Sampled between points too: a straight piece may cross a cell with no point inside it.
      const steps = k < hi ? 8 : 1;
      for (let s = 0; s < steps; s++) {
        const t = s / steps;
        const x = c[2 * k]! + (k < hi ? (c[2 * k + 2]! - c[2 * k]!) * t : 0);
        const y = c[2 * k + 1]! + (k < hi ? (c[2 * k + 3]! - c[2 * k + 1]!) * t : 0);
        hint = findNearestCell(w.mesh, x, y, hint);
        cells.add(hint);
      }
    }
    // And by the cells: from that end, the route's cells while its steps are another route's too.
    if (others) {
      const order = lo === 0 ? [...r.cellPath] : [...r.cellPath].reverse();
      for (let i = 0; i + 1 < order.length; i++) {
        const [u, v] = [order[i]!, order[i + 1]!];
        if (!others.has(u < v ? `${u}:${v}` : `${v}:${u}`)) break;
        cells.add(u).add(v);
      }
    }
    const j = lo === 0 ? hi : lo;
    if (lo === 0 ? hi < last : lo > 0) {
      const jc = findNearestCell(w.mesh, c[2 * j]!, c[2 * j + 1]!, hint);
      junctions.push(jc);
      // Where the track the branch leaves cuts the corner of the fork's cell, the junction is drawn
      // where it passes closest by: any cell of the branch whose reach takes in the junction point.
      for (const cell of r.cellPath) {
        const cx = w.mesh.cellLon[cell]!;
        const cy = w.mesh.cellLat[cell]!;
        let reach = 0;
        for (let q = w.mesh.cellVertexOffsets[cell]!; q < w.mesh.cellVertexOffsets[cell + 1]!; q++) {
          const v = w.mesh.cellVertexIds[q]!;
          reach = Math.max(reach, Math.hypot((w.mesh.vertexLon[v]! - cx) * Math.cos((cy * Math.PI) / 180), w.mesh.vertexLat[v]! - cy));
        }
        if (Math.hypot((c[2 * j]! - cx) * Math.cos((cy * Math.PI) / 180), c[2 * j + 1]! - cy) <= reach) junctions.push(cell);
      }
      // A branch may part from the track just beyond its station's platforms, still in the station's
      // cell, and run beside the track through the next cell (owner, 2026-11-22: Pakanaskia's line
      // "a more sweeping motion"; research, Rail curvature and station alignment: lines meet just
      // outside the station and run in together). The fork the cells show is then that next cell.
      if (w.settlements.some((s) => s.cellId === jc)) {
        const order = lo === 0 ? [...r.cellPath] : [...r.cellPath].reverse();
        const k = order.indexOf(jc);
        if (k >= 0 && k + 1 < order.length) junctions.push(order[k + 1]!);
      }
    }
  }
  return { cells, junctions };
}

describe('rail network: lines through stations', () => {
  it.each(names)('%s: tracks join or part only at a settlement or at a junction where a branch leaves the track it shares', (name) => {
    const w = world(name);
    const settlementCells = new Set(w.settlements.map((s) => s.cellId));
    const rail = railOf(w);
    // A junction: the cell where a branch's shared run of track ends and its own track begins.
    const junctions = new Set<number>();
    for (const r of rail) for (const j of sharedRuns(w, r).junctions) junctions.add(j);
    const bad: string[] = [];
    for (const [cell, nbs] of trackNeighbours(rail)) {
      if (nbs.size < 3 || settlementCells.has(cell)) continue;
      // A junction is a plain cell of track where one branch leaves: three tracks, no more.
      if (!junctions.has(cell)) bad.push(`fork at cell ${cell} with no branch leaving there`);
      else if (nbs.size > 3) bad.push(`junction cell ${cell} has ${nbs.size} tracks`);
    }
    expect(bad).toEqual([]);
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

  it.each(names)('%s: no two rail routes join the same two stations, and track outside a station is shared only where a route marks it shared', (name) => {
    const w = world(name);
    const settlementCells = new Set(w.settlements.map((s) => s.cellId));
    const pairs = new Map<string, number>();
    const bad: string[] = [];
    const rail = railOf(w);
    const ownTrack = new Map<string, number[]>();
    for (const r of rail) {
      const key = `${Math.min(r.fromSettlementId, r.toSettlementId)}-${Math.max(r.fromSettlementId, r.toSettlementId)}`;
      if (pairs.has(key)) bad.push(`routes ${pairs.get(key)} and ${r.id} both join ${key}`);
      pairs.set(key, r.id);
      // The cells of this route's own track: its cells outside stations, less those it marks as shared.
      const sharedCells = sharedRuns(w, r, stepsOfOthers(r, rail)).cells;
      for (const c of r.cellPath) {
        if (settlementCells.has(c) || sharedCells.has(c)) continue;
        const k = String(c);
        (ownTrack.get(k) ?? ownTrack.set(k, []).get(k)!).push(r.id);
      }
    }
    for (const [c, ids] of ownTrack) if (ids.length > 1) bad.push(`cell ${c} is the own track of routes ${ids.join(' and ')}`);
    expect(bad).toEqual([]);
  }, 300_000);

  it.each(names)('%s: a settlement next to the track is a station on it (a line calls or stays clear)', (name) => {
    const w = world(name);
    const rail = railOf(w);
    const track = trackNeighbours(rail);
    const stations = stationsOf(rail);
    const { mesh } = w;
    // A village beside the only way through, passed on the last try at joining two bordering
    // capitals (owner, 2026-11-27, Magderfurg): the plan report names it.
    const passedOnPurpose = new Set((railPlanReportFor(w)?.villagesPassed ?? []).flatMap((v) => v.villageIds));
    const passedBy: string[] = [];
    for (const s of w.settlements) {
      if (stations.has(s.id)) continue;
      if (passedOnPurpose.has(s.id) && s.administrativeTier === 'none' && s.population < 5_000 && !track.has(s.cellId)) continue;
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
    const w = structuredClone(smallRailWorld());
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
    const w = structuredClone(smallRailWorld());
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

  it('joins bordering capitals across a narrow isthmus when a village sits beside the only way through', () => {
    const w = structuredClone(smallRailWorld());
    const { mesh } = w;
    const { minLon, maxLon, minLat, maxLat } = w.meta.bounds;
    const midLat = (minLat + maxLat) / 2;
    const lonSpan = maxLon - minLon;
    // Walk a straight east–west corridor of mesh neighbours across the middle of the map.
    const startCell = findNearestCell(mesh, minLon + 0.08 * lonSpan, midLat);
    const endLon = minLon + 0.92 * lonSpan;
    const chain = [startCell];
    const onChain = new Set([startCell]);
    while (mesh.cellLon[chain[chain.length - 1]!]! < endLon && chain.length < 36) {
      const cur = chain[chain.length - 1]!;
      let best = -1;
      let bestScore = Infinity;
      for (let k = mesh.cellNeighborOffsets[cur]!; k < mesh.cellNeighborOffsets[cur + 1]!; k++) {
        const nb = mesh.cellNeighborIds[k]!;
        if (onChain.has(nb) || mesh.cellBoundaryFlags[nb]) continue;
        const dLon = mesh.cellLon[nb]! - mesh.cellLon[cur]!;
        if (dLon <= 0) continue;
        const score = Math.abs(mesh.cellLat[nb]! - midLat) * 4 - dLon;
        if (score < bestScore) {
          bestScore = score;
          best = nb;
        }
      }
      if (best < 0) break;
      chain.push(best);
      onChain.add(best);
    }
    expect(chain.length).toBeGreaterThanOrEqual(18);
    const isNb = (a: number, b: number): boolean => {
      for (let k = mesh.cellNeighborOffsets[a]!; k < mesh.cellNeighborOffsets[a + 1]!; k++) {
        if (mesh.cellNeighborIds[k] === b) return true;
      }
      return false;
    };
    let midIdx = -1;
    let sideVillageCell = -1;
    for (let i = 7; i < chain.length - 7 && sideVillageCell < 0; i++) {
      const c = chain[i]!;
      for (let k = mesh.cellNeighborOffsets[c]!; k < mesh.cellNeighborOffsets[c + 1]!; k++) {
        const nb = mesh.cellNeighborIds[k]!;
        if (onChain.has(nb) || mesh.cellBoundaryFlags[nb]) continue;
        if (chain.some((other) => other !== c && isNb(nb, other))) continue;
        midIdx = i;
        sideVillageCell = nb;
        break;
      }
    }
    expect(sideVillageCell).toBeGreaterThanOrEqual(0);

    w.cells.elevationMeters.fill(-100);
    w.cells.waterbodyId.fill(0);
    w.cells.polityId.fill(0);
    for (let i = 0; i < chain.length; i++) {
      const c = chain[i]!;
      w.cells.elevationMeters[c] = 40;
      w.cells.waterbodyId[c] = -1;
      w.cells.polityId[c] = i <= midIdx ? 1 : 2;
    }
    w.cells.elevationMeters[sideVillageCell] = 40;
    w.cells.waterbodyId[sideVillageCell] = -1;
    w.cells.polityId[sideVillageCell] = 1;
    forgetGround(w);

    const baseS = w.settlements[0]!;
    const mk = (id: number, name: string, cellId: number, polityId: number, tier: Settlement['administrativeTier'], pop: number): Settlement => ({
      ...structuredClone(baseS),
      id,
      name,
      cellId,
      lon: mesh.cellLon[cellId]!,
      lat: mesh.cellLat[cellId]!,
      polityId,
      population: pop,
      administrativeTier: tier,
      institutions: [],
      pinned: false,
    });
    w.polities = w.polities.slice(0, 2).map((p, idx) => ({
      ...p,
      id: idx + 1,
      capitalSettlementId: idx === 0 ? 2 : 4,
    }));
    const cWestPort = chain[0]!;
    const cWestCap = chain[4]!;
    const cEastCap = chain[chain.length - 5]!;
    const cEastPort = chain[chain.length - 1]!;
    w.settlements = [
      mk(1, 'Westport', cWestPort, 1, 'provincial', 45_000),
      mk(2, 'Westcap', cWestCap, 1, 'capital', 80_000),
      mk(3, 'Magderfurg', sideVillageCell, 1, 'none', 900),
      mk(4, 'Eastcap', cEastCap, 2, 'capital', 80_000),
      mk(5, 'Eastport', cEastPort, 2, 'provincial', 45_000),
    ];
    const mkPaved = (id: number, a: number, b: number, cells: number[]): Route => ({
      id,
      medium: 'land',
      surface: 'paved-road',
      fromSettlementId: a,
      toSettlementId: b,
      cellPath: new Uint32Array(cells),
      coordinates: new Float32Array(cells.flatMap((c) => [mesh.cellLon[c]!, mesh.cellLat[c]!])),
      lengthMeters: (cells.length - 1) * 50_000,
      traffic: { trade: 0.8, administrative: 0.5, pilgrimage: 0, military: 0 },
      pinned: false,
    });
    w.routes = [
      mkPaved(1, 1, 2, chain.slice(0, 5)),
      mkPaved(2, 2, 4, chain.slice(4, chain.length - 4)),
      mkPaved(3, 4, 5, chain.slice(chain.length - 5)),
    ];
    w.meta.params.transportTech.railMaturity = 1;
    rebuildTransportNetworks(w, 'rail');
    const rep = railPlanReportFor(w);
    expect(rep?.villagesPassed?.map((v) => v.villageIds)).toEqual([[3]]);
  });
});
