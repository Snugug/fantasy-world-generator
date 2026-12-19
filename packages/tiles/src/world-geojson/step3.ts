import { assignRailServiceColors, railServicePaths } from '../rail-service-colors.js';
import type { BuildWorldGeoJsonSourcesArgs } from './build-world-geo-json-sources-args.js';
import { flatCoordsToLine, type Point2D } from './group-rings-into-polygons.js';
import type { WorldGeoJsonSourcesRailServiceFeatures } from './rail-service-features.js';
import type { RailService, Route, WorldState } from '@fantasy-maps/core';

interface BranchSpec {
  trunk: number;
  side: number;
  shared: Point2D[];
}

interface BranchRider {
  sv: number;
  side: number;
  route: number;
}

interface RailEmitContext {
  railServiceFeatures: GeoJSON.Feature[];
  colour: ReadonlyMap<number, number>;
  goodsIds: ReadonlySet<number>;
  expressIds: ReadonlySet<number>;
}

const pairKey = (a: number, b: number): string => (a < b ? `${a}:${b}` : `${b}:${a}`);

/** Orient `pts` (a run of `along`'s points) the way `along` runs. */
function orientSameWay(pts: Point2D[], along: Point2D[]): Point2D[] {
  const first = along.findIndex((p) => p[0] === pts[0]![0] && p[1] === pts[0]![1]);
  const last = along.findIndex((p) => p[0] === pts[pts.length - 1]![0] && p[1] === pts[pts.length - 1]![1]);
  return first >= 0 && last >= 0 && first > last ? [...pts].reverse() : pts;
}

/** Whether `run` (station → junction) runs the way `along` is drawn. */
function runsSameWay(run: Point2D[], along: Point2D[]): boolean {
  const first = along[0]!;
  const last = along[along.length - 1]!;
  const d0 = (first[0] - run[0]![0]) ** 2 + (first[1] - run[0]![1]) ** 2;
  const d1 = (last[0] - run[0]![0]) ** 2 + (last[1] - run[0]![1]) ** 2;
  return d0 <= d1;
}

function computeStretchFlips(
  services: ReadonlyArray<RailService>,
  routeById: ReadonlyMap<number, Route>,
  byRoute: ReadonlyMap<number, number[]>,
): Map<number, boolean> {
  // Lanes: services on a stretch are drawn side by side in one order (by service id) along the
  // whole of a line (owner, 2026-11-19), so each stretch is drawn in the direction the services
  // through it run: stretches a service runs from one onto the next point the same way.
  const flip = new Map<number, boolean>();
  const links = new Map<number, Array<{ to: number; odd: boolean }>>();
  for (const path of services.flatMap(railServicePaths)) {
    for (let k = 0; k + 1 < path.routeIds.length; k++) {
      const a = routeById.get(path.routeIds[k]!);
      const b = routeById.get(path.routeIds[k + 1]!);
      if (!a || !b) continue;
      const v = [a.fromSettlementId, a.toSettlementId].find((x) => x === b.fromSettlementId || x === b.toSettlementId);
      if (v === undefined) continue;
      // a runs into v and b out of v when drawn: a flipped xor b flipped must make up for how they are stored.
      const odd = (a.toSettlementId === v) !== (b.fromSettlementId === v);
      (links.get(a.id) ?? links.set(a.id, []).get(a.id)!).push({ to: b.id, odd });
      (links.get(b.id) ?? links.set(b.id, []).get(b.id)!).push({ to: a.id, odd });
    }
  }
  for (const start of [...byRoute.keys()].sort((x, y) => x - y)) {
    if (flip.has(start)) continue;
    flip.set(start, false);
    const queue = [start];
    while (queue.length > 0) {
      const r = queue.shift()!;
      for (const { to, odd } of links.get(r) ?? []) {
        if (flip.has(to)) continue;
        flip.set(to, flip.get(r)! !== odd);
        queue.push(to);
      }
    }
  }
  return flip;
}

function collectChordRiders(
  state: WorldState,
  routeById: ReadonlyMap<number, Route>,
  byRoute: ReadonlyMap<number, number[]>,
): { riders: Map<number, Array<{ sv: number; pts: Point2D[] }>>; ownPart: Map<number, Point2D[]> } {
  // A triangle's chord stretch runs on its two lines' track either side of the chord (its
  // sharedSpans). There its services take lanes beside those of the line whose track it is, in
  // that line's direction, so lines sharing track show side by side (owner, 2026-11-19); only
  // the chord's own curve is drawn as its own.
  const railByPair = new Map<string, number>();
  for (const r of state.routes) {
    if (r.medium === 'rail' && !(r.sharedSpans && r.sharedSpans.length)) {
      railByPair.set(pairKey(r.fromSettlementId, r.toSettlementId), r.id);
    }
  }
  const cellToSettlement = new Map(state.settlements.map((st) => [st.cellId, st.id]));
  const riders = new Map<number, Array<{ sv: number; pts: Point2D[] }>>();
  const ownPart = new Map<number, Point2D[]>();
  for (const [id, svs] of byRoute) {
    const r = routeById.get(id);
    if (!r || !r.sharedSpans || r.sharedSpans.length < 2) continue;
    let junction = -1;
    for (let i = 1; i + 1 < r.cellPath.length && junction < 0; i++) {
      const st = cellToSettlement.get(r.cellPath[i]!);
      if (st !== undefined && railByPair.has(pairKey(r.fromSettlementId, st)) && railByPair.has(pairKey(st, r.toSettlementId))) {
        junction = st;
      }
    }
    if (junction < 0) continue;
    const all = flatCoordsToLine(r.coordinates);
    const [s0, s1] = [...r.sharedSpans].sort((x, y) => x[0] - y[0]);
    const legs: Array<[number, Point2D[]]> = [
      [railByPair.get(pairKey(r.fromSettlementId, junction))!, all.slice(s0![0], s0![1] + 1)],
      [railByPair.get(pairKey(junction, r.toSettlementId))!, all.slice(s1![0], s1![1] + 1)],
    ];
    for (const [leg, legPts] of legs) {
      for (const sv of svs) (riders.get(leg) ?? riders.set(leg, []).get(leg)!).push({ sv, pts: legPts });
    }
    ownPart.set(id, all.slice(s0![1], s1![0] + 1));
  }
  return { riders, ownPart };
}

function collectBranchSpecs(
  state: WorldState,
  routeById: ReadonlyMap<number, Route>,
  byRoute: ReadonlyMap<number, number[]>,
  ownPart: ReadonlyMap<number, Point2D[]>,
): Map<number, BranchSpec> {
  // A branch through a junction in open country runs on another line's track at one end (or both)
  // out to its junction (its sharedSpans touch its ends; no station joins them). There too its
  // services take lanes beside those of the line whose track it is (owner, 2026-11-21).
  const railFrom = new Map<number, Route[]>();
  for (const r of state.routes) {
    if (r.medium !== 'rail' || (r.sharedSpans && r.sharedSpans.length)) continue;
    for (const st of [r.fromSettlementId, r.toSettlementId]) {
      (railFrom.get(st) ?? railFrom.set(st, []).get(st)!).push(r);
    }
  }
  const branches = new Map<number, BranchSpec>();
  for (const [id] of byRoute) {
    const r = routeById.get(id);
    if (!r || !r.sharedSpans || r.sharedSpans.length !== 1 || ownPart.has(id)) continue;
    const all = flatCoordsToLine(r.coordinates);
    const last = all.length - 1;
    const [a0, b0] = r.sharedSpans[0]!;
    const a = Math.min(a0, b0);
    const b = Math.max(a0, b0);
    const atStart = a === 0;
    if (!atStart && b !== last) continue;
    const st = atStart ? r.fromSettlementId : r.toSettlementId;
    const second = atStart ? r.cellPath[1] : r.cellPath[r.cellPath.length - 2];
    const trunk = (railFrom.get(st) ?? []).find((t) =>
      t.fromSettlementId === st ? t.cellPath[1] === second : t.cellPath[t.cellPath.length - 2] === second,
    );
    if (!trunk || b - a < 1) continue;
    // Which side of the track the branch leaves by: the turn from the track's way at the junction
    // (running out from the station) to the branch's way on, a few points beyond.
    const shared = all.slice(a, b + 1);
    const j = atStart ? b : a;
    const before = atStart ? all[Math.max(0, j - 1)]! : all[Math.min(last, j + 1)]!;
    const after = atStart ? all[Math.min(last, j + 3)]! : all[Math.max(0, j - 3)]!;
    const here = all[j]!;
    const cross = (here[0] - before[0]) * (after[1] - here[1]) - (here[1] - before[1]) * (after[0] - here[0]);
    // side is +1 (left of the way out from the station) or -1, in the shared run's own order station → junction.
    branches.set(id, { trunk: trunk.id, side: cross >= 0 ? 1 : -1, shared: atStart ? shared : [...shared].reverse() });
  }
  return branches;
}

function emitRailServiceFeature(
  ctx: RailEmitContext,
  sv: number,
  slot: number,
  coords: Point2D[],
  lanes: number,
  band: number,
  route: number,
): void {
  if (coords.length < 2) return;
  // Goods services are category 9 (drawn as a chain of wagons) and tagged `goods: 1`; expresses
  // category 10 (a double line: two bands of the colour with a light rule between) with `express: 1`.
  const goods = ctx.goodsIds.has(sv);
  const express = ctx.expressIds.has(sv);
  const scalarA = ctx.colour.get(sv) ?? sv;
  ctx.railServiceFeatures.push({
    type: 'Feature',
    id: sv,
    properties: goods
      ? { category: 9, scalarA, scalarB: slot, serviceId: sv, lanes, band, route, goods: 1 }
      : express
        ? { category: 10, scalarA, scalarB: slot, serviceId: sv, lanes, band, route, express: 1 }
        : { category: 8, scalarA, scalarB: slot, serviceId: sv, lanes, band, route },
    geometry: { type: 'LineString', coordinates: coords },
  });
}

function emitTrunkAndBranchServices(
  ctx: RailEmitContext,
  routeById: ReadonlyMap<number, Route>,
  byRoute: ReadonlyMap<number, number[]>,
  riders: ReadonlyMap<number, Array<{ sv: number; pts: Point2D[] }>>,
  ownPart: ReadonlyMap<number, Point2D[]>,
  branches: ReadonlyMap<number, BranchSpec>,
  drawnPts: ReadonlyMap<number, Point2D[]>,
  branchLeftSlotSign: number,
): void {
  const branchRiders = new Map<number, BranchRider[]>();
  const branchWay = new Map<number, boolean>();
  for (const [id, b] of branches) {
    const along = drawnPts.get(b.trunk);
    if (!along) continue;
    const same = runsSameWay(b.shared, along);
    branchWay.set(id, same);
    for (const sv of byRoute.get(id) ?? []) {
      (branchRiders.get(b.trunk) ?? branchRiders.set(b.trunk, []).get(b.trunk)!).push({
        sv,
        side: same ? b.side : -b.side,
        route: id,
      });
    }
  }
  const slotOnTrunk = new Map<string, number>();
  const lanesOnTrunk = new Map<string, number>();
  const bandOnTrunk = new Map<string, number>();
  const lineIds = new Set([...byRoute.keys(), ...riders.keys(), ...branchRiders.keys()]);
  for (const id of [...lineIds].sort((a, b) => a - b)) {
    const r = routeById.get(id);
    if (!r || branches.has(id)) continue;
    const pts = drawnPts.get(id) ?? flatCoordsToLine(r.coordinates);
    if (pts.length < 2) continue;
    const own = [...(byRoute.get(id) ?? [])];
    const ride = riders.get(id) ?? [];
    const bRide = branchRiders.get(id) ?? [];
    // Branch services take the lanes on the side their branch leaves by (owner, 2026-11-21: lines
    // meeting outside a station run side by side and line up where they part).
    const left = [...new Set(bRide.filter((x) => x.side > 0).map((x) => x.sv))].sort((a, b) => a - b);
    const right = [...new Set(bRide.filter((x) => x.side <= 0).map((x) => x.sv))].sort((a, b) => a - b);
    const middle = [...new Set([...own, ...ride.map((x) => x.sv)])]
      .filter((sv) => !left.includes(sv) && !right.includes(sv))
      .sort((a, b) => a - b);
    const lanes = branchLeftSlotSign > 0 ? [...right, ...middle, ...left] : [...left, ...middle, ...right];
    const slotOf = (sv: number): number => lanes.indexOf(sv) - (lanes.length - 1) / 2;
    const byId = [...lanes].sort((a, b) => a - b);
    for (const x of bRide) {
      slotOnTrunk.set(`${x.route}:${x.sv}`, slotOf(x.sv));
      lanesOnTrunk.set(`${x.route}:${x.sv}`, lanes.length);
      bandOnTrunk.set(`${x.route}:${x.sv}`, byId.indexOf(x.sv));
    }
    if (ownPart.has(id)) {
      own.sort((a, b) => a - b).forEach((sv, k) => emitRailServiceFeature(ctx, sv, k - (own.length - 1) / 2, pts, own.length, k, id));
      continue;
    }
    for (const sv of own) emitRailServiceFeature(ctx, sv, slotOf(sv), pts, lanes.length, byId.indexOf(sv), id);
    for (const x of ride) emitRailServiceFeature(ctx, x.sv, slotOf(x.sv), orientSameWay(x.pts, pts), lanes.length, byId.indexOf(x.sv), id);
  }
  // A branch is drawn whole, shared run and its own track, at the lane it has on the trunk, so its
  // line runs on unbroken where it leaves the track.
  for (const [id] of branches) {
    const r = routeById.get(id)!;
    const all = flatCoordsToLine(r.coordinates);
    const atStart = Math.min(...r.sharedSpans![0]!) === 0;
    const pts = atStart ? all : [...all].reverse();
    const same = branchWay.get(id) ?? true;
    for (const sv of byRoute.get(id) ?? []) {
      const slot = slotOnTrunk.get(`${id}:${sv}`);
      if (slot === undefined) continue;
      emitRailServiceFeature(ctx, sv, same ? slot : -slot, pts, lanesOnTrunk.get(`${id}:${sv}`) ?? 1, bandOnTrunk.get(`${id}:${sv}`) ?? 0, id);
    }
  }
}

/** Part of `buildWorldGeoJsonSources`: Set-up. */
export function worldGeoJsonSourcesStep3(
  args: BuildWorldGeoJsonSourcesArgs, railServiceFeaturesPart: WorldGeoJsonSourcesRailServiceFeatures,
) {
  const { state } = args;
  const { BRANCH_LEFT_SLOT_SIGN, railServiceFeatures } = railServiceFeaturesPart;
  // Passenger and goods services are both drawn (goods as a chain of wagons, category 9), over the same track.
  const services = state.railServices ?? [];
  const byRoute = new Map<number, number[]>();
  for (const sv of services) {
    for (const id of new Set(railServicePaths(sv).flatMap((p) => p.routeIds))) {
      (byRoute.get(id) ?? byRoute.set(id, []).get(id)!).push(sv.id);
    }
  }
  const routeById = new Map(state.routes.map((r) => [r.id, r]));
  const emitCtx: RailEmitContext = {
    railServiceFeatures,
    colour: assignRailServiceColors(services, state.routes),
    goodsIds: new Set(services.filter((sv) => sv.kind === 'goods').map((sv) => sv.id)),
    expressIds: new Set(services.filter((sv) => sv.pattern === 'express').map((sv) => sv.id)),
  };
  const flip = computeStretchFlips(services, routeById, byRoute);
  const { riders, ownPart } = collectChordRiders(state, routeById, byRoute);
  const branches = collectBranchSpecs(state, routeById, byRoute, ownPart);
  // Each trunk's drawn points (in its drawn direction), for orienting its branches.
  const drawnPts = new Map<number, Point2D[]>();
  for (const id of new Set([...byRoute.keys(), ...riders.keys(), ...[...branches.values()].map((b) => b.trunk)])) {
    const r = routeById.get(id);
    if (!r) continue;
    const pts = ownPart.get(id) ?? flatCoordsToLine(r.coordinates);
    if (flip.get(id)) pts.reverse();
    drawnPts.set(id, pts);
  }
  emitTrunkAndBranchServices(emitCtx, routeById, byRoute, riders, ownPart, branches, drawnPts, BRANCH_LEFT_SLOT_SIGN);
}

export type WorldGeoJsonSourcesStep3 = ReturnType<typeof worldGeoJsonSourcesStep3>;
