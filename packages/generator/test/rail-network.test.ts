import { describe, expect, it } from 'vitest';
import type { Route, Settlement, WorldState } from '@fantasy-maps/core';
import { rebuildTransportNetworks } from '../src/index.js';
import { CALIBRATION_WORLDS } from './helpers/golden-worlds.js';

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
