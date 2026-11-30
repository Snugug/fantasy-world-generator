import { detAtan2, detCos } from '../det-math.js';
import type { PlanCalls } from './plan-calls.js';
import type { PlanCorridor } from './plan-corridor.js';
import type { PlanEconomy } from './plan-economy.js';
import type { PlanRouteLine } from './plan-route-line.js';
import type { PlanWorld } from './plan-world.js';
import { RAILWAY_ENGINEERING_RULES } from './rules.js';

/** Whether a line runs side by side with another or crowds a station. */
export function planCrowding(
  worldPart: PlanWorld, economyPart: PlanEconomy, callsPart: PlanCalls, corridorPart: PlanCorridor, routeLinePart: PlanRouteLine,
) {
  const { R, chainByPair, chainList, dist, nodeLat, nodeLon, pairKeyOf, railGraph, settlementById, splitAtStations } = worldPart;
  const { railLinks, railMetersOver } = economyPart;
  const { RULES } = callsPart;
  const { neighboursWhy } = corridorPart;
  const { stopsOn } = routeLinePart;
  // Rules every line is checked against as it is laid.
  /** No two stretches out of one station run to places within sideBySideDeg of each other. */
  const sideBySideOk = (path: ReadonlyArray<number>, links: Map<number, Array<[number, number]>> = railLinks(splitAtStations(path))): boolean => {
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
    return true;
  };
  /**
   * Within 80 km of every station on `path`, the track is at most 1.5 times what the stations there
   * need: their spanning tree by rail plus one radius per track at the centre (rail-shapes measure).
   */
  const densityOk = (path: ReadonlyArray<number>, links: Map<number, Array<[number, number]>> = railLinks(splitAtStations(path))): boolean => {
    const radius = RULES.densityKm * 1000;
    const pathSegs = splitAtStations(path);
    const stationIds = [...links.keys()];
    // A stretch whose box lies clear of the circle by this much has no track in it.
    const clear = radius * 1.01 + 1;
    for (const c of stopsOn(path)) {
      const cosLat = detCos((c.lat * Math.PI) / 180);
      const cLon = c.lon;
      const cLat = c.lat;
      const xOf = (lon: number): number => ((lon - cLon) * Math.PI) / 180 * R * cosLat;
      const yOf = (lat: number): number => ((lat - cLat) * Math.PI) / 180 * R;
      const inside = stationIds.filter((id) => dist(settlementById.get(id)!, c) <= radius).sort((a, b) => a - b);
      let track = 0;
      const addTrackOf = (seg: ReadonlyArray<number>): void => {
        if (seg.length < 2) return;
        let ax = xOf(nodeLon[seg[0]!]!);
        let ay = yOf(nodeLat[seg[0]!]!);
        for (let i = 0; i + 1 < seg.length; i++) {
          const bx = xOf(nodeLon[seg[i + 1]!]!);
          const by = yOf(nodeLat[seg[i + 1]!]!);
          const dx = bx - ax;
          const dy = by - ay;
          const qa = dx * dx + dy * dy;
          if (qa >= 1e-6) {
            const qb = 2 * (ax * dx + ay * dy);
            const qc = ax * ax + ay * ay - radius * radius;
            const disc = qb * qb - 4 * qa * qc;
            if (disc > 0) {
              const t0 = Math.max(0, (-qb - Math.sqrt(disc)) / (2 * qa));
              const t1 = Math.min(1, (-qb + Math.sqrt(disc)) / (2 * qa));
              if (t1 > t0) track += Math.sqrt(qa) * (t1 - t0);
            }
          }
          ax = bx;
          ay = by;
        }
      };
      // The stretches as planned, then the path's own.
      for (let k = 0; k < chainList.length; k++) {
        const ch = chainList[k]!;
        let box = ch.box;
        if (!box) {
          box = ch.box = new Float64Array([Infinity, -Infinity, Infinity, -Infinity]);
          for (const cell of ch.chain) {
            const lon = nodeLon[cell]!;
            const lat = nodeLat[cell]!;
            if (lon < box[0]!) box[0] = lon;
            if (lon > box[1]!) box[1] = lon;
            if (lat < box[2]!) box[2] = lat;
            if (lat > box[3]!) box[3] = lat;
          }
        }
        if (xOf(box[0]!) > clear || xOf(box[1]!) < -clear || yOf(box[2]!) > clear || yOf(box[3]!) < -clear) continue;
        addTrackOf(ch.chain);
      }
      for (const seg of pathSegs) addTrackOf(seg);
      let mst = 0;
      const inTree = new Set<number>([inside[0] ?? c.id]);
      const best = new Map<number, number>();
      let last = inside[0] ?? c.id;
      while (inTree.size < inside.length) {
        const from = railMetersOver(links, last).meters;
        for (const id of inside) if (!inTree.has(id)) best.set(id, Math.min(best.get(id) ?? Infinity, from.get(id) ?? Infinity));
        let next = -1;
        let d = Infinity;
        for (const id of inside) if (!inTree.has(id) && (next < 0 || best.get(id)! < d)) (next = id), (d = best.get(id)!);
        if (Number.isFinite(d)) mst += d;
        inTree.add(next);
        last = next;
      }
      const tracks = links.get(c.id)?.length ?? 0;
      if (track > RULES.densityLimit * (mst + radius * Math.max(2, tracks)) + 1) {
        neighboursWhy.now = `${Math.round(track / 1000)} km of track within ${RULES.densityKm} km of ${c.name}`;
        return false;
      }
    }
    return true;
  };
  /** Station sides: the side of `station` a stretch to neighbour `other` leaves by (0 when it has no axis). */
  const sideToward = (station: number, other: number): number => {
    const s = settlementById.get(station)!;
    const chain = chainByPair.get(pairKeyOf(station, other));
    if (!chain) return 0;
    return railGraph.now.sideOf(s.cellId, station < other ? chain[1]! : chain[chain.length - 2]!);
  };
  /**
   * After `path`, no two stations of it and others under neighbourKm (farKm) apart that a train links
   * without reversing are more than neighbourDetour (farDetour) times that apart along the run, and
   * no line ends pointed at a station under farKm ahead that is farDetour times that by rail.
   */
  /** `end>station`: whether a line can reach the station from that end at all (see the stop-short check). */
  const reachableAhead = new Map<string, boolean>();
  /** Whether a run round a ring back to a station is left out of the detour limits (see the major places). */
  const ringsAreNoJourney = { now: false };
  return { densityOk, reachableAhead, ringsAreNoJourney, sideBySideOk, sideToward };
}

export type PlanCrowding = ReturnType<typeof planCrowding>;
