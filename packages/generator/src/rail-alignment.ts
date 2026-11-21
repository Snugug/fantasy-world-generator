import type { WorldState } from '@fantasy-maps/core';
import { haversineMeters, lonLatToMercatorNormalized, mercatorNormalizedToLonLat } from './det-geo.js';
import { detAcos, detAtan2, detCos, detSin } from './det-math.js';
import { MinHeap } from './min-heap.js';
// rail.ts will import this module too. Nothing of rail.ts is read while this module loads, only
// when a line is laid, so the two may load in either order.
import { GROUND_PROFILE_OPTS, RAILWAY_ENGINEERING_RULES } from './rail.js';
import { stage1GradePenalty } from './rail-economics.js';
import { groundProfileOfPiece } from './rail-ground.js';
import { isDryLandCell } from './road-graph.js';
import { groundElevationAt } from './terrain-ground.js';
import { findNearestCell } from './voronoi-geom.js';

/**
 * Stage 2 of the rail planner (spec docs/superpowers/specs/2026-11-20-rail-free-alignment-design.md):
 * the line itself, laid by a fine search over the ground inside a band of cells around the rough
 * route. The line never has to pass a cell centre; it holds real curve radii, the ruling gradient
 * on the ground (outside tunnels within their cap), its stations' heading tolerances, and it
 * crosses no other track.
 */

export type LineClass = 'main' | 'branch';

export interface AlignmentEnd {
  lon: number;
  lat: number;
  /**
   * Station-centric: the unit mercator vector pointing from the station out along the track, at
   * `from` and at `to` alike (as the test helper `tangentAtStation` reads a drawn route). The
   * line's first piece leaves `from` along it, and its last piece, read from `to` back along the
   * line, lies along `to`'s. Null where any direction will do.
   */
  heading: [number, number] | null;
  /** Most the track may deviate from `heading` at the station, degrees. */
  toleranceDeg: number;
}

export interface AlignmentQuery {
  state: WorldState;
  /** 1 = cell may hold the line. */
  band: Uint8Array;
  from: AlignmentEnd;
  to: AlignmentEnd;
  lineClass: LineClass;
  /** Other track's rings, towns kept clear, own earlier legs. */
  cellAllowed: (cell: number) => boolean;
  /** Whether the piece between two mercator points crosses other track. */
  crossesTrack: (ax: number, ay: number, bx: number, by: number) => boolean;
  tunnel: { grade: number; capMetersAt: (cell: number) => number; costPerMeterAt: (cell: number) => number } | null;
}

export interface Alignment {
  /** Mercator, smoothed; the first and last are the station points. */
  points: Array<[number, number]>;
  /** Inclusive point-index ranges that run in a tunnel; the ends are the portals. */
  tunnelSpans: Array<[number, number]>;
  /** Cells the drawn line passes through, in order, each a neighbour of the one before. */
  cells: number[];
  /** In metres of level line, the units of stage 1. */
  costMeters: number;
}

export const ALIGNMENT_RULES: {
  latticeMeters: number;
  minRadiusMeters: Record<LineClass | 'mountain', number>;
  defaultRadiusMeters: number;
  curvatureCostPerDeg: number;
  maxTurnPerLatticeStepDeg: number;
} = {
  /**
   * A quarter of the median cell spacing: neighbouring cell centres on the owner's world (seed
   * 2026, 3,200 km, 32,000 cells) are a median 14,776 m apart, so 3,694 m, taken as 3,700 m
   * (spec: "a lattice of about a quarter of a cell, about 3–4 km").
   */
  latticeMeters: 3700,
  /** Spec, sourced: Gotthard and Arlberg 300 m; Semmering 190 m on mountain climbs; branches 110–125 m. */
  minRadiusMeters: { main: 300, mountain: 190, branch: 120 },
  /** Spec: the average curve was about 30° on a 500–800 m radius. */
  defaultRadiusMeters: 600,
  /**
   * Metres of level line one degree of turning costs. Curve resistance is compensated at 0.04% of
   * grade per degree of curvature (a degree turned every 100 ft, 30.48 m), so turning a degree
   * costs as much haulage as rising 0.0004 × 30.48 = 0.0122 m; at the climb charge of 75 m of
   * level line per metre that is 0.91 m. Charged on total turning, it steers a line to turn only
   * where turning saves more than it costs (the spec pins no figure).
   */
  curvatureCostPerDeg: 0.91,
  /**
   * One heading bucket: the lattice's 16 moves are 22.5° apart nominally and at most 26.6° (the
   * square lattice's 1:0 to 2:1). Four steps of the shortest move are 14.8 km, and four
   * neighbouring buckets add to 90°, so the net change of heading over about 15 km is at most
   * 90°, the spec's figure for hilly ground; the curvature cost keeps lowland lines well under it.
   */
  maxTurnPerLatticeStepDeg: 30,
};

const DEG = 180 / Math.PI;
const RAD = Math.PI / 180;
/** The 16 lattice moves, in steps of the lattice, anticlockwise from the lattice's first axis. */
const MOVES: ReadonlyArray<readonly [number, number]> = [
  [1, 0], [2, 1], [1, 1], [1, 2], [0, 1], [-1, 2], [-1, 1], [-2, 1],
  [-1, 0], [-2, -1], [-1, -1], [-1, -2], [0, -1], [1, -2], [1, -1], [2, -1],
];
const BUCKETS = MOVES.length;
/** Windows the ruling gradient is read over (the drawn-line standard: 2–30 km, with earthworks). */
const WINDOW_MIN_M = 2000;
const WINDOW_MAX_M = 30000;
/** The last piece into the far station is between these many lattice steps long. */
const GOAL_REACH_MIN = 0.5;
const GOAL_REACH_MAX = 2.5;
/** Fillet arcs are drawn with a point at least every this many degrees. */
const ARC_STEP_DEG = 5;

const angleBetweenDeg = (ax: number, ay: number, bx: number, by: number): number =>
  detAcos(Math.max(-1, Math.min(1, ax * bx + ay * by))) * DEG;

/** A straight piece of line between two local points, as measured on the ground. */
interface Piece {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  /** Unit direction, local frame. */
  dx: number;
  dy: number;
  lengthMeters: number;
  /** Ground at samples about every km from a to b, and the spacing between them. */
  h: Float64Array;
  spacing: number;
  sustainedGrade: number;
  tunnelled: boolean;
  /** Underground metres, and the shortest cap where the piece lies (tunnelled pieces only). */
  under: number;
  capMeters: number;
  /** Cost of the piece itself, metres of level line, before any turn at its ends. */
  cost: number;
}

/** Lay one line; null when no legal line exists inside the band. There is never a fallback to cell centres. */
export function layAlignment(q: AlignmentQuery): Alignment | null {
  const { state } = q;
  const { mesh } = state;
  const R = state.meta.planetRadiusMeters;
  const rules = ALIGNMENT_RULES;
  const ruling = RAILWAY_ENGINEERING_RULES.rulingGradient;
  const earthworks = GROUND_PROFILE_OPTS.earthworksMeters;
  const climbCost = RAILWAY_ENGINEERING_RULES.climbCostMetersPerMeter;
  const onset = RAILWAY_ENGINEERING_RULES.steepGradeOnset;
  const profileOpts = { earthworksMeters: earthworks, tunnelGrade: q.tunnel?.grade ?? GROUND_PROFILE_OPTS.tunnelGrade };
  const L = rules.latticeMeters;
  const maxTurn = rules.maxTurnPerLatticeStepDeg;

  // A local frame in metres: mercator is conformal, so near the leg it is mercator scaled evenly.
  const [fx, fy] = lonLatToMercatorNormalized(q.from.lon, q.from.lat);
  const [tx, ty] = lonLatToMercatorNormalized(q.to.lon, q.to.lat);
  const k = 2 * Math.PI * R * detCos(((q.from.lat + q.to.lat) / 2) * RAD);
  const toMerc = (x: number, y: number): [number, number] => [fx + x / k, fy + y / k];
  const toLonLat = (x: number, y: number): [number, number] => mercatorNormalizedToLonLat(fx + x / k, fy + y / k);
  const gx = (tx - fx) * k;
  const gy = (ty - fy) * k;
  if (Math.sqrt(gx * gx + gy * gy) < L * GOAL_REACH_MIN) return null;

  // Cells the line may use: in the band, dry land, and allowed by the caller.
  const cellOk = new Int8Array(mesh.cellCount);
  const allowed = (c: number): boolean => {
    if (cellOk[c] === 0) cellOk[c] = q.band[c] === 1 && isDryLandCell(state, c) && q.cellAllowed(c) ? 1 : -1;
    return cellOk[c] === 1;
  };

  // The lattice's first axis lies along the start heading (or towards the far station), so the
  // straight move out of the start station is exactly along the station's axis.
  const theta0 = q.from.heading ? detAtan2(q.from.heading[1], q.from.heading[0]) : detAtan2(gy, gx);
  const c0 = detCos(theta0);
  const s0 = detSin(theta0);
  const moveDir: Array<[number, number]> = MOVES.map(([i, j]) => {
    const wx = i * c0 - j * s0;
    const wy = i * s0 + j * c0;
    const len = Math.sqrt(wx * wx + wy * wy);
    return [wx / len, wy / len];
  });
  const turnDeg: number[][] = moveDir.map(([ax, ay]) => moveDir.map(([bx, by]) => angleBetweenDeg(ax, ay, bx, by)));

  // Lattice extent: the band's cells, one cell spacing beyond their centres.
  let imin = 0;
  let imax = 0;
  let jmin = 0;
  let jmax = 0;
  for (let c = 0; c < mesh.cellCount; c++) {
    if (q.band[c] !== 1) continue;
    const [cx, cy] = lonLatToMercatorNormalized(mesh.cellLon[c]!, mesh.cellLat[c]!);
    const x = (cx - fx) * k;
    const y = (cy - fy) * k;
    const i = (x * c0 + y * s0) / L;
    const j = (-x * s0 + y * c0) / L;
    if (i < imin) imin = i;
    if (i > imax) imax = i;
    if (j < jmin) jmin = j;
    if (j > jmax) jmax = j;
  }
  const margin = 4;
  imin = Math.floor(imin) - margin;
  jmin = Math.floor(jmin) - margin;
  imax = Math.ceil(imax) + margin;
  jmax = Math.ceil(jmax) + margin;
  const ni = imax - imin + 1;
  const nj = jmax - jmin + 1;
  const nodeCount = ni * nj;
  const nodeOf = (i: number, j: number): number => (i - imin) * nj + (j - jmin);
  const nodeI = (n: number): number => Math.floor(n / nj) + imin;
  const nodeJ = (n: number): number => (n % nj) + jmin;
  const nodeX = (n: number): number => L * (nodeI(n) * c0 - nodeJ(n) * s0);
  const nodeY = (n: number): number => L * (nodeI(n) * s0 + nodeJ(n) * c0);
  const nodeValid = new Int8Array(nodeCount);
  let hint = findNearestCell(mesh, q.from.lon, q.from.lat, 0);
  const validNode = (n: number): boolean => {
    if (nodeValid[n] === 0) {
      const [lon, lat] = toLonLat(nodeX(n), nodeY(n));
      hint = findNearestCell(mesh, lon, lat, hint);
      nodeValid[n] = allowed(hint) ? 1 : -1;
    }
    return nodeValid[n] === 1;
  };

  /** The piece between two local points, or null where it cannot be laid at all. */
  const pieceOf = (ax: number, ay: number, bx: number, by: number): Piece | null => {
    const [lon0, lat0] = toLonLat(ax, ay);
    const [lon1, lat1] = toLonLat(bx, by);
    const lengthMeters = haversineMeters(lon0, lat0, lon1, lat1, R);
    if (!(lengthMeters > 0)) return null;
    // The same samples groundProfileOfPiece reads, kept for the gradient windows across pieces.
    const n = Math.max(1, Math.ceil(lengthMeters / 1000));
    const cells: number[] = [];
    for (let s = 0; s <= n; s++) {
      hint = findNearestCell(mesh, lon0 + ((lon1 - lon0) * s) / n, lat0 + ((lat1 - lat0) * s) / n, hint);
      if (!allowed(hint)) return null;
      if (cells[cells.length - 1] !== hint) cells.push(hint);
    }
    const [mx0, my0] = toMerc(ax, ay);
    const [mx1, my1] = toMerc(bx, by);
    if (q.crossesTrack(mx0, my0, mx1, my1)) return null;
    // Only then the ground, which is what costs.
    const h = new Float64Array(n + 1);
    for (let s = 0; s <= n; s++) h[s] = Math.max(0, groundElevationAt(state, lon0 + ((lon1 - lon0) * s) / n, lat0 + ((lat1 - lat0) * s) / n));
    const p = groundProfileOfPiece(state, lon0, lat0, lon1, lat1, profileOpts);
    const dxl = bx - ax;
    const dyl = by - ay;
    const dl = Math.sqrt(dxl * dxl + dyl * dyl);
    const base = { ax, ay, bx, by, dx: dxl / dl, dy: dyl / dl, lengthMeters, h, spacing: lengthMeters / n, sustainedGrade: p.sustainedGrade };
    if (p.sustainedGrade <= ruling) {
      return {
        ...base,
        tunnelled: false,
        under: 0,
        capMeters: Infinity,
        cost: lengthMeters * stage1GradePenalty(p.sustainedGrade, onset) + climbCost * p.climbMeters,
      };
    }
    // Over the ruling gradient: only as a tunnel, as stage 1 prices one. The track holds the
    // tunnel grade and the tunnel takes the rest of the height.
    const tunnel = q.tunnel;
    if (!tunnel) return null;
    let capMeters = Infinity;
    let costPerMeter = 0;
    for (const c of cells) {
      capMeters = Math.min(capMeters, tunnel.capMetersAt(c));
      costPerMeter = Math.max(costPerMeter, tunnel.costPerMeterAt(c));
    }
    const under = p.tunnelMeters;
    if (under > capMeters) return null;
    return {
      ...base,
      tunnelled: true,
      under,
      capMeters,
      cost:
        (lengthMeters - under) * stage1GradePenalty(tunnel.grade, onset) +
        under * costPerMeter +
        climbCost * tunnel.grade * lengthMeters,
    };
  };

  const reversed = (p: Piece): Piece => ({ ...p, ax: p.bx, ay: p.by, bx: p.ax, by: p.ay, dx: -p.dx, dy: -p.dy, h: p.h.slice().reverse() });
  /** Smallest radius a curve between two pieces may take: a main line's climbs may go to the mountain minimum. */
  const minRadiusOf = (a: Piece, b: Piece): number =>
    q.lineClass === 'main' && Math.max(a.sustainedGrade, b.sustainedGrade) > onset ? rules.minRadiusMeters.mountain : rules.minRadiusMeters[q.lineClass];
  /** Room for a fillet on a piece: all of it at a station end, half of it between two turns. */
  const roomOn = (p: Piece, atStation: boolean): number => (atStation ? p.lengthMeters : p.lengthMeters / 2);
  /** Whether a turn of `deg` between two pieces can be drawn at the minimum radius in the room they leave. */
  const turnFits = (a: Piece, aAtStation: boolean, b: Piece, bAtStation: boolean, deg: number): boolean => {
    if (deg > maxTurn + 1e-9) return false;
    if (deg < 1e-9) return true;
    const t = Math.tan((deg * RAD) / 2);
    return minRadiusOf(a, b) * t <= Math.min(roomOn(a, aAtStation), roomOn(b, bAtStation));
  };
  const leavesOk = (p: Piece): boolean =>
    !q.from.heading || angleBetweenDeg(p.dx, p.dy, q.from.heading[0], q.from.heading[1]) <= q.from.toleranceDeg + 1e-9;
  const arrivesOk = (p: Piece): boolean =>
    !q.to.heading || angleBetweenDeg(-p.dx, -p.dy, q.to.heading[0], q.to.heading[1]) <= q.to.toleranceDeg + 1e-9;

  /**
   * Whether the ruling gradient holds over every 2–30 km window that ends on `next`, reading back
   * over `back`: ground samples behind next's start (distance back, height), nearest first, ending
   * at a tunnel portal or the start station. A tunnelled piece's own windows are not read.
   */
  const windowsHold = (backAt: readonly number[], backH: readonly number[], next: Piece): boolean => {
    if (next.tunnelled) return true;
    const h = next.h;
    for (let s = 1; s < h.length; s++) {
      const at = s * next.spacing;
      for (let m = s - 1; m >= 0; m--) {
        const run = at - m * next.spacing;
        if (run > WINDOW_MAX_M) break;
        if (run >= WINDOW_MIN_M && Math.max(0, Math.abs(h[s]! - h[m]!) - 2 * earthworks) / run > ruling) return false;
      }
      for (let b = 1; b < backAt.length; b++) {
        const run = at + backAt[b]!;
        if (run > WINDOW_MAX_M) break;
        if (run >= WINDOW_MIN_M && Math.max(0, Math.abs(h[s]! - backH[b]!) - 2 * earthworks) / run > ruling) return false;
      }
    }
    return true;
  };
  /** Ground samples back from the end of the last of `pieces` (see windowsHold). */
  const samplesBack = (pieces: readonly Piece[]): { at: number[]; h: number[] } => {
    const at: number[] = [];
    const h: number[] = [];
    let walked = 0;
    for (let p = pieces.length - 1; p >= 0 && walked <= WINDOW_MAX_M; p--) {
      const piece = pieces[p]!;
      if (piece.tunnelled) break;
      const n = piece.h.length - 1;
      for (let s = at.length === 0 ? n : n - 1; s >= 0; s--) {
        at.push(walked + (n - s) * piece.spacing);
        h.push(piece.h[s]!);
      }
      walked += piece.lengthMeters;
    }
    if (at.length === 0) {
      // Right after a tunnel: the portal itself.
      const last = pieces[pieces.length - 1];
      if (last) (at.push(0), h.push(last.h[last.h.length - 1]!));
    }
    return { at, h };
  };
  /** Whether the tunnel `next` drives on from the tunnelled pieces before it stays within the cap. */
  const tunnelFits = (pieces: readonly Piece[], next: Piece): boolean => {
    if (!next.tunnelled) return true;
    let meters = next.under;
    let cap = next.capMeters;
    for (let p = pieces.length - 1; p >= 0 && pieces[p]!.tunnelled; p--) {
      meters += pieces[p]!.under;
      cap = Math.min(cap, pieces[p]!.capMeters);
    }
    return meters <= cap;
  };

  // ---- The search: A* over (lattice node, heading bucket). ----
  const startNode = nodeOf(0, 0);
  if (!validNode(startNode)) return null;
  const total = nodeCount * BUCKETS;
  const START = total;
  const GOAL = total + 1;
  const g = new Float64Array(total + 2).fill(Infinity);
  const parent = new Int32Array(total + 2).fill(-1);
  const closed = new Uint8Array(total + 2);
  const pieceInto = new Map<number, Piece>();
  const edgeCache = new Map<number, Piece | null>();
  const goalCache = new Map<number, Piece | null>();
  const heap = new MinHeap();
  const heuristic = (x: number, y: number): number => Math.sqrt((gx - x) * (gx - x) + (gy - y) * (gy - y)) * 0.99;
  const chainOf = (id: number): Piece[] => {
    const out: Piece[] = [];
    for (let s = id; s !== START && s >= 0; s = parent[s]!) out.push(pieceInto.get(s)!);
    return out.reverse();
  };
  const relax = (id: number, cost: number, from: number, piece: Piece, key: number): void => {
    if (cost >= g[id]!) return;
    g[id] = cost;
    parent[id] = from;
    pieceInto.set(id, piece);
    heap.push(id, key);
  };

  g[START] = 0;
  heap.push(START, heuristic(0, 0));
  let found = false;
  while (heap.size > 0) {
    const { id } = heap.pop()!;
    if (closed[id] === 1) continue;
    closed[id] = 1;
    if (id === GOAL) {
      found = true;
      break;
    }
    const atStart = id === START;
    const node = atStart ? startNode : Math.floor(id / BUCKETS);
    const bucket = atStart ? -1 : id % BUCKETS;
    const px = nodeX(node);
    const py = nodeY(node);
    const chain = chainOf(id);
    const inPiece = chain[chain.length - 1];
    const back = samplesBack(chain);
    if (back.at.length === 0) (back.at.push(0), back.h.push(Math.max(0, groundElevationAt(state, q.from.lon, q.from.lat))));
    const i0 = nodeI(node);
    const j0 = nodeJ(node);

    for (let b = 0; b < BUCKETS; b++) {
      const turn = atStart ? 0 : turnDeg[bucket]![b]!;
      if (turn > maxTurn + 1e-9) continue;
      const i = i0 + MOVES[b]![0];
      const j = j0 + MOVES[b]![1];
      if (i < imin || i > imax || j < jmin || j > jmax) continue;
      const to = nodeOf(i, j);
      if (!validNode(to)) continue;
      const key = node * BUCKETS + b;
      let piece = edgeCache.get(key);
      if (piece === undefined) {
        // The same ground the other way, when the search has already measured it.
        const twin = edgeCache.get(to * BUCKETS + ((b + BUCKETS / 2) % BUCKETS));
        piece = twin === undefined ? pieceOf(px, py, nodeX(to), nodeY(to)) : twin && reversed(twin);
        edgeCache.set(key, piece);
      }
      if (!piece) continue;
      if (atStart ? !leavesOk(piece) : !turnFits(inPiece!, chain.length === 1, piece, false, turn)) continue;
      if (!tunnelFits(chain, piece) || !windowsHold(back.at, back.h, piece)) continue;
      const cost = g[id]! + piece.cost + rules.curvatureCostPerDeg * turn;
      relax(to * BUCKETS + b, cost, id, piece, cost + heuristic(nodeX(to), nodeY(to)));
    }

    // The last piece, straight into the far station.
    const dGoal = Math.sqrt((gx - px) * (gx - px) + (gy - py) * (gy - py));
    if (dGoal >= L * GOAL_REACH_MIN && dGoal <= L * GOAL_REACH_MAX) {
      let last = goalCache.get(node);
      if (last === undefined) goalCache.set(node, (last = pieceOf(px, py, gx, gy)));
      if (!last || !arrivesOk(last)) continue;
      let turn = 0;
      if (atStart) {
        if (!leavesOk(last)) continue;
      } else {
        turn = angleBetweenDeg(inPiece!.dx, inPiece!.dy, last.dx, last.dy);
        if (!turnFits(inPiece!, chain.length === 1, last, true, turn)) continue;
      }
      if (!tunnelFits(chain, last) || !windowsHold(back.at, back.h, last)) continue;
      const cost = g[id]! + last.cost + rules.curvatureCostPerDeg * turn;
      relax(GOAL, cost, id, last, cost);
    }
  }
  if (!found) return null;

  // ---- Straightening: a straight piece replaces a run of the path only where it is no dearer. ----
  const pieces = chainOf(GOAL);
  const turnAt = (a: Piece, b: Piece): number => angleBetweenDeg(a.dx, a.dy, b.dx, b.dy);
  const gradeHoldsAround = (list: readonly Piece[], at: number): boolean => {
    // Windows ending on each piece from `at` to 30 km on, read back from it.
    let walked = 0;
    for (let p = at; p < list.length && walked <= WINDOW_MAX_M; p++) {
      const back = samplesBack(list.slice(Math.max(0, p - 40), p));
      if (back.at.length === 0) (back.at.push(0), back.h.push(list[p]!.h[0]!));
      if (!windowsHold(back.at, back.h, list[p]!)) return false;
      if (p > at) walked += list[p]!.lengthMeters;
    }
    return true;
  };
  for (let i = 0; i + 1 < pieces.length; i++) {
    if (pieces[i]!.tunnelled) continue;
    let best = -1;
    let bestPiece: Piece | null = null;
    let misses = 0;
    for (let j = i + 2; j <= pieces.length && misses < 2; j++) {
      // Replace pieces i..j-1 (from the start of piece i to the end of piece j-1).
      if (pieces[j - 1]!.tunnelled) break;
      const a = pieces[i]!;
      const z = pieces[j - 1]!;
      const cand = pieceOf(a.ax, a.ay, z.bx, z.by);
      let ok = cand !== null && !cand.tunnelled;
      if (ok) {
        const prev = i > 0 ? pieces[i - 1]! : null;
        const next = j < pieces.length ? pieces[j]! : null;
        const newTurns = (prev ? turnAt(prev, cand!) : 0) + (next ? turnAt(cand!, next) : 0);
        ok =
          (prev ? turnFits(prev, i - 1 === 0, cand!, next === null, turnAt(prev, cand!)) : leavesOk(cand!)) &&
          (next ? turnFits(cand!, prev === null, next, j + 1 === pieces.length, turnAt(cand!, next)) : arrivesOk(cand!));
        if (ok) {
          let oldCost = 0;
          for (let p = i; p < j; p++) oldCost += pieces[p]!.cost;
          let oldTurns = 0;
          for (let p = Math.max(1, i); p <= Math.min(j, pieces.length - 1); p++) oldTurns += turnAt(pieces[p - 1]!, pieces[p]!);
          ok = cand!.cost + rules.curvatureCostPerDeg * newTurns <= oldCost + rules.curvatureCostPerDeg * oldTurns;
        }
        if (ok) {
          const trial = [...pieces.slice(0, i), cand!, ...pieces.slice(j)];
          ok = gradeHoldsAround(trial, i);
        }
      }
      if (ok) {
        best = j;
        bestPiece = cand;
        misses = 0;
      } else {
        misses++;
      }
    }
    if (best > 0) pieces.splice(i, best - i, bestPiece!);
  }

  let costMeters = 0;
  for (let p = 0; p < pieces.length; p++) {
    costMeters += pieces[p]!.cost;
    if (p > 0) costMeters += rules.curvatureCostPerDeg * turnAt(pieces[p - 1]!, pieces[p]!);
  }

  // ---- Drawing: each corner filleted at the default radius, less where the straights are short. ----
  const local: Array<[number, number]> = [[pieces[0]!.ax, pieces[0]!.ay]];
  const cornerRange: Array<[number, number]> = [[0, 0]];
  for (let v = 1; v < pieces.length; v++) {
    const a = pieces[v - 1]!;
    const b = pieces[v]!;
    const deg = turnAt(a, b);
    const vx = a.bx;
    const vy = a.by;
    const first = local.length;
    if (deg < 1e-9) {
      local.push([vx, vy]);
    } else {
      const half = (deg * RAD) / 2;
      const t = Math.tan(half);
      const room = Math.min(roomOn(a, v - 1 === 0), roomOn(b, v + 1 === pieces.length));
      const radius = Math.min(rules.defaultRadiusMeters, room / t);
      if (radius < minRadiusOf(a, b) - 1e-6) return null;
      const tangent = radius * t;
      const sx = vx - a.dx * tangent;
      const sy = vy - a.dy * tangent;
      // Left turn (anticlockwise) when the cross product is positive; the centre lies on that side.
      const side = a.dx * b.dy - a.dy * b.dx > 0 ? 1 : -1;
      const cx = sx - side * a.dy * radius;
      const cy = sy + side * a.dx * radius;
      const steps = Math.max(2, Math.ceil(deg / ARC_STEP_DEG));
      for (let s = 0; s <= steps; s++) {
        const phi = (side * deg * RAD * s) / steps;
        const cp = detCos(phi);
        const sp = detSin(phi);
        const rx = sx - cx;
        const ry = sy - cy;
        local.push([cx + rx * cp - ry * sp, cy + rx * sp + ry * cp]);
      }
    }
    cornerRange.push([first, local.length - 1]);
  }
  local.push([gx, gy]);
  cornerRange.push([local.length - 1, local.length - 1]);

  const tunnelSpans: Array<[number, number]> = [];
  for (let p = 0; p < pieces.length; p++) {
    if (!pieces[p]!.tunnelled) continue;
    const a = cornerRange[p]![1];
    const b = cornerRange[p + 1]![0];
    const lastSpan = tunnelSpans[tunnelSpans.length - 1];
    if (lastSpan && p > 0 && pieces[p - 1]!.tunnelled) lastSpan[1] = b;
    else tunnelSpans.push([a, b]);
  }

  const points = local.map(([x, y]) => toMerc(x, y));
  points[0] = [fx, fy];
  points[points.length - 1] = [tx, ty];
  const drawn = drawnHolds(points, tunnelSpans);
  if (!drawn) return null;
  return { points, tunnelSpans, cells: drawn, costMeters };

  /**
   * The drawn line checked as the map shows it: no piece crosses track, every cell it passes may
   * hold it, and the ruling gradient holds over every 2–30 km window outside its tunnels. Returns
   * the cells it passes, in order, or null.
   */
  function drawnHolds(pts: ReadonlyArray<[number, number]>, spans: ReadonlyArray<[number, number]>): number[] | null {
    const inTunnel = (seg: number): boolean => spans.some(([s, e]) => seg >= s && seg < e);
    const at: number[] = [];
    const h: number[] = [];
    const open: boolean[] = [];
    const cells: number[] = [];
    let walked = 0;
    let cellHint = findNearestCell(mesh, q.from.lon, q.from.lat, 0);
    const neighbours = (a: number, b: number): boolean => {
      for (let e = mesh.cellNeighborOffsets[a]!; e < mesh.cellNeighborOffsets[a + 1]!; e++) if (mesh.cellNeighborIds[e] === b) return true;
      return false;
    };
    /** Append the cells between the last recorded one and `c` (found at lon/lat), bisecting back to `prev`. */
    const enter = (c: number, prevLon: number, prevLat: number, lon: number, lat: number, depth: number): boolean => {
      const last = cells[cells.length - 1];
      if (last === undefined || last === c) {
        if (last === undefined) cells.push(c);
        return true;
      }
      if (!neighbours(last, c) && depth < 24) {
        const mLon = (prevLon + lon) / 2;
        const mLat = (prevLat + lat) / 2;
        const m = findNearestCell(mesh, mLon, mLat, last);
        if (!enter(m, prevLon, prevLat, mLon, mLat, depth + 1)) return false;
        return enter(c, mLon, mLat, lon, lat, depth + 1);
      }
      if (!allowed(c)) return false;
      cells.push(c);
      return true;
    };
    for (let s = 0; s + 1 < pts.length; s++) {
      const [lon0, lat0] = mercatorNormalizedToLonLat(pts[s]![0], pts[s]![1]);
      const [lon1, lat1] = mercatorNormalizedToLonLat(pts[s + 1]![0], pts[s + 1]![1]);
      const len = haversineMeters(lon0, lat0, lon1, lat1, R);
      if (q.crossesTrack(pts[s]![0], pts[s]![1], pts[s + 1]![0], pts[s + 1]![1])) return null;
      const tunnelled = inTunnel(s);
      const n = Math.max(1, Math.ceil(len / 250));
      let pLon = lon0;
      let pLat = lat0;
      for (let i = s === 0 ? 0 : 1; i <= n; i++) {
        const lon = lon0 + ((lon1 - lon0) * i) / n;
        const lat = lat0 + ((lat1 - lat0) * i) / n;
        cellHint = findNearestCell(mesh, lon, lat, cellHint);
        if (!enter(cellHint, pLon, pLat, lon, lat, 0)) return null;
        pLon = lon;
        pLat = lat;
        if (i % 4 === 0 || i === n) {
          at.push(walked + (len * i) / n);
          h.push(Math.max(0, groundElevationAt(state, lon, lat)));
          open.push(!tunnelled);
        }
      }
      walked += len;
    }
    for (let i = 0; i < h.length; i++) {
      if (!open[i]) continue;
      for (let j = i + 1; j < h.length && open[j]; j++) {
        const run = at[j]! - at[i]!;
        if (run > WINDOW_MAX_M) break;
        if (run >= WINDOW_MIN_M && Math.max(0, Math.abs(h[j]! - h[i]!) - 2 * earthworks) / run > ruling) return null;
      }
    }
    return cells;
  }
}
