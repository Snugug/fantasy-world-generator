import { haversineMeters } from '../det-geo.js';
import { detAtan2, detCos } from '../det-math.js';
import { MinHeap } from '../min-heap.js';
import type { RailPlanArgs } from './plan-args.js';
import type { PlanCalls } from './plan-calls.js';
import type { PlanCorridor } from './plan-corridor.js';
import type { PlanEconomy } from './plan-economy.js';
import type { PlanRouteLine } from './plan-route-line.js';
import type { PlanWorld } from './plan-world.js';
import { RAILWAY_ENGINEERING_RULES } from './rules.js';
import { DEFAULT_TRAVEL_SPEEDS_KMH, type Route, type Settlement } from '@fantasy-maps/core';

/** The line to a place that keeps neighbours near, and the hours a line saves the journeys that trade. */
export function planHours(
  args: RailPlanArgs, worldPart: PlanWorld, economyPart: PlanEconomy, callsPart: PlanCalls, corridorPart: PlanCorridor,
  routeLinePart: PlanRouteLine,
) {
  const { baseRoutes, memo, orderedSettlements } = args;
  const { R, dist, settlementByCell, settlementById, splitAtStations } = worldPart;
  const { economy, pathMeters, railLinks, railMetersOver } = economyPart;
  const { RULES, gapCorridor } = callsPart;
  const { neighboursWhy, onLandStations, stationsNear } = corridorPart;
  const { routeLine, stopsOn } = routeLinePart;
  const placesCovered = (land: number): Set<number> => new Set(onLandStations(land).map((s) => s.id));
  /** A line from settlement `t` to the nearest stations in `pool` (cells), ending tangent to what is there. */
  const lineTo = (t: Settlement, pool: ReadonlyArray<Settlement>, maxKm: number, exclude: ReadonlySet<number> = new Set(), wholeLand = false): { path: number[] | null; why: string } => {
    const goals = new Map<number, number>();
    for (const s of pool.filter((x) => !exclude.has(x.id)).sort((a, b) => dist(a, t) - dist(b, t) || a.id - b.id).slice(0, RULES.attachStations)) {
      if (s.id !== t.id && dist(s, t) <= maxKm * 1000) goals.set(s.cellId, 0);
    }
    if (goals.size === 0) return { path: null, why: 'no station in reach' };
    const byNear = [...goals.keys()].map((c) => settlementByCell.get(c)!).sort((a, b) => dist(a, t) - dist(b, t) || a.id - b.id);
    const area = wholeLand ? null : gapCorridor(t, byNear[byNear.length - 1]!);
    return routeLine([t, byNear[0]!], area, { endGoals: goals });
  };
  /** Laying `path` leaves every two stations of one piece within the near (150 km, 2x) and far (220 km, 3x) limits by rail. */
  const keepsNearAndFar = (path: ReadonlyArray<number>): boolean => {
    const links = railLinks(splitAtStations(path));
    const all = [...links.keys()];
    // No two stretches out of one station run to places within sideBySideDeg of each other.
    for (const me of stopsOn(path)) {
      const cosLat = detCos((me.lat * Math.PI) / 180);
      const degs = (links.get(me.id) ?? []).map(([o]) => {
        const t = settlementById.get(o)!;
        return (detAtan2(t.lat - me.lat, (t.lon - me.lon) * cosLat) * 180) / Math.PI;
      });
      for (let i = 0; i < degs.length; i++) {
        for (let j = i + 1; j < degs.length; j++) {
          let d = Math.abs(degs[i]! - degs[j]!) % 360;
          if (d > 180) d = 360 - d;
          if (d < RAILWAY_ENGINEERING_RULES.sideBySideDeg) {
            neighboursWhy.now = `two stretches out of ${me.name} ${d.toFixed(0)}° apart`;
            return false;
          }
        }
      }
    }
    for (const me of stopsOn(path)) {
      const by = railMetersOver(links, me.id).meters;
      for (const o of stationsNear(me, RULES.farKm, all)) {
        const m = by.get(o.id);
        if (m === undefined) continue;
        const d = dist(me, o);
        if ((d <= RULES.neighbourKm * 1000 && m > RULES.neighbourDetour * d) || m > RULES.farDetour * d) {
          neighboursWhy.now = `${me.name}~${o.name} ${Math.round(m / 1000)} km by rail, ${Math.round(d / 1000)} km straight`;
          return false;
        }
      }
    }
    return true;
  };
  /** lineTo, retried away from a junction that would leave near stations far apart by rail. */
  const lineToKeepingNear = (t: Settlement, pool: ReadonlyArray<Settlement>, maxKm: number): { path: number[] | null; why: string } => {
    const exclude = new Set<number>();
    let why = '';
    for (let k = 0; k < 4; k++) {
      const r = lineTo(t, pool, maxKm, exclude);
      if (!r.path) return { path: null, why: why || r.why };
      if (keepsNearAndFar(r.path)) return r;
      why = `leaves near stations far apart (${neighboursWhy.now})`;
      exclude.add(settlementByCell.get(r.path[r.path.length - 1]!)!.id);
    }
    return { path: null, why };
  };
  // ---- Rail round 7 (owner rulings 2026-11-19): one network, judged with the roads and the water
  // by travel time at the default speeds. Lines are added in order of the journey hours they save
  // for the traffic between places, per kilometre of line, each one checked against every rule of
  // the network as it is laid, until the landmass has about half its paved road in rail; then the
  // capitals that still lack rail, and bordering capitals still apart, are joined.
  const SPEED = DEFAULT_TRAVEL_SPEEDS_KMH;
  /** Hours a train loses at each stretch's station stop. */
  const STOP_HOURS = 0.25;
  /** Rail a landmass is built to, as a share of its paved road before rail (owner: about half). */
  const RAIL_TARGET_SHARE = 0.5;
  /**
   * Branches and other lines laid after the capitals are joined, as a share of the main lines that
   * join them: branches lag the main lines and pass them only in a mature network (research: about
   * 1.4 to 1 on a mature system; the default is a railway age of about thirty years, owner ruling).
   * A tuning value: the owner found round 6's network too thin in branches (2026-11-19).
   */
  const BRANCH_SHARE = 1;
  const routeKmOf = (r: Route): number => {
    if ((r.lengthMeters ?? 0) > 0) return r.lengthMeters! / 1000;
    let m = 0;
    for (let i = 0; i + 3 < r.coordinates.length; i += 2) {
      m += haversineMeters(r.coordinates[i]!, r.coordinates[i + 1]!, r.coordinates[i + 2]!, r.coordinates[i + 3]!, R);
    }
    return m / 1000;
  };
  const speedOf = (r: Route): number => {
    // Paved or not is all rail reads of a road (rail-network test): every unpaved road is taken at
    // cart-road speed, so which ones were made cart roads does not move the railway.
    if (r.medium === 'land') return r.surface === 'paved-road' ? SPEED['paved-road'] : SPEED['unpaved-road'];
    if (r.medium === 'sea') return SPEED.sea;
    if (r.medium === 'river') return SPEED.river;
    return 0;
  };
  // Hours between every two settlements by road and water.
  const ids = orderedSettlements.map((s) => s.id).sort((a, b) => a - b);
  const N = ids.length;
  const idx = new Map(ids.map((id, i) => [id, i]));
  const adj: Array<Array<[number, number]>> = ids.map(() => []);
  // The hours by road and water are the same in every plan: worked out in the first, copied after.
  for (const r of memo.roadHours ? [] : baseRoutes) {
    const v = speedOf(r);
    const a = idx.get(r.fromSettlementId);
    const b = idx.get(r.toSettlementId);
    if (!(v > 0) || a === undefined || b === undefined || a === b) continue;
    const h = routeKmOf(r) / v;
    adj[a]!.push([b, h]);
    adj[b]!.push([a, h]);
  }
  const H = memo.roadHours ? memo.roadHours.slice() : new Float64Array(N * N).fill(Infinity);
  for (let s = 0; s < (memo.roadHours ? 0 : N); s++) {
    const heap = new MinHeap();
    H[s * N + s] = 0;
    heap.push(s, 0);
    while (heap.size > 0) {
      const { id: u, key } = heap.pop()!;
      if (key > H[s * N + u]! + 1e-12) continue;
      for (const [v, h] of adj[u]!) {
        const nh = key + h;
        if (nh < H[s * N + v]! - 1e-12) {
          H[s * N + v] = nh;
          heap.push(v, nh);
        }
      }
    }
  }
  memo.roadHours ??= H.slice();
  // Demand, grouped by origin.
  const demandBy = new Map<number, Array<[number, number]>>();
  for (const p of economy.pairs) {
    const a = idx.get(p.a);
    const b = idx.get(p.b);
    if (a === undefined || b === undefined) continue;
    (demandBy.get(a) ?? demandBy.set(a, []).get(a)!).push([b, p.tonnes]);
  }
  /** Tonne-hours a year a line through `stops` (settlement ids) at `legHours` between them would save. */
  const hoursSaved = (stops: ReadonlyArray<number>, legHours: ReadonlyArray<number>): number => {
    const k = stops.length;
    const at = stops.map((id) => idx.get(id)!);
    const along: number[] = [0];
    for (let i = 0; i < legHours.length; i++) along.push(along[i]! + legHours[i]!);
    let saved = 0;
    const entry = new Float64Array(k);
    for (const [a, list] of demandBy) {
      // Best time from a to each station of the line, by the line itself from where a joins it.
      for (let j = 0; j < k; j++) {
        let best = Infinity;
        for (let i = 0; i < k; i++) {
          const t = H[a * N + at[i]!]! + Math.abs(along[j]! - along[i]!);
          if (t < best) best = t;
        }
        entry[j] = best;
      }
      for (const [b, tonnes] of list) {
        const now = H[a * N + b]!;
        let best = now;
        for (let j = 0; j < k; j++) {
          const t = entry[j]! + H[at[j]! * N + b]!;
          if (t < best) best = t;
        }
        if (best < now) saved += tonnes * (Number.isFinite(now) ? now - best : 24 * 30);
      }
    }
    return saved;
  };
  // Every plan starts from the same hours and, until the plans part ways, takes the same lines in the
  // same order: what each line changed in an earlier plan is kept (`memo.taken`), and a plan still
  // taking the same lines as that one reads the changes back.
  const taken = (memo.taken ??= []);
  let takenAt = 0;
  let takenFollows = true;
  let takenKeeps = true;
  let takenCells = 0;
  for (const t of taken) takenCells += t.cells.length;
  /** Most cells of the hours kept in `memo.taken` (twelve bytes each). */
  const TAKEN_CELLS_MOST = 12_000_000;
  const rowBefore = new Float64Array(N);
  let changedCells = new Int32Array(1024);
  let changedHours = new Float64Array(1024);
  /** The hours of the whole system once a line through `stops` is laid. */
  const takeLine = (stops: ReadonlyArray<number>, legHours: ReadonlyArray<number>): void => {
    const step = takenAt++;
    const had = takenFollows ? taken[step] : undefined;
    if (had && had.stops.length === stops.length && had.hours.length === legHours.length && had.stops.every((x, i) => x === stops[i]) && had.hours.every((x, i) => x === legHours[i])) {
      const { cells: hadCells, values } = had;
      for (let i = 0; i < hadCells.length; i++) H[hadCells[i]!] = values[i]!;
      return;
    }
    // From here this plan is its own: what later lines change is kept anew.
    takenFollows = false;
    if (taken.length > step) {
      taken.length = step;
      takenCells = 0;
      for (const t of taken) takenCells += t.cells.length;
    }
    // Only while every line of this plan so far is kept (a line left out would put the later ones out of step).
    const keeping = takenKeeps && taken.length === step;
    if (!keeping) takenKeeps = false;
    let changed = 0;
    const k = stops.length;
    const at = stops.map((id) => idx.get(id)!);
    const along: number[] = [0];
    for (let i = 0; i < legHours.length; i++) along.push(along[i]! + legHours[i]!);
    const toLine = new Float64Array(N * k);
    for (let a = 0; a < N; a++) {
      for (let j = 0; j < k; j++) {
        let best = Infinity;
        for (let i = 0; i < k; i++) {
          const t = H[a * N + at[i]!]! + Math.abs(along[j]! - along[i]!);
          if (t < best) best = t;
        }
        toLine[a * k + j] = best;
      }
    }
    const fromLine = new Float64Array(k * N);
    for (let j = 0; j < k; j++) for (let b = 0; b < N; b++) fromLine[j * N + b] = H[at[j]! * N + b]!;
    // (Each station of the line in turn over the whole row: the least of the same times.)
    for (let a = 0; a < N; a++) {
      const row = a * N;
      if (keeping) rowBefore.set(H.subarray(row, row + N));
      for (let j = 0; j < k; j++) {
        const to = toLine[a * k + j]!;
        // No way to the line here: nothing it leads to is nearer.
        if (to === Infinity) continue;
        const line = j * N;
        for (let b = 0; b < N; b++) {
          const t = to + fromLine[line + b]!;
          if (t < H[row + b]!) H[row + b] = t;
        }
      }
      for (let b = 0; keeping && b < N; b++) {
        if (H[row + b] === rowBefore[b]) continue;
        if (changed === changedCells.length) {
          const cellsGrown = new Int32Array(changed * 2);
          cellsGrown.set(changedCells);
          changedCells = cellsGrown;
          const hoursGrown = new Float64Array(changed * 2);
          hoursGrown.set(changedHours);
          changedHours = hoursGrown;
        }
        changedCells[changed] = row + b;
        changedHours[changed++] = H[row + b]!;
      }
    }
    if (!keeping) return;
    taken.push({ stops: stops.slice(), hours: legHours.slice(), cells: changedCells.slice(0, changed), values: changedHours.slice(0, changed) });
    takenCells += changed;
    // Past this much kept, the rest of this plan's lines are worked out each time.
    if (takenCells > TAKEN_CELLS_MOST) takenKeeps = false;
  };
  const legHoursOf = (path: ReadonlyArray<number>): { stops: number[]; hours: number[] } => {
    const stopsIds: number[] = [];
    const hours: number[] = [];
    for (const seg of splitAtStations(path)) {
      if (stopsIds.length === 0) stopsIds.push(settlementByCell.get(seg[0]!)!.id);
      stopsIds.push(settlementByCell.get(seg[seg.length - 1]!)!.id);
      hours.push(pathMeters(seg) / 1000 / SPEED.rail + STOP_HOURS);
    }
    return { stops: stopsIds, hours };
  };
  return { BRANCH_SHARE, RAIL_TARGET_SHARE, SPEED, STOP_HOURS, hoursSaved, legHoursOf, lineTo, takeLine };
}

export type PlanHours = ReturnType<typeof planHours>;
