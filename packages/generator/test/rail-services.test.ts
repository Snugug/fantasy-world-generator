import { describe, expect, it } from 'vitest';
import type { RailService, Route, WorldState } from '@fantasy-maps/core';
import { deflectionDeg, railOf, tracksByStation } from './helpers/rail-geometry.js';
import { RAIL_WORLDS, railWorld } from './helpers/rail-worlds.js';

/**
 * Train services read off the finished track (reports/Train service planning rules.md; owner,
 * 2026-11-19): services come from the built track; no single service over the whole map; no one- or
 * two-stop services but a branch's shuttle; lines read as the map reader reads them, carrying
 * straight on (Thal on the Pakanaskia line, Quang–Xuzhou–Changzi), ending where they meet another
 * at about a right angle (Dahlia's line at Kunhuanche), never stacked several deep on one track
 * ("four lines between Jiuquang and Xuzhou"), reversing only at the end of a line, never in its
 * middle. Values below are those rules, not the code's — a wrong
 * implementation must fail these, not have them rewritten to match it.
 */

const names = Object.keys(RAIL_WORLDS);
/** A line carries on from one track into another turning at most this far on the drawn track. */
const THROUGH_TURN_DEG = 60;
/**
 * At a junction a line's heading is read this far out, past the station throat, km, and it carries
 * on within JUNCTION_TURN_DEG of it (spec 2026-11-20, owner-approved for Chaoxian: the direction a
 * joining line faces about 1–3 km out decides which way its trains run on; more than 90° back from
 * it needs a reversal or a triangle).
 */
const HEADING_KM = 3;
const JUNCTION_TURN_DEG = 90;
/**
 * How far out a line's heading is read as the eye reads it, km: a line carries on only within the limit
 * there too (owner, 2026-11-23: the Tirilmar U and Ederva–Yanovgorskol–Pukhov), a branch joining a line
 * up to a right angle.
 */
const SIGHT_KM = 15;
/** Owner, 2026-11-19: no one- or two-stop services. */
const MIN_STATIONS = 4;

/** The station two consecutive stretches of a service meet at. */
const between = (a: Route, b: Route): number => ([a.fromSettlementId, a.toSettlementId].includes(b.fromSettlementId) ? b.fromSettlementId : b.toSettlementId);

const nameOf = (w: WorldState, id: number): string => w.settlements.find((s) => s.id === id)?.name ?? String(id);

/** Unit heading (east, north) of `r` leaving station `id`, `km` along its drawn line. */
function heading(w: WorldState, r: Route, id: number, km: number): [number, number] {
  const s = w.settlements.find((x) => x.id === id)!;
  const c = r.coordinates;
  const n = c.length / 2;
  const fwd = (c[0]! - s.lon) ** 2 + (c[1]! - s.lat) ** 2 <= (c[2 * n - 2]! - s.lon) ** 2 + (c[2 * n - 1]! - s.lat) ** 2;
  const at = (k: number): [number, number] => {
    const i = fwd ? k : n - 1 - k;
    return [c[2 * i]!, c[2 * i + 1]!];
  };
  const [x0, y0] = at(0);
  let dx = 0;
  let dy = 0;
  for (let k = 1; k < n; k++) {
    const [x, y] = at(k);
    dx = (x - x0) * Math.cos((y0 * Math.PI) / 180);
    dy = y - y0;
    if (Math.hypot(dx, dy) * 111 >= km) break;
  }
  const l = Math.hypot(dx, dy) || 1;
  return [dx / l, dy / l];
}

/** Degrees a line turns carrying on from `a` into `b` at station `id`: by the drawn track at a two-track station, by the headings out at a junction. */
function turnAt(w: WorldState, id: number, a: Route, b: Route, tracks: number): number {
  const km = tracks >= 3 ? HEADING_KM : 0.5;
  return deflectionDeg(heading(w, a, id, km), heading(w, b, id, km));
}

/** The most a line turns carrying on at a station with `tracks` tracks: on the drawn track at two, by the junction rule at more. */
const limitAt = (tracks: number): number => (tracks >= 3 ? JUNCTION_TURN_DEG : THROUGH_TURN_DEG);

/** End stations: no two tracks carry on into each other (trains reverse there; a one-track station is one). */
function endStations(w: WorldState): Set<number> {
  const out = new Set<number>();
  for (const [id, tracks] of tracksByStation(railOf(w))) {
    let through = false;
    for (let i = 0; i < tracks.length && !through; i++)
      for (let j = i + 1; j < tracks.length; j++) if (turnAt(w, id, tracks[i]!.route, tracks[j]!.route, tracks.length) <= limitAt(tracks.length)) through = true;
    if (!through) out.add(id);
  }
  return out;
}

describe('rail services', () => {
  // R16: a trunk carries two to four services; owner, 2026-11-19: four on one stretch is too many
  // ("four lines between Jiuquang and Xuzhou"), and none is no service.
  // Passenger services (goods services run over the same track and are counted apart). Owner,
  // 2026-11-25: a stretch may carry more than three services; that was never a rule.
  it.each(names)('%s: every stretch of track has a passenger service unless lines serve both its stations', (name) => {
    const w = railWorld(name);
    const passenger = (w.railServices ?? []).filter((s) => s.kind === 'passenger');
    const count = new Map<number, number>();
    // A line's short workings are trains of the line (owner, 2026-11-25: folded into it, not drawn
    // as lines of their own), so the stretches and stations they serve are the line's.
    const lineRoutes = (s: RailService): number[] => [...new Set([s.routeIds, ...(s.shortWorkings ?? []).map((w) => w.routeIds)].flat())];
    const lineStations = (s: RailService): number[] => [s.stationIds, ...(s.shortWorkings ?? []).map((w) => w.stationIds)].flat();
    for (const s of passenger) for (const id of lineRoutes(s)) count.set(id, (count.get(id) ?? 0) + 1);
    const longAt = new Set(passenger.filter((s) => new Set(lineStations(s)).size >= MIN_STATIONS).flatMap(lineStations));
    const bad = railOf(w)
      // A stretch both of whose stations a line of four stations or more serves may carry no line of
      // its own (a triangle's chord or other side; owner, 2026-11-19: no shuttle beside a line).
      .filter((r) => !count.get(r.id) && !(longAt.has(r.fromSettlementId) && longAt.has(r.toSettlementId)))
      .map((r) => `${nameOf(w, r.fromSettlementId)}–${nameOf(w, r.toSettlementId)}: ${count.get(r.id) ?? 0} services`);
    expect(bad).toEqual([]);
  }, 900_000);

  // R8/R14: a service over one stretch is no service unless the track allows no more: a branch's
  // shuttle, a link between lines it meets at about a right angle (owner: such a line ends there),
  // or a branch whose way on is taken by a straighter line (two branches into one line at Celdir:
  // the straighter carries on).
  // Owner, 2026-11-25: a passenger service over a single stretch is what is disliked; a goods train
  // may serve a single stretch (the pick-up goods).
  it.each(names)('%s: a passenger service over a single stretch could carry on only into track that carries on straighter already', (name) => {
    const w = railWorld(name);
    const passenger = (w.railServices ?? []).filter((s) => s.kind === 'passenger');
    const tracks = tracksByStation(railOf(w));
    const routeById = new Map(railOf(w).map((r) => [r.id, r]));
    // Where each stretch carries on at each of its stations, by the services.
    const next = new Map<string, Route>();
    for (const sv of passenger) {
      for (let k = 0; k + 1 < sv.routeIds.length; k++) {
        const at = between(routeById.get(sv.routeIds[k]!)!, routeById.get(sv.routeIds[k + 1]!)!);
        next.set(`${sv.routeIds[k]}@${at}`, routeById.get(sv.routeIds[k + 1]!)!);
        next.set(`${sv.routeIds[k + 1]}@${at}`, routeById.get(sv.routeIds[k]!)!);
      }
    }
    const bad: string[] = [];
    for (const sv of passenger) {
      if (sv.routeIds.length !== 1) continue;
      const r = routeById.get(sv.routeIds[0]!)!;
      for (const id of sv.stationIds) {
        const n = tracks.get(id)!.length;
        for (const t of tracks.get(id)!) {
          if (t.route === r) continue;
          const mine = turnAt(w, id, r, t.route, n);
          if (mine > limitAt(n)) continue;
          if (deflectionDeg(heading(w, r, id, SIGHT_KM), heading(w, t.route, id, SIGHT_KM)) > JUNCTION_TURN_DEG) continue;
          // Nor where the drawn track does not carry on as it leaves the station (trains reverse only at
          // the end of a line: owner, 2026-11-19).
          if (n >= 3 && deflectionDeg(heading(w, r, id, 0.5), heading(w, t.route, id, 0.5)) > THROUGH_TURN_DEG) continue;
          const taken = next.get(`${t.route.id}@${id}`);
          if (!taken || turnAt(w, id, t.route, taken, n) > mine) bad.push(`${sv.stationIds.map((x) => nameOf(w, x)).join(' – ')} could carry on at ${nameOf(w, id)} (${mine.toFixed(0)}°)`);
        }
      }
    }
    expect(bad).toEqual([]);
  }, 900_000);

  // R15: no service calls at more than 20 stations, nor at more than 2√n of its network's n — but
  // the owner's four-station minimum comes first: a service too short to cut into two of the
  // minimum stands whole.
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
      .filter((s) => s.stationIds.length >= 2 * MIN_STATIONS && s.stationIds.length > Math.max(MIN_STATIONS, Math.min(20, Math.round(2 * Math.sqrt(pieceSize(s.stationIds[0]!))))))
      .map((s) => `${s.stationIds.length} calls: ${nameOf(w, s.stationIds[0]!)} – ${nameOf(w, s.stationIds[s.stationIds.length - 1]!)}`);
    expect(bad).toEqual([]);
  }, 900_000);

  // Owner, 2026-11-19: trains reverse at the end of a line, never in its middle; a line carries
  // straight on where it has the choice (a junction), and ends where it meets another at about a
  // right angle; services sharing track run the same way through it.
  it.each(names)('%s: a service never reverses in its middle, and at a junction carries on within 90° of the way the track faces past the throat but where a branch joins it', (name) => {
    const w = railWorld(name);
    const routeById = new Map(railOf(w).map((r) => [r.id, r]));
    const tracks = tracksByStation(railOf(w));
    const bad: string[] = [];
    for (const s of w.railServices ?? []) {
      for (let k = 0; k + 1 < s.routeIds.length; k++) {
        const a = routeById.get(s.routeIds[k]!)!;
        const b = routeById.get(s.routeIds[k + 1]!)!;
        // The station the two stretches meet at (an express passes some without calling).
        const at = between(a, b);
        const line = s.stationIds.map((id) => nameOf(w, id)).join('–');
        const drawn = deflectionDeg(heading(w, a, at, 0.5), heading(w, b, at, 0.5));
        if (drawn > THROUGH_TURN_DEG) bad.push(`${nameOf(w, at)}: reverses (${drawn.toFixed(0)}° on the track) in ${line}`);
        const n = tracks.get(at)!.length;
        const turn = turnAt(w, at, a, b, n);
        // Owner, 2026-11-19 (Kang to Abilley is one line, not two shuttles): a branch with no
        // straight way on runs as part of a line, turning at its own junction — within the first or
        // last three stations of the line, where a branch meets it.
        // (Counted in stretches along the line: an express's calls are fewer than its stations.)
        const branchJunction = k + 1 < MIN_STATIONS - 1 || s.routeIds.length - (k + 1) < MIN_STATIONS - 1;
        if (n >= 3 && turn > JUNCTION_TURN_DEG && !branchJunction) bad.push(`${nameOf(w, at)}: turns ${turn.toFixed(0)}° at a junction in ${line}`);
      }
    }
    expect(bad).toEqual([]);
  }, 900_000);
});
