import type { WorldState } from '@fantasy-maps/core';
import { haversineMeters, lonLatToMercatorNormalized, mercatorNormalizedToLonLat } from './det-geo.js';
import { detAcos, detAtan2, detCos, detSin } from './det-math.js';
import { MinHeap } from './min-heap.js';
// rail.ts will import this module too. Nothing of rail.ts is read while this module loads, only
// when a line is laid, so the two may load in either order.
import {
  elevationPenaltyOf,
  GROUND_PROFILE_OPTS,
  RAIL_HEIGHT_CUTOFF_METERS,
  RAILWAY_ENGINEERING_RULES,
  stepStaticMultiplier,
} from './rail.js';
import { RAIL_ECONOMICS, stage1GradePenalty } from './rail-economics.js';
import { groundProfileOfPiece, type GroundProfile } from './rail-ground.js';
import { isDryLandCell, riverThresholdFor } from './road-graph.js';
import { groundElevationAt } from './terrain-ground.js';
import { findNearestCell } from './voronoi-geom.js';

/**
 * Stage 2 of the rail planner (spec docs/superpowers/specs/2026-11-20-rail-free-alignment-design.md):
 * the line itself, laid by a fine search over the ground inside a band of cells around the rough
 * route, under stage 1's rules. The line never has to pass a cell centre; it holds real curve
 * radii, the ruling gradient on the ground (outside tunnels within their cap), its stations'
 * heading tolerances, the bridge limit, and it crosses no other track.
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
  /** 1 = cell may hold the line. Water a bridge crosses need not be in it. */
  band: Uint8Array;
  from: AlignmentEnd;
  to: AlignmentEnd;
  lineClass: LineClass;
  /** Other track's rings, towns kept clear, own earlier legs. */
  cellAllowed: (cell: number) => boolean;
  /** Whether the piece between two mercator points crosses other track. */
  crossesTrack: (ax: number, ay: number, bx: number, by: number) => boolean;
  tunnel: { grade: number; capMetersAt: (cell: number) => number; costPerMeterAt: (cell: number) => number } | null;
  /**
   * Degrees the lattice is turned from its usual axis (the start heading, or the bearing to the far
   * station). The lattice is a discretisation: a narrow way one orientation cannot thread, another
   * may, so a caller whose line was not found tries another. Keep it within the start heading's
   * tolerance so the straight move out of the station still keeps it. Default 0.
   */
  latticeTurnDeg?: number;
}

export interface Alignment {
  /** Mercator, smoothed; the first and last are the station points. */
  points: Array<[number, number]>;
  /**
   * Inclusive point-index ranges that run in a tunnel; the ends are the portals, where the ground
   * meets the track. Inside, the ground stands above the track, which holds the tunnel grade from
   * each portal (as high as the lower of the two reaches: `groundProfileOfPiece`'s tunnel).
   */
  tunnelSpans: Array<[number, number]>;
  /** Cells the drawn line passes through (water under a bridge included), in order, each a neighbour of the one before. */
  cells: number[];
  /** In metres of level line, the units of stage 1. */
  costMeters: number;
}

export const ALIGNMENT_RULES: {
  latticeMeters: number;
  minRadiusMeters: Record<LineClass | 'mountain', number>;
  defaultRadiusMeters: number;
  curvatureCostPerDeg: number;
  /** Total turning real lines had per km, by the ground's terrain class (`RAIL_ECONOMICS` foothill and mountain grades). */
  curvatureBudgetDegPerKm: { level: number; foothill: number; mountain: number };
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
   * Metres of level line a degree of turning costs on level ground. A line that turned at the rate
   * real lines turned on level ground (`curvatureBudgetDegPerKm.level`, 13°/km) spends as much
   * on turning as on its length: 1,000 m / 13° = 77 m per degree. On rougher ground the same
   * spend buys the larger budget (see `turnCostPerDeg`), so a line turns where the ground gives it
   * reason to, as real lines did ("rougher country had more bends"). The haulage of a curve alone
   * (0.04% of grade per degree of curve, 0.9 m per degree at the climb charge) is far less; the
   * rest is the surveyor's reluctance to turn without cause, which the spec's figures measure.
   */
  curvatureCostPerDeg: 1000 / 13,
  /**
   * Spec, sourced (Wellington, 1880 US census): about 13°/km on plains, 20–35°/km on rolling
   * ground (27.5, the middle), about 50°/km in hills. Level, foothill and mountain ground are the
   * railway's own terrain classes (`RAIL_ECONOMICS.foothillGrade`, `mountainGrade`).
   */
  curvatureBudgetDegPerKm: { level: 13, foothill: 27.5, mountain: 50 },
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
/** Cells (and water under a bridge) are read along a piece this often, m, as stage 1 reads a bridge's span. */
const CELL_STEP_M = 250;

/** The cells and ground along a straight piece, which depend only on where it lies. */
interface PieceGround {
  /** Samples every CELL_STEP_M or less: m + 1 of them. */
  m: number;
  /** Dry cells passed, in order (each once in a row). */
  cells: number[];
  /** Land stretches as sample ranges [first, last]; the water between two is a bridge. */
  land: Array<[number, number]>;
  /** Starts or ends in water, or bridges more water than the limit. */
  unbuildable: boolean;
  /** Each land stretch's ground profile, once read. */
  profiles: GroundProfile[] | null;
}
/** Pieces measured, per world and profile settings, by their exact ends; cleared when full (re-measuring gives the same). */
const pieceGroundCaches = new WeakMap<WorldState, Map<string, Map<string, PieceGround>>>();
const PIECE_GROUND_CACHE_MAX = 400_000;
function pieceGroundOf(state: WorldState, settings: string): Map<string, PieceGround> {
  let bySettings = pieceGroundCaches.get(state);
  if (!bySettings) pieceGroundCaches.set(state, (bySettings = new Map()));
  let out = bySettings.get(settings);
  if (!out) bySettings.set(settings, (out = new Map()));
  return out;
}

/**
 * The cells the straight segment from (plon, plat) in cell `cp` to (qlon, qlat) in cell `cq` passes
 * after `cp`, in order, ending with `cq`, appended to `out`. Exact: cells are the nearest sites in
 * lon/lat, so each is convex, and the segment leaves `cp` for `cq` directly unless some third site
 * is nearer where it crosses their bisector; then it passes that one between. (A walk of samples
 * misses a cell the line clips between two of them.)
 */
function cellsBetween(
  mesh: WorldState['mesh'],
  plon: number,
  plat: number,
  cp: number,
  qlon: number,
  qlat: number,
  cq: number,
  out: number[],
  depth = 0,
): void {
  if (cp === cq) return;
  const ax = mesh.cellLon[cp]!;
  const ay = mesh.cellLat[cp]!;
  const cx = mesh.cellLon[cq]!;
  const cy = mesh.cellLat[cq]!;
  const dx = qlon - plon;
  const dy = qlat - plat;
  const ex = cx - ax;
  const ey = cy - ay;
  const den = 2 * (dx * ex + dy * ey);
  if (depth > 40 || !(Math.abs(den) > 1e-24)) {
    out.push(cq);
    return;
  }
  const t = Math.max(0, Math.min(1, (cx * cx + cy * cy - ax * ax - ay * ay - 2 * (plon * ex + plat * ey)) / den));
  const xLon = plon + t * dx;
  const xLat = plat + t * dy;
  const m = findNearestCell(mesh, xLon, xLat, cp);
  if (m === cp || m === cq) {
    out.push(cq);
    return;
  }
  cellsBetween(mesh, plon, plat, cp, xLon, xLat, m, out, depth + 1);
  cellsBetween(mesh, xLon, xLat, m, qlon, qlat, cq, out, depth + 1);
}

const angleBetweenDeg = (ax: number, ay: number, bx: number, by: number): number =>
  detAcos(Math.max(-1, Math.min(1, ax * bx + ay * by))) * DEG;
/** tan(θ/2) by the half-angle identity, with the engine-independent sine and cosine. */
const tanHalf = (deg: number): number => detSin(deg * RAD) / (1 + detCos(deg * RAD));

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
  /** Track heights (the ground, and a bridge's deck straight between its banks) and their distances from a. */
  at: Float64Array;
  h: Float64Array;
  /** Steepest grade along it: the ground's sustained grade, or a bridge deck's. */
  sustainedGrade: number;
  tunnelled: boolean;
  /** Underground metres, and the shortest cap where the piece lies (tunnelled pieces only). */
  under: number;
  capMeters: number;
  /** Cost of the piece itself, metres of level line, before any turn at its ends. */
  cost: number;
}

/** Where a failed search got stuck, for the caller to bar the rough route's step there. */
export interface AlignmentFailure {
  /** Mercator: the point nearest the far station the search reached, or where the drawn line failed its check. */
  stuck?: [number, number];
}

/**
 * Lay one line; null when the search finds no legal line inside the band. There is never a
 * fallback to cell centres. Some limits read the line behind a state (the gradient windows and a
 * tunnel's length run back along it), so a state is settled by its cheapest way in only: the
 * search can miss a legal line that a dearer way into some state would have allowed, and return
 * null. The caller treats null as a failed leg and widens the band, as for a band with no line.
 * On null, `failure.stuck` (when given) is where the search got stuck.
 */
export function layAlignment(q: AlignmentQuery, failure?: AlignmentFailure): Alignment | null {
  const { state } = q;
  const { mesh } = state;
  const R = state.meta.planetRadiusMeters;
  const rules = ALIGNMENT_RULES;
  const ruling = RAILWAY_ENGINEERING_RULES.rulingGradient;
  const earthworks = GROUND_PROFILE_OPTS.earthworksMeters;
  const climbCost = RAILWAY_ENGINEERING_RULES.climbCostMetersPerMeter;
  const onset = RAILWAY_ENGINEERING_RULES.steepGradeOnset;
  const bridgeMaxMeters = RAILWAY_ENGINEERING_RULES.bridgeMaxWaterKm * 1000;
  const profileOpts = { earthworksMeters: earthworks, tunnelGrade: q.tunnel?.grade ?? GROUND_PROFILE_OPTS.tunnelGrade, samples: true };
  const pieceGroundCache = pieceGroundOf(state, `${earthworks}/${profileOpts.tunnelGrade}`);
  const riverThreshold = riverThresholdFor(state);
  const L = rules.latticeMeters;
  /** Lattice steps one move may span where the nodes between are in water: the bridge limit over the lattice, and one more. */
  const MAX_SPAN = 1 + Math.ceil(bridgeMaxMeters / L);
  const maxTurn = rules.maxTurnPerLatticeStepDeg;

  // A local frame in metres: mercator is conformal, so near the leg it is mercator scaled evenly.
  const [fx, fy] = lonLatToMercatorNormalized(q.from.lon, q.from.lat);
  const [tx, ty] = lonLatToMercatorNormalized(q.to.lon, q.to.lat);
  const k = 2 * Math.PI * R * detCos(((q.from.lat + q.to.lat) / 2) * RAD);
  const toMerc = (x: number, y: number): [number, number] => [fx + x / k, fy + y / k];
  const toLonLat = (x: number, y: number): [number, number] => mercatorNormalizedToLonLat(fx + x / k, fy + y / k);
  const gx = (tx - fx) * k;
  const gy = (ty - fy) * k;
  if (failure) failure.stuck = [fx, fy];
  if (Math.sqrt(gx * gx + gy * gy) < L * GOAL_REACH_MIN) return null;

  // Cells the line may use: in the band, dry land, and allowed by the caller.
  const cellOk = new Int8Array(mesh.cellCount);
  const allowed = (c: number): boolean => {
    if (cellOk[c] === 0) cellOk[c] = q.band[c] === 1 && isDryLandCell(state, c) && q.cellAllowed(c) ? 1 : -1;
    return cellOk[c] === 1;
  };
  /** Stage 1's fixed multiplier of the ground in a cell (alpine, valley, river crossing, border), before the elevation tier. */
  const staticOf = new Float64Array(mesh.cellCount);
  const cellStatic = (c: number): number => {
    if (staticOf[c] === 0) staticOf[c] = stepStaticMultiplier(state, c, c, riverThreshold, 1);
    return staticOf[c]!;
  };

  // The lattice's first axis lies along the start heading (or towards the far station), so the
  // straight move out of the start station is exactly along the station's axis.
  const theta0 = (q.from.heading ? detAtan2(q.from.heading[1], q.from.heading[0]) : detAtan2(gy, gx)) + (q.latticeTurnDeg ?? 0) * RAD;
  const c0 = detCos(theta0);
  const s0 = detSin(theta0);
  const moveDir: Array<[number, number]> = MOVES.map(([i, j]) => {
    const wx = i * c0 - j * s0;
    const wy = i * s0 + j * c0;
    const len = Math.sqrt(wx * wx + wy * wy);
    return [wx / len, wy / len];
  });
  const turnDeg: number[][] = moveDir.map(([ax, ay]) => moveDir.map(([bx, by]) => angleBetweenDeg(ax, ay, bx, by)));

  // Lattice extent: the band's cells, one cell spacing beyond their centres. The cheapest a metre
  // of line can cost anywhere in the band bounds the search's estimate of what is left.
  let imin = 0;
  let imax = 0;
  let jmin = 0;
  let jmax = 0;
  let cheapestMetre = 1;
  for (let c = 0; c < mesh.cellCount; c++) {
    if (q.band[c] !== 1) continue;
    if (isDryLandCell(state, c)) cheapestMetre = Math.min(cheapestMetre, cellStatic(c));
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
  /** Per node: 1 the line may stop there, -1 it may not, -2 it is on water (a bridge may span it). */
  const nodeValid = new Int8Array(nodeCount);
  let hint = findNearestCell(mesh, q.from.lon, q.from.lat, 0);
  const validNode = (n: number): boolean => {
    if (nodeValid[n] === 0) {
      const [lon, lat] = toLonLat(nodeX(n), nodeY(n));
      hint = findNearestCell(mesh, lon, lat, hint);
      nodeValid[n] = allowed(hint) ? 1 : isDryLandCell(state, hint) ? -1 : -2;
    }
    return nodeValid[n] === 1;
  };
  const nodeOnWater = (n: number): boolean => !validNode(n) && nodeValid[n] === -2;

  /** The piece between two local points, or null where it cannot be laid at all. */
  const pieceOf = (ax: number, ay: number, bx: number, by: number): Piece | null => {
    const [lon0, lat0] = toLonLat(ax, ay);
    const [lon1, lat1] = toLonLat(bx, by);
    const lengthMeters = haversineMeters(lon0, lat0, lon1, lat1, R);
    if (!(lengthMeters > 0)) return null;
    const lonAt = (t: number): number => lon0 + (lon1 - lon0) * t;
    const latAt = (t: number): number => lat0 + (lat1 - lat0) * t;

    // What the ground and the cells are along it depends on where it lies alone: measured once per
    // world for these exact ends (and so the same, bit for bit, whichever line asks).
    const geoKey = `${lon0},${lat0},${lon1},${lat1}`;
    let geo = pieceGroundCache.get(geoKey);
    if (!geo) {
      // The cells it passes; water only under a bridge no longer than stage 1's limit.
      const m = Math.max(1, Math.ceil(lengthMeters / CELL_STEP_M));
      const wet = new Uint8Array(m + 1);
      const cellsAlong: number[] = [];
      const passed: number[] = [];
      let prevCell = -1;
      for (let s = 0; s <= m; s++) {
        const cell = findNearestCell(mesh, lonAt(s / m), latAt(s / m), hint);
        hint = cell;
        if (!isDryLandCell(state, cell)) wet[s] = 1;
        // Every cell passed, also one clipped between two samples (only dry cells must allow the line).
        passed.length = 0;
        if (prevCell < 0) passed.push(cell);
        else cellsBetween(mesh, lonAt((s - 1) / m), latAt((s - 1) / m), prevCell, lonAt(s / m), latAt(s / m), cell, passed);
        for (const c of passed) if (isDryLandCell(state, c) && cellsAlong[cellsAlong.length - 1] !== c) cellsAlong.push(c);
        prevCell = cell;
      }
      /** Land stretches, as sample ranges [first, last]; the water between two is a bridge. */
      const landRuns: Array<[number, number]> = [];
      for (let s = 0; s <= m; s++) {
        if (wet[s] === 1) continue;
        const lastLand = landRuns[landRuns.length - 1];
        if (lastLand && lastLand[1] === s - 1) lastLand[1] = s;
        else landRuns.push([s, s]);
      }
      let bridgeTooLong = false;
      for (let r = 1; r < landRuns.length; r++) {
        if (((landRuns[r]![0] - landRuns[r - 1]![1] - 1) * lengthMeters) / m > bridgeMaxMeters) bridgeTooLong = true;
      }
      geo = { m, cells: cellsAlong, land: landRuns, unbuildable: wet[0] === 1 || wet[m] === 1 || bridgeTooLong, profiles: null };
      if (pieceGroundCache.size >= PIECE_GROUND_CACHE_MAX) pieceGroundCache.clear();
      pieceGroundCache.set(geoKey, geo);
    }
    const { m, cells, land } = geo;
    for (const c of cells) if (!allowed(c)) return null;
    if (geo.unbuildable) return null;
    const [mx0, my0] = toMerc(ax, ay);
    const [mx1, my1] = toMerc(bx, by);
    if (q.crossesTrack(mx0, my0, mx1, my1)) return null;

    // Only then the ground, which is what costs: each land stretch profiled as stage 1 profiles a step.
    const at: number[] = [];
    const h: number[] = [];
    let highest = 0;
    let sustained = 0;
    let openMetres = 0;
    let climbCharge = 0;
    let deckCost = 0;
    const dxl = bx - ax;
    const dyl = by - ay;
    const dl = Math.sqrt(dxl * dxl + dyl * dyl);
    const penaltyCells = (): number => {
      let s = 0;
      for (const c of cells) s = Math.max(s, cellStatic(c));
      return s;
    };
    let wholeProfile: ReturnType<typeof groundProfileOfPiece> | null = null;
    geo.profiles ??= land.map(([s0, s1]) => {
      const t0 = s0 / m;
      const t1 = s1 / m;
      return t1 > t0
        ? groundProfileOfPiece(state, lonAt(t0), latAt(t0), lonAt(t1), latAt(t1), profileOpts)
        : { lengthMeters: 0, climbMeters: 0, sustainedGrade: 0, highestMeters: 0, tunnelMeters: 0, samples: [Math.max(0, groundElevationAt(state, lonAt(t0), latAt(t0)))] };
    });
    for (let r = 0; r < land.length; r++) {
      const t0 = land[r]![0] / m;
      const startAt = t0 * lengthMeters;
      const p = geo.profiles[r]!;
      if (land.length === 1) wholeProfile = p;
      const samples = p.samples!;
      if (r > 0) {
        // The bridge to here: its deck runs straight between the banks, as stage 1 lays a span.
        const deck = startAt - at[at.length - 1]!;
        const rise = Math.abs(samples[0]! - h[h.length - 1]!);
        if (rise / deck > ruling) return null;
        sustained = Math.max(sustained, rise / deck);
        deckCost += deck * RAILWAY_ENGINEERING_RULES.bridgeCostFactor + climbCost * rise;
      }
      const n = samples.length - 1;
      for (let s = 0; s <= n; s++) {
        at.push(startAt + (n > 0 ? (p.lengthMeters * s) / n : 0));
        h.push(samples[s]!);
        highest = Math.max(highest, samples[s]!);
      }
      sustained = Math.max(sustained, p.sustainedGrade);
      openMetres += p.lengthMeters * stage1GradePenalty(p.sustainedGrade, onset);
      climbCharge += climbCost * p.climbMeters;
    }
    if (highest > RAIL_HEIGHT_CUTOFF_METERS) return null;
    const multiplier = penaltyCells() * elevationPenaltyOf(highest);
    const total = at[at.length - 1]!;
    const base = {
      ax, ay, bx, by,
      dx: dxl / dl,
      dy: dyl / dl,
      lengthMeters: total,
      at: Float64Array.from(at),
      h: Float64Array.from(h),
      sustainedGrade: sustained,
    };
    if (sustained <= ruling) {
      // Stage 1's open step: metres × fixed multiplier × grade penalty, plus the climb charge; and its bridges.
      return { ...base, tunnelled: false, under: 0, capMeters: Infinity, cost: openMetres * multiplier + climbCharge + deckCost };
    }
    // Over the ruling gradient: only as a tunnel (never at a bridge), as stage 1 prices one. The
    // track holds the tunnel grade and the tunnel takes the rest of the height.
    const tunnel = q.tunnel;
    if (!tunnel || !wholeProfile) return null;
    let capMeters = Infinity;
    let costPerMeter = 0;
    for (const c of cells) {
      capMeters = Math.min(capMeters, tunnel.capMetersAt(c));
      costPerMeter = Math.max(costPerMeter, tunnel.costPerMeterAt(c));
    }
    const under = wholeProfile.tunnelMeters;
    if (under > capMeters) return null;
    return {
      ...base,
      tunnelled: true,
      under,
      capMeters,
      cost:
        (total - under) * multiplier * stage1GradePenalty(tunnel.grade, onset) +
        under * costPerMeter +
        climbCost * tunnel.grade * total,
    };
  };
  const reversed = (p: Piece): Piece => {
    const n = p.at.length;
    const at = new Float64Array(n);
    const h = new Float64Array(n);
    for (let s = 0; s < n; s++) {
      at[s] = p.lengthMeters - p.at[n - 1 - s]!;
      h[s] = p.h[n - 1 - s]!;
    }
    return { ...p, ax: p.bx, ay: p.by, bx: p.ax, by: p.ay, dx: -p.dx, dy: -p.dy, at, h };
  };
  /** Smallest radius a curve between two pieces may take: a main line's climbs may go to the mountain minimum. */
  const minRadiusOf = (a: Piece, b: Piece): number =>
    q.lineClass === 'main' && Math.max(a.sustainedGrade, b.sustainedGrade) > onset ? rules.minRadiusMeters.mountain : rules.minRadiusMeters[q.lineClass];
  /** Room for a fillet on a piece: all of it at a station end, half of it between two turns. */
  const roomOn = (p: Piece, atStation: boolean): number => (atStation ? p.lengthMeters : p.lengthMeters / 2);
  /** Whether a turn of `deg` between two pieces can be drawn at the minimum radius in the room they leave. */
  const turnFits = (a: Piece, aAtStation: boolean, b: Piece, bAtStation: boolean, deg: number): boolean => {
    if (deg > maxTurn + 1e-9) return false;
    if (deg < 1e-9) return true;
    return minRadiusOf(a, b) * tanHalf(deg) <= Math.min(roomOn(a, aAtStation), roomOn(b, bAtStation));
  };
  /**
   * Cost of turning `deg` between two pieces: `curvatureCostPerDeg` on level ground, less on
   * rougher ground in the ratio of the turning real lines had there. Real lines bent where the
   * ground made them ("rougher country had more bends"): a bend that meets rising ground is a
   * foothill bend, so the terrain is read from the steeper of the two pieces.
   */
  const turnCost = (a: Piece, b: Piece, deg: number): number => {
    const grade = Math.max(a.sustainedGrade, b.sustainedGrade);
    const budget = rules.curvatureBudgetDegPerKm;
    const here = grade >= RAIL_ECONOMICS.mountainGrade ? budget.mountain : grade >= RAIL_ECONOMICS.foothillGrade ? budget.foothill : budget.level;
    return deg * rules.curvatureCostPerDeg * (budget.level / here);
  };
  const leavesOk = (p: Piece): boolean =>
    !q.from.heading || angleBetweenDeg(p.dx, p.dy, q.from.heading[0], q.from.heading[1]) <= q.from.toleranceDeg + 1e-9;
  const arrivesOk = (p: Piece): boolean =>
    !q.to.heading || angleBetweenDeg(-p.dx, -p.dy, q.to.heading[0], q.to.heading[1]) <= q.to.toleranceDeg + 1e-9;

  /**
   * Whether the ruling gradient holds over every 2–30 km window that ends on `next`, reading back
   * over `back`: track heights behind next's start (distance back, height), nearest first, ending
   * at a tunnel portal or the start station. A tunnelled piece's own windows are not read.
   */
  /** Least height difference that can break the ruling gradient over a window (2 km at least, earthworks allowed). */
  const breakingRise = 2 * earthworks + ruling * WINDOW_MIN_M;
  const windowsHold = (backAt: readonly number[], backH: readonly number[], next: Piece): boolean => {
    if (next.tunnelled) return true;
    const { at, h } = next;
    let backLo = Infinity;
    let backHi = -Infinity;
    for (let b = 1; b < backH.length; b++) {
      if (backH[b]! < backLo) backLo = backH[b]!;
      if (backH[b]! > backHi) backHi = backH[b]!;
    }
    for (let s = 1; s < h.length; s++) {
      for (let m = s - 1; m >= 0; m--) {
        const run = at[s]! - at[m]!;
        if (run > WINDOW_MAX_M) break;
        if (run >= WINDOW_MIN_M && Math.max(0, Math.abs(h[s]! - h[m]!) - 2 * earthworks) / run > ruling) return false;
      }
      // No height behind differs from this one enough to break the gradient over any window.
      if (h[s]! - backLo <= breakingRise && backHi - h[s]! <= breakingRise) continue;
      for (let b = 1; b < backAt.length; b++) {
        const run = at[s]! + backAt[b]!;
        if (run > WINDOW_MAX_M) break;
        if (run >= WINDOW_MIN_M && Math.max(0, Math.abs(h[s]! - backH[b]!) - 2 * earthworks) / run > ruling) return false;
      }
    }
    return true;
  };
  /** Track heights back from the end of the last of `pieces` (see windowsHold). */
  const samplesBack = (pieces: readonly Piece[]): { at: number[]; h: number[] } => {
    const at: number[] = [];
    const h: number[] = [];
    let walked = 0;
    for (let p = pieces.length - 1; p >= 0 && walked <= WINDOW_MAX_M; p--) {
      const piece = pieces[p]!;
      if (piece.tunnelled) break;
      const n = piece.h.length - 1;
      for (let s = at.length === 0 ? n : n - 1; s >= 0; s--) {
        at.push(walked + piece.lengthMeters - piece.at[s]!);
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
  if (!validNode(startNode)) {
    return null;
  }
  const goalCache = new Map<number, Piece | null>();
  /** The straight last piece from `node` into the far station, if it can be laid and arrives within the station's tolerance. */
  const arrivalFrom = (node: number): Piece | null => {
    let last = goalCache.get(node);
    if (last === undefined) goalCache.set(node, (last = pieceOf(nodeX(node), nodeY(node), gx, gy)));
    return last && arrivesOk(last) ? last : null;
  };
  {
    // A line must end with such a piece from some node within reach of the far station: where there
    // is none, no search can find a line (refused at once, stuck at the far station).
    const reachNodes = Math.ceil(GOAL_REACH_MAX) + 1;
    const gi = (gx * c0 + gy * s0) / L;
    const gj = (-gx * s0 + gy * c0) / L;
    let any = false;
    for (let i = Math.floor(gi) - reachNodes; i <= Math.ceil(gi) + reachNodes && !any; i++) {
      for (let j = Math.floor(gj) - reachNodes; j <= Math.ceil(gj) + reachNodes && !any; j++) {
        if (i < imin || i > imax || j < jmin || j > jmax) continue;
        const n = nodeOf(i, j);
        const d = Math.hypot(gx - nodeX(n), gy - nodeY(n));
        if (d < L * GOAL_REACH_MIN || d > L * GOAL_REACH_MAX) continue;
        if (!validNode(n)) continue;
        if (arrivalFrom(n)) any = true;
      }
    }
    if (!any) {
      if (failure) failure.stuck = [tx, ty];
      return null;
    }
  }
  const total = nodeCount * BUCKETS;
  const START = total;
  const GOAL = total + 1;
  const g = new Float64Array(total + 2).fill(Infinity);
  const parent = new Int32Array(total + 2).fill(-1);
  const closed = new Uint8Array(total + 2);
  const pieceInto = new Map<number, Piece>();
  const edgeCache = new Map<number, Piece | null>();
  const heap = new MinHeap();
  const heuristic = (x: number, y: number): number =>
    Math.sqrt((gx - x) * (gx - x) + (gy - y) * (gy - y)) * cheapestMetre * 0.99;
  const chainOf = (id: number): Piece[] => {
    const out: Piece[] = [];
    for (let s = id; s !== START && s >= 0; s = parent[s]!) out.push(pieceInto.get(s)!);
    return out.reverse();
  };
  const recentChainOf = (id: number): Piece[] => {
    const out: Piece[] = [];
    let walked = 0;
    for (let s = id; s !== START && s >= 0; s = parent[s]!) {
      const p = pieceInto.get(s)!;
      out.push(p);
      walked += p.lengthMeters;
      if (walked > WINDOW_MAX_M && !p.tunnelled) break;
    }
    return out.reverse();
  };
  const relax = (id: number, cost: number, from: number, piece: Piece, key: number): void => {
    if (closed[id] === 1 || cost >= g[id]!) return;
    g[id] = cost;
    parent[id] = from;
    pieceInto.set(id, piece);
    heap.push(id, key);
  };

  g[START] = 0;
  heap.push(START, heuristic(0, 0));
  let found = false;
  /** The settled node nearest the far station: where a failed search got stuck. */
  let nearestLeft = Infinity;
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
    {
      const left = (gx - px) * (gx - px) + (gy - py) * (gy - py);
      if (left < nearestLeft) {
        nearestLeft = left;
        if (failure) failure.stuck = toMerc(px, py);
      }
    }
    // The line behind this state, as far back as any limit reads: 30 km, and on through a tunnel.
    const chain = recentChainOf(id);
    const firstPiece = !atStart && parent[id] === START;
    const inPiece = chain[chain.length - 1];
    const back = samplesBack(chain);
    if (back.at.length === 0) (back.at.push(0), back.h.push(Math.max(0, groundElevationAt(state, q.from.lon, q.from.lat))));
    const i0 = nodeI(node);
    const j0 = nodeJ(node);

    for (let b = 0; b < BUCKETS; b++) {
      const turn = atStart ? 0 : turnDeg[bucket]![b]!;
      if (turn > maxTurn + 1e-9) continue;
      // A move ends on the next node, or, where that node is in water, spans on to land beyond as a
      // bridge (pieceOf holds the water to the bridge limit).
      let to = -1;
      let span = 1;
      for (; span <= MAX_SPAN; span++) {
        const i = i0 + MOVES[b]![0] * span;
        const j = j0 + MOVES[b]![1] * span;
        if (i < imin || i > imax || j < jmin || j > jmax) break;
        const n = nodeOf(i, j);
        if (validNode(n)) {
          to = n;
          break;
        }
        if (!nodeOnWater(n)) break;
      }
      if (to < 0) continue;
      const key = (node * BUCKETS + b) * MAX_SPAN + span - 1;
      let piece = edgeCache.get(key);
      if (piece === undefined) {
        // The same ground the other way, when the search has already measured it.
        const twin = edgeCache.get((to * BUCKETS + ((b + BUCKETS / 2) % BUCKETS)) * MAX_SPAN + span - 1);
        piece = twin === undefined ? pieceOf(px, py, nodeX(to), nodeY(to)) : twin && reversed(twin);
        edgeCache.set(key, piece);
      }
      if (!piece) continue;
      if (atStart ? !leavesOk(piece) : !turnFits(inPiece!, firstPiece, piece, false, turn)) continue;
      if (!tunnelFits(chain, piece) || !windowsHold(back.at, back.h, piece)) continue;
      const cost = g[id]! + piece.cost + (atStart ? 0 : turnCost(inPiece!, piece, turn));
      relax(to * BUCKETS + b, cost, id, piece, cost + heuristic(nodeX(to), nodeY(to)));
    }

    // The last piece, straight into the far station.
    const dGoal = Math.sqrt((gx - px) * (gx - px) + (gy - py) * (gy - py));
    if (dGoal >= L * GOAL_REACH_MIN && dGoal <= L * GOAL_REACH_MAX) {
      const last = arrivalFrom(node);
      if (!last) continue;
      let turn = 0;
      if (atStart) {
        if (!leavesOk(last)) continue;
      } else {
        turn = angleBetweenDeg(inPiece!.dx, inPiece!.dy, last.dx, last.dy);
        if (!turnFits(inPiece!, firstPiece, last, true, turn)) continue;
      }
      if (!tunnelFits(chain, last) || !windowsHold(back.at, back.h, last)) continue;
      const cost = g[id]! + last.cost + (atStart ? 0 : turnCost(inPiece!, last, turn));
      relax(GOAL, cost, id, last, cost);
    }
  }
  if (!found) {
    return null;
  }

  // ---- Straightening: a straight piece replaces a run of the path only where it is no dearer. ----
  const pieces = chainOf(GOAL);
  const turnAt = (a: Piece, b: Piece): number => angleBetweenDeg(a.dx, a.dy, b.dx, b.dy);
  const turnCostAt = (a: Piece, b: Piece): number => turnCost(a, b, turnAt(a, b));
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
        ok =
          (prev ? turnFits(prev, i - 1 === 0, cand!, next === null, turnAt(prev, cand!)) : leavesOk(cand!)) &&
          (next ? turnFits(cand!, prev === null, next, j + 1 === pieces.length, turnAt(cand!, next)) : arrivesOk(cand!));
        if (ok) {
          const newCost = cand!.cost + (prev ? turnCostAt(prev, cand!) : 0) + (next ? turnCostAt(cand!, next) : 0);
          let oldCost = 0;
          for (let p = i; p < j; p++) oldCost += pieces[p]!.cost;
          for (let p = Math.max(1, i); p <= Math.min(j, pieces.length - 1); p++) oldCost += turnCostAt(pieces[p - 1]!, pieces[p]!);
          ok = newCost <= oldCost;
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
    if (p > 0) costMeters += turnCostAt(pieces[p - 1]!, pieces[p]!);
  }

  // ---- Drawing: each corner filleted at the default radius, less where the straights are short. ----
  const corners: Array<{ tangent: number; pts: Array<[number, number]> }> = [{ tangent: 0, pts: [] }];
  for (let v = 1; v < pieces.length; v++) {
    const a = pieces[v - 1]!;
    const b = pieces[v]!;
    const deg = turnAt(a, b);
    const vx = a.bx;
    const vy = a.by;
    if (deg < 1e-9) {
      corners.push({ tangent: 0, pts: [[vx, vy]] });
      continue;
    }
    const t = tanHalf(deg);
    const room = Math.min(roomOn(a, v - 1 === 0), roomOn(b, v + 1 === pieces.length));
    const radius = Math.min(rules.defaultRadiusMeters, room / t);
    if (radius < minRadiusOf(a, b) - 1e-6) {
      if (failure) failure.stuck = toMerc(vx, vy);
      return null;
    }
    const tangent = radius * t;
    const sx = vx - a.dx * tangent;
    const sy = vy - a.dy * tangent;
    // Left turn (anticlockwise) when the cross product is positive; the centre lies on that side.
    const side = a.dx * b.dy - a.dy * b.dx > 0 ? 1 : -1;
    const cx = sx - side * a.dy * radius;
    const cy = sy + side * a.dx * radius;
    const steps = Math.max(2, Math.ceil(deg / ARC_STEP_DEG));
    const pts: Array<[number, number]> = [];
    for (let st = 0; st <= steps; st++) {
      const phi = (side * deg * RAD * st) / steps;
      const cp = detCos(phi);
      const sp = detSin(phi);
      const rx = sx - cx;
      const ry = sy - cy;
      pts.push([cx + rx * cp - ry * sp, cy + rx * sp + ry * cp]);
    }
    corners.push({ tangent, pts });
  }
  corners.push({ tangent: 0, pts: [] });

  /**
   * The underground runs of a tunnelled piece, as distances along it: where the ground stands above
   * the track, which climbs at the tunnel grade from each end and is as high as the lower of the two
   * reaches (`groundProfileOfPiece`'s tunnel). Each end is where the ground meets the track, between
   * the two samples either side.
   */
  const tunnelGrade = profileOpts.tunnelGrade;
  const undergroundRuns = (p: Piece): Array<[number, number]> => {
    const { at, h } = p;
    const n = at.length - 1;
    const total = at[n]!;
    const over = (i: number): number => h[i]! - Math.min(h[0]! + tunnelGrade * at[i]!, h[n]! + tunnelGrade * (total - at[i]!));
    const runs: Array<[number, number]> = [];
    let from = -1;
    for (let i = 0; i <= n; i++) {
      const d = over(i);
      if (d > 0 && from < 0) {
        const d0 = i > 0 ? over(i - 1) : 0;
        from = i > 0 ? at[i - 1]! + ((at[i]! - at[i - 1]!) * (0 - d0)) / (d - d0) : at[0]!;
      } else if (d <= 0 && from >= 0) {
        const d0 = over(i - 1);
        runs.push([from, at[i - 1]! + ((at[i]! - at[i - 1]!) * d0) / (d0 - d)]);
        from = -1;
      }
    }
    if (from >= 0) runs.push([from, total]);
    return runs;
  };

  const local: Array<[number, number]> = [[pieces[0]!.ax, pieces[0]!.ay]];
  const tunnelSpans: Array<[number, number]> = [];
  for (let p = 0; p < pieces.length; p++) {
    const piece = pieces[p]!;
    if (piece.tunnelled) {
      // A portal lies on the piece's straight, between the curves at its ends.
      const dl = Math.hypot(piece.bx - piece.ax, piece.by - piece.ay);
      const lo = (corners[p]!.tangent / dl) * piece.lengthMeters;
      const hi = piece.lengthMeters - (corners[p + 1]!.tangent / dl) * piece.lengthMeters;
      const pointAt = (s: number): number => {
        if (s <= lo + 1e-6) return local.length - 1;
        if (s >= hi - 1e-6) return -1; // the first point of the curve (or station) that follows
        const f = s / piece.lengthMeters;
        local.push([piece.ax + (piece.bx - piece.ax) * f, piece.ay + (piece.by - piece.ay) * f]);
        return local.length - 1;
      };
      for (const [s0, s1] of undergroundRuns(piece)) {
        const a0 = Math.max(lo, Math.min(hi, s0));
        const a1 = Math.max(lo, Math.min(hi, s1));
        if (a1 - a0 < 1) continue;
        const i0 = pointAt(a0);
        const i1 = pointAt(a1);
        tunnelSpans.push([i0, i1 < 0 ? local.length : i1]);
      }
    }
    if (p + 1 < pieces.length) local.push(...corners[p + 1]!.pts);
  }
  local.push([gx, gy]);
  // Tunnels that meet at a point are one tunnel.
  for (let i = tunnelSpans.length - 1; i > 0; i--) {
    if (tunnelSpans[i]![0] <= tunnelSpans[i - 1]![1]) {
      tunnelSpans[i - 1]![1] = Math.max(tunnelSpans[i - 1]![1], tunnelSpans[i]![1]);
      tunnelSpans.splice(i, 1);
    }
  }

  let drawnFail: [number, number] | null = null;
  const points = local.map(([x, y]) => toMerc(x, y));
  points[0] = [fx, fy];
  points[points.length - 1] = [tx, ty];
  const drawn = drawnHolds(points, tunnelSpans);
  if (!drawn) {
    if (failure && drawnFail) failure.stuck = drawnFail;
    return null;
  }
  return { points, tunnelSpans, cells: drawn, costMeters };

  /**
   * The drawn line checked as the map shows it: no piece crosses track, every land cell it passes
   * may hold it, no water crossing is longer than the bridge limit or steeper than the ruling
   * gradient, and the ruling gradient holds over every 2–30 km window outside its tunnels (a
   * bridge's deck straight between its banks). Returns the cells it passes, in order, or null.
   */
  function drawnHolds(pts: ReadonlyArray<[number, number]>, spans: ReadonlyArray<[number, number]>): number[] | null {
    drawnFail = null;
    const inTunnel = (seg: number): boolean => spans.some(([s, e]) => seg >= s && seg < e);
    // Every sample, 250 m apart along each piece.
    const at: number[] = [];
    const wetAt: boolean[] = [];
    const openAt: boolean[] = [];
    const lonAt: number[] = [];
    const latAt: number[] = [];
    const cells: number[] = [];
    let walked = 0;
    let cellHint = findNearestCell(mesh, q.from.lon, q.from.lat, 0);
    const neighbours = (a: number, b: number): boolean => {
      for (let e = mesh.cellNeighborOffsets[a]!; e < mesh.cellNeighborOffsets[a + 1]!; e++) if (mesh.cellNeighborIds[e] === b) return true;
      return false;
    };
    const legal = (c: number): boolean => !isDryLandCell(state, c) || allowed(c);
    /** Append the cells between the last recorded one and `c` (found at lon/lat), bisecting back to `prev`. */
    const passedCells: number[] = [];
    /** Appends every cell the line passes from the last sample to `c` (found at lon/lat), each a legal neighbour of the one before. */
    const enter = (c: number, prevLon: number, prevLat: number, lon: number, lat: number, _depth: number): boolean => {
      const last = cells[cells.length - 1];
      if (last === undefined || last === c) {
        if (last === undefined) cells.push(c);
        return true;
      }
      passedCells.length = 0;
      cellsBetween(mesh, prevLon, prevLat, last, lon, lat, c, passedCells);
      for (const w of passedCells) {
        if (!neighbours(cells[cells.length - 1]!, w) || !legal(w)) return false;
        cells.push(w);
      }
      return true;
    };
    for (let s = 0; s + 1 < pts.length; s++) {
      const [lon0, lat0] = mercatorNormalizedToLonLat(pts[s]![0], pts[s]![1]);
      const [lon1, lat1] = mercatorNormalizedToLonLat(pts[s + 1]![0], pts[s + 1]![1]);
      const len = haversineMeters(lon0, lat0, lon1, lat1, R);
      if (q.crossesTrack(pts[s]![0], pts[s]![1], pts[s + 1]![0], pts[s + 1]![1])) {
        drawnFail = [pts[s]![0], pts[s]![1]];
        return null;
      }
      const tunnelled = inTunnel(s);
      const n = Math.max(1, Math.ceil(len / CELL_STEP_M));
      let pLon = lon0;
      let pLat = lat0;
      for (let i = s === 0 ? 0 : 1; i <= n; i++) {
        const lon = lon0 + ((lon1 - lon0) * i) / n;
        const lat = lat0 + ((lat1 - lat0) * i) / n;
        cellHint = findNearestCell(mesh, lon, lat, cellHint);
        if (!enter(cellHint, pLon, pLat, lon, lat, 0)) {
          drawnFail = lonLatToMercatorNormalized(lon, lat);
          return null;
        }
        pLon = lon;
        pLat = lat;
        at.push(walked + (len * i) / n);
        wetAt.push(!isDryLandCell(state, cellHint));
        openAt.push(!tunnelled);
        lonAt.push(lon);
        latAt.push(lat);
      }
      walked += len;
    }
    // Track heights: the ground about every km and at every bank; a bridge's deck straight between its banks.
    const idx: number[] = [];
    const h: number[] = [];
    for (let i = 0; i < at.length; i++) {
      if (wetAt[i]) continue;
      const bank = (i > 0 && wetAt[i - 1]) || (i + 1 < at.length && wetAt[i + 1]);
      if (i % 4 !== 0 && i !== at.length - 1 && !bank) continue;
      if (bank && i > 0 && wetAt[i - 1]) {
        // The far bank: the water back to the near bank is one crossing.
        let j = i - 1;
        while (j >= 0 && wetAt[j]) j--;
        const deck = at[i]! - at[j]!;
        const hi = Math.max(0, groundElevationAt(state, lonAt[i]!, latAt[i]!));
        if (deck - (at[j + 1]! - at[j]!) > bridgeMaxMeters + 1e-6 || Math.abs(hi - h[h.length - 1]!) / deck > ruling) {
          drawnFail = lonLatToMercatorNormalized(lonAt[i]!, latAt[i]!);
          return null;
        }
        idx.push(i);
        h.push(hi);
        continue;
      }
      idx.push(i);
      h.push(Math.max(0, groundElevationAt(state, lonAt[i]!, latAt[i]!)));
    }
    for (let a = 0; a < idx.length; a++) {
      if (!openAt[idx[a]!]) continue;
      for (let b = a + 1; b < idx.length && openAt[idx[b]!]; b++) {
        const run = at[idx[b]!]! - at[idx[a]!]!;
        if (run > WINDOW_MAX_M) break;
        if (run >= WINDOW_MIN_M && Math.max(0, Math.abs(h[b]! - h[a]!) - 2 * earthworks) / run > ruling) {
          drawnFail = lonLatToMercatorNormalized(lonAt[idx[b]!]!, latAt[idx[b]!]!);
          return null;
        }
      }
    }
    return cells;
  }
}
