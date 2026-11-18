import { describe, expect, it } from 'vitest';
import type { Route, WorldState } from '@fantasy-maps/core';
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

  it.each(names)('%s: every rail route runs from its station to the next, passing no settlement between', (name) => {
    const w = world(name);
    const byId = new Map(w.settlements.map((s) => [s.id, s]));
    const settlementCells = new Set(w.settlements.map((s) => s.cellId));
    const bad: string[] = [];
    for (const r of railOf(w)) {
      const p = r.cellPath;
      if (p[0] !== byId.get(r.fromSettlementId)!.cellId) bad.push(`route ${r.id} does not start at its station`);
      if (p[p.length - 1] !== byId.get(r.toSettlementId)!.cellId) bad.push(`route ${r.id} does not end at its station`);
      for (let i = 1; i + 1 < p.length; i++) {
        if (settlementCells.has(p[i]!)) bad.push(`route ${r.id} passes settlement cell ${p[i]}`);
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
    for (const r of railOf(w)) {
      const key = `${Math.min(r.fromSettlementId, r.toSettlementId)}-${Math.max(r.fromSettlementId, r.toSettlementId)}`;
      if (pairs.has(key)) bad.push(`routes ${pairs.get(key)} and ${r.id} both join ${key}`);
      pairs.set(key, r.id);
      for (const c of r.cellPath) {
        if (settlementCells.has(c)) continue;
        const owner = cellOwner.get(c);
        if (owner !== undefined && owner !== r.id) bad.push(`cell ${c} is on routes ${owner} and ${r.id}`);
        cellOwner.set(c, r.id);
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
