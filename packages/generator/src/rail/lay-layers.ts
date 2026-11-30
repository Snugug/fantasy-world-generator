// The layers a stretch is searched in, and the steps through a station gate.
import { haversineMeters } from '../det-geo.js';
import { detCos } from '../det-math.js';
import { findNearestCell, getSharedVoronoiEdge } from '../voronoi-geom.js';
import {
  type Cand,
  chordCache,
  GATE_MARGIN,
  GATE_POINTS,
  JUNCTION_THROAT_METERS,
  type Layers,
  type LayRules,
  offsetPoint,
  THROAT_METERS,
} from './lay-rules.js';
import type { WorldState } from '@fantasy-maps/core';

export function buildLayers(
  state: WorldState,
  cells: ReadonlyArray<number>,
  start: [number, number],
  end: [number, number],
  startOut: [number, number] | null,
  endOut: [number, number] | null,
  junctionEnds: { start?: boolean; end?: boolean; throatMeters?: number },
): Layers {
  const { mesh } = state;
  const cands: Cand[][] = [];
  const cellOf: number[] = [];
  const first = cells[0]!;
  const last = cells[cells.length - 1]!;
  cands.push([{ lon: start[0], lat: start[1], key: `s${first}` }]);
  cellOf.push(first);
  const throat = (at: [number, number], dir: [number, number], cell: number, tag: string, onTrack = false): Cand | null => {
    // A junction's throat is short: the branch begins curving off the track at once, never running
    // on it in a straight line it would lie over and cross.
    const len0 = onTrack ? (junctionEnds.throatMeters ?? JUNCTION_THROAT_METERS) : THROAT_METERS;
    // Shorter where the station stands near its cell's edge, down to about 100 m: a station keeps its
    // axis however little room it has (a line through a station runs straight through it).
    for (let m = len0; m >= Math.min(100, len0 / 4); m /= 2) {
      const p = offsetPoint(state, at[0], at[1], dir, m);
      // At a junction the throat is the track the branch runs beside: it may run on into the track's next cell.
      if (onTrack || findNearestCell(mesh, p[0], p[1], cell) === cell) return { lon: p[0], lat: p[1], key: `${tag}${cell}:${p[0]}:${p[1]}` };
    }
    return null;
  };
  let throatStart = false;
  let throatEnd = false;
  /**
   * A throat leaves by the end of the station the planner chose for it, unless that is a hairpin no
   * train can make: more than 100° from where the line goes both at its next cell and some 30 km out.
   * Either alone is no hairpin: a first cell a little off the end (owner, 2026-11-19: Pakanaskia's
   * line left Okintelle by the far end, and could not run on to Thal), or a line that bends away
   * beyond the station to carry straight on through it (Chaoxian: the Abilley line on to Jing).
   */
  const SIGHT_M = 30_000;
  const sight = (at: [number, number], way: ReadonlyArray<number>): number => {
    for (const c of way) if (haversineMeters(at[0], at[1], mesh.cellLon[c]!, mesh.cellLat[c]!, state.meta.planetRadiusMeters) >= SIGHT_M) return c;
    return way[way.length - 1]!;
  };
  const facing = (at: [number, number], dir: [number, number], towardCell: number): [number, number] => {
    const cosLat = detCos((at[1] * Math.PI) / 180);
    const dx = (mesh.cellLon[towardCell]! - at[0]) * cosLat;
    const dy = mesh.cellLat[towardCell]! - at[1];
    const l = Math.sqrt(dx * dx + dy * dy);
    return l > 0 && (dx * dir[0] + dy * dir[1]) / l < -0.17 ? [-dir[0], -dir[1]] : dir;
  };
  const hairpin = (at: [number, number], dir: [number, number], way: ReadonlyArray<number>): [number, number] => {
    const near = facing(at, dir, way[0]!);
    return near !== dir && facing(at, dir, sight(at, way)) !== dir ? near : dir;
  };
  if (startOut && cells.length >= 2 && !junctionEnds.start) startOut = hairpin(start, startOut, cells.slice(1));
  if (endOut && cells.length >= 2 && !junctionEnds.end) endOut = hairpin(end, endOut, cells.slice(0, -1).reverse());
  if (startOut) {
    const t = throat(start, startOut, first, 't', !!junctionEnds.start);
    if (t) {
      cands.push([t]);
      cellOf.push(first);
      throatStart = true;
    }
  }
  for (let i = 0; i + 1 < cells.length; i++) {
    const u = cells[i]!;
    const v = cells[i + 1]!;
    const edge = getSharedVoronoiEdge(mesh, u, v);
    const layer: Cand[] = [];
    const lo = Math.min(u, v);
    const hi = Math.max(u, v);
    if (edge) {
      // Always ordered from the lower cell's view so the candidate keys are shared by both directions.
      const [a, b] = edge.v0[0] < edge.v1[0] || (edge.v0[0] === edge.v1[0] && edge.v0[1] <= edge.v1[1]) ? [edge.v0, edge.v1] : [edge.v1, edge.v0];
      for (let j = 0; j < GATE_POINTS; j++) {
        const t = GATE_MARGIN + ((1 - 2 * GATE_MARGIN) * j) / (GATE_POINTS - 1);
        layer.push({ lon: a[0] + (b[0] - a[0]) * t, lat: a[1] + (b[1] - a[1]) * t, key: `g${lo}_${hi}_${j}` });
      }
    } else {
      layer.push({ lon: (mesh.cellLon[u]! + mesh.cellLon[v]!) / 2, lat: (mesh.cellLat[u]! + mesh.cellLat[v]!) / 2, key: `m${lo}_${hi}` });
    }
    cands.push(layer);
    cellOf.push(v);
  }
  if (endOut) {
    const t = throat(end, endOut, last, 'u', !!junctionEnds.end);
    if (t) {
      cands.push([t]);
      cellOf.push(last);
      throatEnd = true;
    }
  }
  cands.push([{ lon: end[0], lat: end[1], key: `s${last}` }]);
  return { cands, cellOf, throatStart, throatEnd };
}

/**
 * For three gates in a row (and the cell between the last two), by `p`, `a`, `b` (a point of each):
 * the turn at the middle gate, the cost and breach of the chord on from it, and whether that chord is
 * tunnelled. NaN in `turn`: not yet worked out.
 */
export interface GateSteps {
  turn: Float64Array;
  cost: Float64Array;
  breach: Float64Array;
  tunnel: Uint8Array;
}

/** Kept for one set of rules (one plan of the network): the gates' points and the ground are fixed, the rules price them. */
const gateSteps = new WeakMap<LayRules, Map<string, GateSteps>>();

export function gateStepsOf(rules: LayRules, key: string, pairs: number, into: number): GateSteps {
  let all = gateSteps.get(rules);
  if (!all) gateSteps.set(rules, (all = new Map()));
  let steps = all.get(key);
  if (!steps) {
    steps = { turn: new Float64Array(pairs * into).fill(NaN), cost: new Float64Array(pairs * into), breach: new Float64Array(pairs * into), tunnel: new Uint8Array(pairs) };
    all.set(key, steps);
  }
  return steps;
}

/** Whether a layer's points are a gate's (fixed by the two cells it lies between), not a station's or a throat's. */
export function isGateLayer(layer: ReadonlyArray<Cand>): boolean {
  const first = layer[0]!.key.charCodeAt(0);
  return first === 103 || first === 109; // 'g…' gate points, 'm…' the midpoint where two cells share no edge
}

const DRY_CACHE = new WeakMap<WorldState, Uint8Array>();

/** Drops the chords and dry cells kept for `state`: its cells have moved (see `forgetGround`). */
export function forgetLaidGround(state: WorldState): void {
  chordCache.delete(state);
  DRY_CACHE.delete(state);
}

export function isDry(state: WorldState, c: number): boolean {
  let d = DRY_CACHE.get(state);
  if (!d) {
    d = new Uint8Array(state.mesh.cellCount);
    for (let k = 0; k < d.length; k++) d[k] = state.cells.elevationMeters[k]! >= 0 && state.cells.waterbodyId[k] === -1 ? 1 : 0;
    DRY_CACHE.set(state, d);
  }
  return d[c] === 1;
}
