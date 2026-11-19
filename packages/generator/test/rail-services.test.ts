import { describe, expect, it } from 'vitest';
import type { WorldState } from '@fantasy-maps/core';
import { deflectionDeg, railOf, tracksByStation } from './helpers/rail-geometry.js';
import { RAIL_WORLDS, railWorld } from './helpers/rail-worlds.js';

/**
 * Train services read off the finished track (reports/Train service planning rules.md; owner,
 * 2026-11-19: services come from the built track, there is no single service over the whole map,
 * and one-stretch services are not how railways run). Values below are the report's rules, not the
 * code's — a wrong implementation must fail these, not have them rewritten to match it.
 */

const names = Object.keys(RAIL_WORLDS);
/** A train runs on through a station only where its way out turns at most this far (as the planner). */
const THROUGH_TURN_DEG = 60;
/** Owner, 2026-11-19: no one- or two-stop services. */
const MIN_STATIONS = 4;

const nameOf = (w: WorldState, id: number): string => w.settlements.find((s) => s.id === id)?.name ?? String(id);

/** A line end: every track at the station leaves on one side, so no train runs through it. */
function lineEnds(w: WorldState): Set<number> {
  const out = new Set<number>();
  for (const [id, tracks] of tracksByStation(railOf(w))) {
    let through = false;
    for (let i = 0; i < tracks.length && !through; i++)
      for (let j = i + 1; j < tracks.length; j++) if (deflectionDeg(tracks[i]!.tangent, tracks[j]!.tangent) <= THROUGH_TURN_DEG) through = true;
    if (!through) out.add(id);
  }
  return out;
}

describe('rail services', () => {
  it.each(names)('%s: every stretch of track is run over by at least one service', (name) => {
    const w = railWorld(name);
    const run = new Set((w.railServices ?? []).flatMap((s) => s.routeIds));
    const idle = railOf(w)
      .filter((r) => !run.has(r.id))
      .map((r) => `${nameOf(w, r.fromSettlementId)}–${nameOf(w, r.toSettlementId)}`);
    expect(idle).toEqual([]);
  }, 900_000);

  // R14: a service over one stretch is a branch's shuttle or it is no service.
  it.each(names)('%s: a service over a single stretch runs to a line end (a branch shuttle)', (name) => {
    const w = railWorld(name);
    const ends = lineEnds(w);
    const bad = (w.railServices ?? [])
      .filter((s) => s.routeIds.length === 1 && !s.stationIds.some((id) => ends.has(id)))
      .map((s) => s.stationIds.map((id) => nameOf(w, id)).join(' – '));
    expect(bad).toEqual([]);
  }, 900_000);

  // R15: no service calls at more than 20 stations, nor at more than 2√n of its network's n (but
  // a service may always reach the owner's four-station minimum).
  it.each(names)('%s: no service calls at more than 20 stations or 2√n of the stations on its network', (name) => {
    const w = railWorld(name);
    const rail = railOf(w);
    const adj = new Map<number, number[]>();
    for (const r of rail) {
      (adj.get(r.fromSettlementId) ?? adj.set(r.fromSettlementId, []).get(r.fromSettlementId)!).push(r.toSettlementId);
      (adj.get(r.toSettlementId) ?? adj.set(r.toSettlementId, []).get(r.toSettlementId)!).push(r.fromSettlementId);
    }
    const pieceSize = (id: number): number => {
      const seen = new Set([id]);
      const stack = [id];
      while (stack.length) for (const o of adj.get(stack.pop()!) ?? []) if (!seen.has(o)) seen.add(o), stack.push(o);
      return seen.size;
    };
    const bad = (w.railServices ?? [])
      .filter((s) => s.stationIds.length > Math.max(MIN_STATIONS, Math.min(20, Math.round(2 * Math.sqrt(pieceSize(s.stationIds[0]!))))))
      .map((s) => `${s.stationIds.length} calls: ${nameOf(w, s.stationIds[0]!)} – ${nameOf(w, s.stationIds[s.stationIds.length - 1]!)}`);
    expect(bad).toEqual([]);
  }, 900_000);

  it.each(names)('%s: a service runs through every station on its way without reversing, except at an end station', (name) => {
    const w = railWorld(name);
    const ends = lineEnds(w);
    const routeById = new Map(railOf(w).map((r) => [r.id, r]));
    const tracks = tracksByStation(railOf(w));
    const bad: string[] = [];
    for (const s of w.railServices ?? []) {
      for (let k = 0; k + 1 < s.routeIds.length; k++) {
        const a = routeById.get(s.routeIds[k]!)!;
        const b = routeById.get(s.routeIds[k + 1]!)!;
        const at = [a.fromSettlementId, a.toSettlementId].find((id) => id === b.fromSettlementId || id === b.toSettlementId)!;
        const list = tracks.get(at)!;
        const turn = deflectionDeg(list.find((t) => t.route === a)!.tangent, list.find((t) => t.route === b)!.tangent);
        // Owner, 2026-11-19: trains reverse at end stations (every track leaving on one side).
        if (turn > THROUGH_TURN_DEG && !ends.has(at)) bad.push(`${nameOf(w, at)}: turns ${turn.toFixed(0)}°`);
      }
    }
    expect(bad).toEqual([]);
  }, 900_000);

  it.each(names)('%s: no service runs only over track another service runs over in full', (name) => {
    const w = railWorld(name);
    const svs = w.railServices ?? [];
    const sets = svs.map((s) => new Set(s.routeIds));
    const bad = svs
      .filter((s, i) => sets.some((o, j) => j !== i && o.size > sets[i]!.size && s.routeIds.every((id) => o.has(id))))
      .map((s) => s.stationIds.map((id) => nameOf(w, id)).join(' – '));
    expect(bad).toEqual([]);
  }, 900_000);
});
