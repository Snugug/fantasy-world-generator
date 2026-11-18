import { describe, expect, it } from 'vitest';
import type { Route, WorldState } from '@fantasy-maps/core';
import { rebuildTransportNetworks } from '../src/index.js';
import { bulkExporterIds } from '../src/bulk-exporters.js';
import { computeDryLandComponents } from '../src/road-graph.js';
import { CALIBRATION_WORLDS } from './helpers/golden-worlds.js';

/**
 * The rail network is a set of lines through stations (rail rework, design §10):
 * stations are existing settlements, one route per stretch of track between two consecutive
 * stations, tracks meet only at stations, lines call at the towns they pass, and each landmass has
 * one network plus any standalone bulk lines (a bulk exporter to a port or river port).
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

function waterPorts(w: WorldState): Set<number> {
  const out = new Set<number>();
  for (const r of w.routes) {
    if (r.medium !== 'sea' && r.medium !== 'river') continue;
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

  it.each(names)('%s: each landmass has one rail network; any other piece is a bulk exporter line to a port', (name) => {
    const w = world(name);
    const rail = railOf(w);
    const landComp = computeDryLandComponents(w);
    const exporters = bulkExporterIds(w, landComp);
    const ports = waterPorts(w);
    const byId = new Map(w.settlements.map((s) => [s.id, s]));
    const parent = new Map<number, number>();
    const find = (x: number): number => {
      let p = parent.get(x) ?? x;
      if (p !== x) {
        p = find(p);
        parent.set(x, p);
      }
      return p;
    };
    const degree = new Map<number, number>();
    for (const r of rail) {
      parent.set(find(r.fromSettlementId), find(r.toSettlementId));
      degree.set(r.fromSettlementId, (degree.get(r.fromSettlementId) ?? 0) + 1);
      degree.set(r.toSettlementId, (degree.get(r.toSettlementId) ?? 0) + 1);
    }
    const pieces = new Map<number, number[]>();
    for (const id of degree.keys()) {
      const root = find(id);
      const list = pieces.get(root) ?? [];
      list.push(id);
      pieces.set(root, list);
    }
    const networksPerLandmass = new Map<number, string[]>();
    for (const stations of pieces.values()) {
      const ends = stations.filter((id) => degree.get(id) === 1);
      const isBulkLine =
        stations.every((id) => degree.get(id)! <= 2) &&
        ends.length === 2 &&
        ends.some((id) => exporters.has(id)) &&
        ends.some((id) => ports.has(id)) &&
        ends.every((id) => exporters.has(id) || ports.has(id));
      if (isBulkLine) continue;
      const land = landComp[byId.get(stations[0]!)!.cellId]!;
      const list = networksPerLandmass.get(land) ?? [];
      list.push(stations.map((id) => byId.get(id)!.name).join(' – '));
      networksPerLandmass.set(land, list);
    }
    for (const [land, list] of networksPerLandmass) {
      expect(list, `landmass ${land} has ${list.length} rail networks`).toHaveLength(1);
    }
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

  it.each(names)('%s: every capital whose polity has a provincial seat on its landmass is a rail station', (name) => {
    const w = world(name);
    const stations = stationsOf(railOf(w));
    const landComp = computeDryLandComponents(w);
    const missing: string[] = [];
    for (const cap of w.settlements.filter((s) => s.administrativeTier === 'capital')) {
      const hasSeat = w.settlements.some(
        (s) =>
          s.administrativeTier === 'provincial' &&
          s.polityId === cap.polityId &&
          landComp[s.cellId] === landComp[cap.cellId],
      );
      if (hasSeat && !stations.has(cap.id)) missing.push(cap.name);
    }
    expect(missing).toEqual([]);
  }, 300_000);
});

describe('rail network: independent of roads', () => {
  it('a world whose land roads are all trails gets the same rail', () => {
    const w = structuredClone(world('continents-2026'));
    const before = railOf(w).map((r) => [r.fromSettlementId, r.toSettlementId, Array.from(r.cellPath)]);
    expect(before.length).toBeGreaterThan(0);
    for (const r of w.routes) if (r.medium === 'land') r.surface = 'trail';
    rebuildTransportNetworks(w, 'rail');
    const after = railOf(w).map((r) => [r.fromSettlementId, r.toSettlementId, Array.from(r.cellPath)]);
    expect(after).toEqual(before);
  }, 300_000);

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
