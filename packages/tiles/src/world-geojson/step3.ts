import type { BuildWorldGeoJsonSourcesArgs } from './build-world-geo-json-sources-args.js';
import { flatCoordsToLine, type Point2D } from './group-rings-into-polygons.js';
import type { WorldGeoJsonSourcesRailServiceFeatures } from './rail-service-features.js';
import type { RailService, Route } from '@fantasy-maps/core';

/** Part of `buildWorldGeoJsonSources`: Set-up. */
export function worldGeoJsonSourcesStep3(
  args: BuildWorldGeoJsonSourcesArgs, railServiceFeaturesPart: WorldGeoJsonSourcesRailServiceFeatures,
) {
  const { state } = args;
  const { BRANCH_LEFT_SLOT_SIGN, railServiceFeatures } = railServiceFeaturesPart;
  {
    // Passenger and goods services are both drawn (goods as a chain of wagons, category 9), over the same track.
    const services = state.railServices ?? [];
    // A line's short workings are drawn as the line (rail-service-patterns.ts rule 1): where one runs
    // a station beyond the line's end, the line is drawn on over that stretch in its own colour.
    const pathsOf = (sv: RailService): Array<{ stationIds: number[]; routeIds: number[] }> => [sv, ...(sv.shortWorkings ?? [])];
    const byRoute = new Map<number, number[]>();
    for (const sv of services)
      for (const id of new Set(pathsOf(sv).flatMap((p) => p.routeIds))) (byRoute.get(id) ?? byRoute.set(id, []).get(id)!).push(sv.id);
    const routeById = new Map(state.routes.map((r) => [r.id, r]));
    // Colours: services that share a station or a stretch never share a colour (greedy, most
    // entangled first), so every service can be followed through the ten-colour palette.
    const meets = new Map<number, Set<number>>(services.map((sv) => [sv.id, new Set<number>()]));
    const atStation = new Map<number, number[]>();
    for (const sv of services)
      for (const st of new Set(pathsOf(sv).flatMap((p) => p.stationIds))) (atStation.get(st) ?? atStation.set(st, []).get(st)!).push(sv.id);
    for (const r of state.routes) {
      if (r.medium !== 'rail') continue;
      for (const st of [r.fromSettlementId, r.toSettlementId]) {
        const list = atStation.get(st);
        if (list) for (const id of byRoute.get(r.id) ?? []) if (!list.includes(id)) list.push(id);
      }
    }
    // Services meet where they share a station, and where they call at the two ends of one stretch
    // of track (lines a stretch apart lie side by side on the map and need telling apart too).
    const groups: number[][] = [...atStation.values(), ...byRoute.values()];
    for (const r of state.routes) {
      if (r.medium !== 'rail') continue;
      groups.push([...new Set([...(atStation.get(r.fromSettlementId) ?? []), ...(atStation.get(r.toSettlementId) ?? [])])]);
    }
    for (const group of groups) for (const a of group) for (const b of group) if (a !== b) meets.get(a)?.add(b);
    // The palette as the renderer draws it (default-shaders.ts, service lines), to pick for each
    // service the free colour least like those of the services it meets (owner, 2026-11-19:
    // neighbouring lines must be easy to tell apart).
    const PALETTE: ReadonlyArray<readonly [number, number, number]> = [
      [0.85, 0.11, 0.11], [0.96, 0.52, 0.04], [0.85, 0.72, 0.0], [0.13, 0.59, 0.2], [0.62, 0.85, 0.1],
      [0.89, 0.13, 0.62], [0.58, 0.29, 0.84], [0.08, 0.08, 0.08], [0.99, 0.6, 0.72], [0.0, 0.8, 0.8],
    ];
    const apart = (a: number, b: number): number => Math.hypot(PALETTE[a]![0] - PALETTE[b]![0], PALETTE[a]![1] - PALETTE[b]![1], PALETTE[a]![2] - PALETTE[b]![2]);
    const colour = new Map<number, number>();
    // Passenger services are coloured first, among themselves, so goods services never change their
    // colours; goods services then take colours apart from every service they meet, passenger or
    // goods. One palette for both: a goods line is told from a passenger one by its look (drawn as a
    // chain of wagons, default-shaders.ts), and from the lines beside it by its colour.
    const isGoods = (sv: RailService): boolean => sv.kind === 'goods';
    const goodsIds = new Set(services.filter(isGoods).map((sv) => sv.id));
    // Expresses (category 10, `express: 1`) are coloured after the all-stations lines, so adding
    // one never recolours a line, and before goods.
    const isExpress = (sv: RailService): boolean => sv.pattern === 'express';
    const expressIds = new Set(services.filter(isExpress).map((sv) => sv.id));
    const rank = (sv: RailService): number => (isGoods(sv) ? 2 : isExpress(sv) ? 1 : 0);
    // How entangled a service is: a passenger service counts only the passenger services it meets.
    const tangle = (sv: RailService): number =>
      isGoods(sv) ? meets.get(sv.id)!.size : [...meets.get(sv.id)!].filter((o) => !goodsIds.has(o)).length;
    const colourOrder = [...services].sort(
      (x, y) => rank(x) - rank(y) || tangle(y) - tangle(x) || x.id - y.id,
    );
    for (const sv of colourOrder) {
      const near = [...meets.get(sv.id)!].map((o) => colour.get(o)).filter((c): c is number => c !== undefined);
      const used = new Array<number>(PALETTE.length).fill(0);
      for (const c of colour.values()) used[c]!++;
      // Free colours first; of those, the one furthest from every neighbour's, then the least used.
      let best = -1;
      let bestKey: [number, number, number] = [0, 0, 0];
      for (let k = 0; k < PALETTE.length; k++) {
        const free = near.includes(k) ? 0 : 1;
        const gap = near.length > 0 ? Math.min(...near.map((c) => apart(k, c))) : 1;
        const key: [number, number, number] = [free, gap, -used[k]!];
        if (best === -1 || key[0] > bestKey[0] || (key[0] === bestKey[0] && (key[1] > bestKey[1] + 1e-9 || (Math.abs(key[1] - bestKey[1]) <= 1e-9 && key[2] > bestKey[2])))) {
          best = k;
          bestKey = key;
        }
      }
      colour.set(sv.id, best);
    }
    // Lanes: services on a stretch are drawn side by side in one order (by service id) along the
    // whole of a line (owner, 2026-11-19), so each stretch is drawn in the direction the services
    // through it run: stretches a service runs from one onto the next point the same way.
    const flip = new Map<number, boolean>();
    const links = new Map<number, Array<{ to: number; odd: boolean }>>();
    for (const path of services.flatMap(pathsOf)) {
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
    // A triangle's chord stretch runs on its two lines' track either side of the chord (its
    // sharedSpans). There its services take lanes beside those of the line whose track it is, in
    // that line's direction, so lines sharing track show side by side (owner, 2026-11-19); only
    // the chord's own curve is drawn as its own.
    const pairKey = (a: number, b: number): string => (a < b ? `${a}:${b}` : `${b}:${a}`);
    const railByPair = new Map<string, number>();
    for (const r of state.routes) if (r.medium === 'rail' && !(r.sharedSpans && r.sharedSpans.length)) railByPair.set(pairKey(r.fromSettlementId, r.toSettlementId), r.id);
    const cellToSettlement = new Map(state.settlements.map((st) => [st.cellId, st.id]));
    /** For each line route: the chord services riding on it, with the chord's points that lie on it. */
    const riders = new Map<number, Array<{ sv: number; pts: Point2D[] }>>();
    const ownPart = new Map<number, Point2D[]>();
    for (const [id, svs] of byRoute) {
      const r = routeById.get(id);
      if (!r || !r.sharedSpans || r.sharedSpans.length < 2) continue;
      let junction = -1;
      for (let i = 1; i + 1 < r.cellPath.length && junction < 0; i++) {
        const st = cellToSettlement.get(r.cellPath[i]!);
        if (st !== undefined && railByPair.has(pairKey(r.fromSettlementId, st)) && railByPair.has(pairKey(st, r.toSettlementId))) junction = st;
      }
      if (junction < 0) continue;
      const all = flatCoordsToLine(r.coordinates);
      const [s0, s1] = [...r.sharedSpans].sort((x, y) => x[0] - y[0]);
      const legs: Array<[number, Point2D[]]> = [
        [railByPair.get(pairKey(r.fromSettlementId, junction))!, all.slice(s0![0], s0![1] + 1)],
        [railByPair.get(pairKey(junction, r.toSettlementId))!, all.slice(s1![0], s1![1] + 1)],
      ];
      for (const [leg, legPts] of legs) for (const sv of svs) (riders.get(leg) ?? riders.set(leg, []).get(leg)!).push({ sv, pts: legPts });
      ownPart.set(id, all.slice(s0![1], s1![0] + 1));
    }
    // A branch through a junction in open country runs on another line's track at one end (or both)
    // out to its junction (its sharedSpans touch its ends; no station joins them). There too its
    // services take lanes beside those of the line whose track it is (owner, 2026-11-21).
    const railFrom = new Map<number, Route[]>();
    for (const r of state.routes) {
      if (r.medium !== 'rail' || (r.sharedSpans && r.sharedSpans.length)) continue;
      for (const st of [r.fromSettlementId, r.toSettlementId]) (railFrom.get(st) ?? railFrom.set(st, []).get(st)!).push(r);
    }
    /** The line route leaving station `st` by the same first cell as `cells` (read from `st`). */
    const trunkFrom = (st: number, cells: ArrayLike<number>, fromStart: boolean): Route | undefined => {
      const n = cells.length;
      const second = fromStart ? cells[1] : cells[n - 2];
      return (railFrom.get(st) ?? []).find((t) => {
        const m = t.cellPath.length;
        return t.fromSettlementId === st ? t.cellPath[1] === second : t.cellPath[m - 2] === second;
      });
    };
    /** Branches drawn whole at one lane: route id → the trunk they share track with, their side of it, and whether they run the trunk's way. */
    const branches = new Map<number, { trunk: number; side: number; shared: Point2D[] }>();
    for (const [id, svs] of byRoute) {
      const r = routeById.get(id);
      if (!r || !r.sharedSpans || r.sharedSpans.length !== 1 || ownPart.has(id)) continue;
      void svs;
      const all = flatCoordsToLine(r.coordinates);
      const last = all.length - 1;
      const [a0, b0] = r.sharedSpans[0]!;
      const a = Math.min(a0, b0);
      const b = Math.max(a0, b0);
      const atStart = a === 0;
      if (!atStart && b !== last) continue;
      const trunk = trunkFrom(atStart ? r.fromSettlementId : r.toSettlementId, r.cellPath, atStart);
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
    /** For each trunk: the branch services riding it, their side (in the trunk's drawn direction). */
    const branchRiders = new Map<number, Array<{ sv: number; side: number; route: number }>>();
    const sameWay = (pts: Point2D[], along: Point2D[]): Point2D[] => {
      // Orient `pts` (a run of `along`'s points) the way `along` runs.
      const first = along.findIndex((p) => p[0] === pts[0]![0] && p[1] === pts[0]![1]);
      const last = along.findIndex((p) => p[0] === pts[pts.length - 1]![0] && p[1] === pts[pts.length - 1]![1]);
      return first >= 0 && last >= 0 && first > last ? [...pts].reverse() : pts;
    };
    const emit = (sv: number, slot: number, coords: Point2D[], lanes: number, band: number, route: number): void => {
      if (coords.length < 2) return;
      // Goods services are category 9 (drawn as a chain of wagons) and tagged `goods: 1`; expresses
      // category 10 (a double line: two bands of the colour with a light rule between) with `express: 1`.
      // `lanes`: how many services share the stretch (slots run from -(lanes - 1) / 2 to (lanes - 1) / 2),
      // `route`: the stretch of track it is drawn along; and `band`: its place among them by service id, its band across each running track at street
      // zoom (line-buffer.ts serviceLaneCode; the stations' tracks order theirs the same way,
      // generator station-layout.ts `assignStationServices`).
      const goods = goodsIds.has(sv);
      const express = expressIds.has(sv);
      railServiceFeatures.push({
        type: 'Feature',
        id: sv,
        properties: goods
          ? { category: 9, scalarA: colour.get(sv) ?? sv, scalarB: slot, serviceId: sv, lanes, band, route, goods: 1 }
          : express
            ? { category: 10, scalarA: colour.get(sv) ?? sv, scalarB: slot, serviceId: sv, lanes, band, route, express: 1 }
            : { category: 8, scalarA: colour.get(sv) ?? sv, scalarB: slot, serviceId: sv, lanes, band, route },
        geometry: { type: 'LineString', coordinates: coords },
      });
    };
    // Each trunk's drawn points (in its drawn direction), for orienting its branches.
    const drawnPts = new Map<number, Point2D[]>();
    for (const id of new Set([...byRoute.keys(), ...riders.keys(), ...[...branches.values()].map((b) => b.trunk)])) {
      const r = routeById.get(id);
      if (!r) continue;
      const pts = ownPart.get(id) ?? flatCoordsToLine(r.coordinates);
      if (flip.get(id)) pts.reverse();
      drawnPts.set(id, pts);
    }
    /** Whether `run` (station → junction) runs the way `along` is drawn. */
    // The run starts at the station, an end of the trunk: it runs the trunk's way when the trunk is drawn from that end.
    const runsSameWay = (run: Point2D[], along: Point2D[]): boolean => {
      const first = along[0]!;
      const last = along[along.length - 1]!;
      const d0 = (first[0] - run[0]![0]) ** 2 + (first[1] - run[0]![1]) ** 2;
      const d1 = (last[0] - run[0]![0]) ** 2 + (last[1] - run[0]![1]) ** 2;
      return d0 <= d1;
    };
    const branchWay = new Map<number, boolean>();
    for (const [id, b] of branches) {
      const along = drawnPts.get(b.trunk);
      if (!along) continue;
      const same = runsSameWay(b.shared, along);
      branchWay.set(id, same);
      for (const sv of byRoute.get(id) ?? []) (branchRiders.get(b.trunk) ?? branchRiders.set(b.trunk, []).get(b.trunk)!).push({ sv, side: same ? b.side : -b.side, route: id });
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
      const middle = [...new Set([...own, ...ride.map((x) => x.sv)])].filter((sv) => !left.includes(sv) && !right.includes(sv)).sort((a, b) => a - b);
      const lanes = BRANCH_LEFT_SLOT_SIGN > 0 ? [...right, ...middle, ...left] : [...left, ...middle, ...right];
      const slotOf = (sv: number): number => lanes.indexOf(sv) - (lanes.length - 1) / 2;
      for (const x of bRide) slotOnTrunk.set(`${x.route}:${x.sv}`, slotOf(x.sv));
      for (const x of bRide) lanesOnTrunk.set(`${x.route}:${x.sv}`, lanes.length);
      const byId = [...lanes].sort((a, b) => a - b);
      for (const x of bRide) bandOnTrunk.set(`${x.route}:${x.sv}`, byId.indexOf(x.sv));
      if (ownPart.has(id)) {
        own.sort((a, b) => a - b).forEach((sv, k) => emit(sv, k - (own.length - 1) / 2, pts, own.length, k, id));
        continue;
      }
      for (const sv of own) emit(sv, slotOf(sv), pts, lanes.length, byId.indexOf(sv), id);
      for (const x of ride) emit(x.sv, slotOf(x.sv), sameWay(x.pts, pts), lanes.length, byId.indexOf(x.sv), id);
    }
    // A branch is drawn whole, shared run and its own track, at the lane it has on the trunk, so its
    // line runs on unbroken where it leaves the track.
    for (const [id] of branches) {
      const r = routeById.get(id)!;
      const all = flatCoordsToLine(r.coordinates);
      const b = branches.get(id)!;
      const atStart = Math.min(...r.sharedSpans![0]!) === 0;
      // Drawn from the station along the shared run, out past the junction.
      const pts = atStart ? all : [...all].reverse();
      const same = branchWay.get(id) ?? true;
      for (const sv of byRoute.get(id) ?? []) {
        const slot = slotOnTrunk.get(`${id}:${sv}`);
        if (slot === undefined) continue;
        emit(sv, same ? slot : -slot, pts, lanesOnTrunk.get(`${id}:${sv}`) ?? 1, bandOnTrunk.get(`${id}:${sv}`) ?? 0, id);
      }
      void b;
    }
  }
}

export type WorldGeoJsonSourcesStep3 = ReturnType<typeof worldGeoJsonSourcesStep3>;
