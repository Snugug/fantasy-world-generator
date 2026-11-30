import { haversineMeters, mercatorNormalizedToLonLat } from '../det-geo.js';
import { detAcos, detCos } from '../det-math.js';
import { edgeKey } from './dry-land.js';
import type { EmitRailArgs } from './emit-args.js';

export interface Chain {
  u: number;
  v: number;
  cells: number[];
}
/** The chains of track between stations, the side each leaves its station on, and its tangent and throat there. */
export function emitChains(args: EmitRailArgs) {
  const { continuingFirst, crossingTangent, nodeNx, nodeNy, railGraph, settlementByCell, state, stationStretches } = args;
  const chains: Chain[] = [];
  const visited = new Set<number>();
  const nodes = [...railGraph.nodeNeighbors.keys()]
    .filter((c) => settlementByCell.has(c) || railGraph.nodeNeighbors.get(c)!.size !== 2)
    .sort((a, b) => a - b);
  const isStop = new Set(nodes);
  for (const start of nodes) {
    const nbs = [...railGraph.nodeNeighbors.get(start)!].sort((a, b) => a - b);
    for (const first of nbs) {
      if (visited.has(edgeKey(start, first))) continue;
      visited.add(edgeKey(start, first));
      const cellsOut = [start, first];
      let prev = start;
      let cur = first;
      while (!isStop.has(cur)) {
        let next = -1;
        for (const cand of railGraph.nodeNeighbors.get(cur)!) {
          if (cand !== prev && !visited.has(edgeKey(cur, cand))) {
            next = cand;
            break;
          }
        }
        if (next === -1) break;
        visited.add(edgeKey(cur, next));
        cellsOut.push(next);
        prev = cur;
        cur = next;
      }
      const end = cellsOut[cellsOut.length - 1]!;
      chains.push({
        u: start,
        v: end,
        cells: cellsOut,
      });
    }
  }
  // Stretches through a junction in open country: the graph walk above stops at the junction (it is
  // no station), so those stretches are taken whole from the lines, station to station. The first of
  // them laid over a piece of track lays it; the others run on it to the junction and leave there.
  const isJunction = (c: number): boolean => !settlementByCell.has(c) && (railGraph.nodeNeighbors.get(c)?.size ?? 0) >= 3;
  for (const cells of [...stationStretches].sort((a, b) => a[0]! - b[0]! || a[a.length - 1]! - b[b.length - 1]!)) {
    if (cells.length < 3 || !cells.slice(1, -1).some(isJunction)) continue;
    chains.push({ u: cells[0]!, v: cells[cells.length - 1]!, cells: cells.slice() });
  }
  // Every track at a station leaves along the station's axis, so tracks that continue each other
  // share a tangent there. Tracks leaving the same end run together for one handle length, then part.
  // The end of the station a track leaves by: the side the line is heading for some way out
  // (owner, 2026-11-19: Pakanaskia's line, at right angles to Okintelle's axis, left by the far end
  // because its first cell lay a little that way, and then could not run on to Thal), not the side
  // its first cell happens to lie on.
  const sideByStart = new Map<string, number>();
  const SIDE_SIGHT_M = 30_000;
  const { mesh, meta } = state;
  /** The cell some way out along `cellsOut` (from a station): where the line is heading. */
  const sightCell = (station: number, cellsOut: ReadonlyArray<number>): number => {
    for (const c of cellsOut) {
      if (haversineMeters(mesh.cellLon[station]!, mesh.cellLat[station]!, mesh.cellLon[c]!, mesh.cellLat[c]!, meta.planetRadiusMeters) >= SIDE_SIGHT_M) return c;
    }
    return cellsOut[cellsOut.length - 1]!;
  };
  const legsOut = new Map<number, Array<{ first: number; d: [number, number] }>>();
  const addLeg = (station: number, cellsOut: ReadonlyArray<number>): void => {
    if (!railGraph.stationAxis.has(station) || cellsOut.length < 2) return;
    (legsOut.get(station) ?? legsOut.set(station, []).get(station)!).push({ first: cellsOut[1]!, d: railGraph.dirFrom(station, sightCell(station, cellsOut)) });
  };
  for (const ch of chains) {
    addLeg(ch.u, ch.cells);
    addLeg(ch.v, [...ch.cells].reverse());
  }
  // A track heading well off the axis leaves by the end it heads for. One heading nearly across
  // the axis (within 30° of square to it) could leave by either: it leaves by the end opposite the
  // track it lines up with best, so the line the map shows straightest is straight on the track
  // (owner, 2026-11-19: Quang–Xuzhou–Changzi; Pinsk–Ugano–Grod; Pakanaskia–Okintelle–Thal).
  const ACROSS = 0.5;
  for (const [station, legs] of legsOut) {
    const axis = railGraph.stationAxis.get(station)!;
    const along = (d: [number, number]): number => d[0] * axis[0] + d[1] * axis[1];
    const side = new Map<number, number>();
    for (const l of legs) if (Math.abs(along(l.d)) >= ACROSS) side.set(l.first, along(l.d) >= 0 ? 1 : -1);
    for (const l of legs) {
      if (side.has(l.first)) continue;
      let partner: { first: number; d: [number, number] } | null = null;
      // The track it lines up with best (owner, 2026-11-19: Pakanaskia runs on to Thal at Okintelle)
      // where that is clear; where two line up about as well (within 20°), the one its trains
      // continue on (spec 2026-11-20, junction rule: most of its tonnes beyond, else the track whose
      // line ends soonest: Chaoxian, the Abilley line on to Jing).
      const ranked = legs
        .filter((o) => o !== l)
        .map((o) => ({ o, turn: detAcos(Math.max(-1, Math.min(1, -(l.d[0] * o.d[0] + l.d[1] * o.d[1])))) }))
        .sort((x, y) => x.turn - y.turn || x.o.first - y.o.first);
      if (ranked.length > 0) {
        partner = ranked[0]!.o;
        const close = ranked.filter((x) => x.turn - ranked[0]!.turn < (20 * Math.PI) / 180).map((x) => x.o.first);
        if (close.length > 1) {
          const cont = continuingFirst(station, l.first, close);
          if (cont !== null) partner = legs.find((o) => o.first === cont) ?? partner;
        }
      }
      // Never by a hook of more than 100° beside the station (the track layer's hairpin limit): a
      // track heading that far from the partner's far end leaves by its own end, and the line ends
      // there (owner, 2026-11-21: Abilley's line made "a harsh 90 degree turn" round Chaoxian to run on
      // to Jing; it ends at Chaoxian).
      if (partner && side.has(partner.first) && along(l.d) * -side.get(partner.first)! < -0.17) side.set(l.first, along(l.d) >= 0 ? 1 : -1);
      else if (partner && side.has(partner.first)) side.set(l.first, -side.get(partner.first)!);
      else {
        const own = along(l.d) >= 0 ? 1 : -1;
        side.set(l.first, own);
        if (partner) side.set(partner.first, -own);
      }
    }
    for (const [first, sd] of side) sideByStart.set(`${station}:${first}`, sd);
  }
  const sideOfStart = (station: number, first: number): number => sideByStart.get(`${station}:${first}`) ?? railGraph.sideOf(station, first);
  /** The crossing line's way out at `station` for its track whose first cell is `first`, if any (found by the station at the track's far end). */
  const crossingByFirst = new Map<string, [number, number]>();
  for (const ch of chains) {
    for (const [st, first, far] of [
      [ch.u, ch.cells[1]!, ch.v],
      [ch.v, ch.cells[ch.cells.length - 2]!, ch.u],
    ] as const) {
      const way = crossingTangent.get(st)?.find((w) => w.far === far);
      if (way) crossingByFirst.set(`${st}:${first}`, way.dir);
    }
  }
  const crossingAt = (station: number, first: number): [number, number] | null => crossingByFirst.get(`${station}:${first}`) ?? null;
  const tangentAt = (station: number, first: number): [number, number] | null => {
    const crossing = crossingAt(station, first);
    if (crossing) return crossing;
    const axis = railGraph.stationAxis.get(station);
    if (!axis) return null;
    const side = sideOfStart(station, first);
    return [axis[0] * side, axis[1] * side];
  };
  const throatSpan = new Map<string, number>();
  const throatKey = (station: number, first: number): string =>
    crossingAt(station, first) ? `${station}:x${first}` : `${station}:${sideOfStart(station, first)}`;
  for (const [station, nbs] of railGraph.nodeNeighbors) {
    if (!railGraph.stationAxis.has(station)) continue;
    for (const nb of nbs) {
      const span = Math.hypot(nodeNx[nb]! - nodeNx[station]!, nodeNy[nb]! - nodeNy[station]!);
      const key = throatKey(station, nb);
      throatSpan.set(key, Math.min(throatSpan.get(key) ?? Infinity, span));
    }
  }
  /** A Mercator direction at a station as a (lon·cos lat, lat) direction. */
  const lonLatDirOf = (station: number, d: [number, number]): [number, number] => {
    const [lon0, lat0] = mercatorNormalizedToLonLat(nodeNx[station]!, nodeNy[station]!);
    const [lon1, lat1] = mercatorNormalizedToLonLat(nodeNx[station]! + d[0] * 1e-5, nodeNy[station]! + d[1] * 1e-5);
    const dx = (lon1 - lon0) * detCos((lat0 * Math.PI) / 180);
    const dy = lat1 - lat0;
    const len = Math.sqrt(dx * dx + dy * dy);
    return len > 0 ? [dx / len, dy / len] : [1, 0];
  };
  return { chains, lonLatDirOf, mesh, meta, sideOfStart, tangentAt };
}

export type EmitChains = ReturnType<typeof emitChains>;
