// What one planning of a world keeps between its plans, so a later plan does not work out again what cannot have changed.
import { buildRailEconomy, RAIL_ECONOMICS } from '../rail-economics.js';
import type { GroundProfile } from '../rail-ground.js';
import type { LaidStretch } from '../rail-lay.js';
import type { HalfEdgeGround } from './half-edge-metrics.js';
import { RAILWAY_ENGINEERING_RULES } from './rules.js';
import type { RailService, Settlement } from '@fantasy-maps/core';

/**
 * Earthworks: a cutting or embankment evens track out over ground this far above or below it, m
 * (deep cuttings and high embankments of the age ran to about this).
 */
export const EARTHWORKS_METERS = 30;

/** How the ground along a piece of line is read: the earthworks allowance and the grade a tunnel is driven at. */
export const GROUND_PROFILE_OPTS = {
  earthworksMeters: EARTHWORKS_METERS,
  tunnelGrade: RAIL_ECONOMICS.tunnelGradeShare * RAILWAY_ENGINEERING_RULES.rulingGradient,
};

/** Ground profiles of the straight pieces between two cell centres, by `from * cellCount + to`, kept for one planning. */
export type PairProfiles = Map<number, GroundProfile>;

/**
 * Results kept from one plan of the network to the next (the network is planned several times over,
 * see generateEngineeredRailRoutes). Everything here is a function of the world and of what its key
 * holds alone, so a later plan reads what an earlier one worked out and lays the same network.
 */
export interface RailPlanMemo {
  /** clearanceOf, by settlement id. */
  clearance: Map<number, number[]>;
  /** straightGroundCost, by `a * cellCount + b`. */
  straightCost: Map<number, number>;
  /** rasterLine, by `a * cellCount + b`. */
  raster: Map<number, number[] | null>;
  /** layStretch, by its arguments. */
  laid: Map<string, LaidStretch>;
  /** routeLine's ellipse of cells between two places, by `a>b` (settlement ids). */
  ellipse: Map<string, Uint8Array>;
  /** gapCorridor, by `a>b` (settlement ids). */
  corridor: Map<string, Uint8Array>;
  /** searchLeg, by what the search was asked; each entry holds for the track and ground it read (see LegMemoEntry). */
  legs: Map<string, LegMemoEntry[]>;
  /** How many plans have been made with this memo. */
  round: number;
  /** buildRailEconomy for the world and the routes rail is planned over. */
  economy?: ReturnType<typeof buildRailEconomy>;
  /** Hours between every two settlements by road and water, before any rail (the planner's H as first worked out). */
  roadHours?: Float64Array;
  /**
   * The turn (radians) from each half-edge onto each half-edge out of the cell it ends at, as the
   * leg search reads it: `turnOf[turnBase[he] + k]` for the k-th half-edge out of that cell (NaN: not
   * yet worked out). The same in every plan.
   */
  turnBase?: Uint32Array;
  turnOf?: Float64Array;
  /** Metres between the two cell centres of each half-edge (NaN: not yet worked out). The same in every plan. */
  stepMeters?: Float64Array;
  /** Metres between two settlements: `distOf[id]` is the settlement of that id, `distRows[id]` its row by the other id (NaN where not yet worked out). */
  distOf?: Array<Settlement | undefined>;
  distRows?: Array<Float64Array | undefined>;
  /** The cells within two cells of a cell (`ringOf`), by cell. The same in every plan. */
  rings?: Map<number, number[]>;
  /**
   * What each line taken into the hours between settlements changed there, in the order the last plan
   * took them: the line (its stops and the hours of its legs) and each cell of the hours it lowered,
   * with the new value. The same line after the same lines before it changes the same cells.
   */
  taken?: Array<{ stops: number[]; hours: number[]; cells: Int32Array; values: Float64Array }>;
  /**
   * Set by a caller that plans several times: a plan then leaves the world's rail services unset and
   * puts how to work them out in `servicesAsked`, for the caller to run after its last plan.
   */
  servicesOnAsk?: boolean;
  servicesAsked?: () => RailService[];
  /** Where track through each cell runs: Mercator x and y, and lon and lat (a settlement's place in its cell, else the cell's centre). */
  nodes?: { nx: Float64Array; ny: Float64Array; lon: Float64Array; lat: Float64Array };
  /** The corridors kept in `corridor`, and each ellipse of `ellipse` cut down to one of them (by ellipse, then corridor). */
  keptCorridors?: WeakSet<Uint8Array>;
  bandsWithin?: WeakMap<Uint8Array, WeakMap<Uint8Array, Uint8Array>>;
  /** What the plans have read of each step on the ground (see HalfEdgeGround). */
  ground?: HalfEdgeGround;
}

/**
 * A leg search kept from an earlier plan. A search reads the track, the barred steps and its band
 * only at the cells it looks at, and other track only for crossings in the squares of the track
 * grid it checks. `sigA`/`sigB` sum up everything it read there, so the same search asked again
 * finds the same leg wherever those cells and squares hold what they held.
 */
export interface LegMemoEntry {
  cells: Int32Array;
  buckets: Int32Array;
  sigA: number;
  sigB: number;
  out: number[] | null;
  stats: string;
  round: number;
}

export function createRailPlanMemo(): RailPlanMemo {
  return { clearance: new Map(), straightCost: new Map(), raster: new Map(), laid: new Map(), ellipse: new Map(), corridor: new Map(), legs: new Map(), round: 0 };
}

/**
 * Most searches kept for one question (the newest are tried first). Within one plan the same question
 * is asked again each time track is laid near it, and the next plan asks them all again in the same
 * order: with only a handful kept, a plan's early answers were gone before the next plan wanted them.
 */
export const LEG_MEMO_PER_KEY = 400;

export function mixBits(a: number, b: number): number {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul((b + 0x7f4a7c15) | 0, 0xc2b2ae35);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  h = Math.imul(h, 0x297a2d39);
  h ^= h >>> 15;
  return h | 0;
}

const floatBitsF64 = new Float64Array(1);

const floatBitsI32 = new Int32Array(floatBitsF64.buffer);

export function mixFloat(h: number, x: number): number {
  floatBitsF64[0] = x;
  return mixBits(mixBits(h, floatBitsI32[0]!), floatBitsI32[1]!);
}
