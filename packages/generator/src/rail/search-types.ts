// What a search for one leg of a line is given and gives back.
import { detSin } from '../det-math.js';
import { RAILWAY_ENGINEERING_RULES } from './rules.js';
import type { HalfEdgeMetrics, TunnelRules } from './step-ground.js';

/** `admitNewTrack` result for track a station cannot take. */
export const REFUSED = -2;

export interface EngineeredPathResult {
  path: number[];
  cost: number;
}

export interface RailSearchScratch {
  gScore: Float64Array;
  cameFrom: Int32Array;
  closed: Uint8Array;
  stamp: Uint32Array;
  gen: number;
}

/** Makes the scratch hold at least `size` search states, keeping its generation counter. */
export function growRailSearchScratch(scratch: RailSearchScratch, size: number): void {
  if (scratch.gScore.length >= size) return;
  scratch.gScore = new Float64Array(size);
  scratch.cameFrom = new Int32Array(size);
  scratch.closed = new Uint8Array(size);
  scratch.stamp = new Uint32Array(size);
  scratch.gen = 0;
}

export function createRailSearchScratch(totalHalfEdges: number): RailSearchScratch {
  return {
    gScore: new Float64Array(totalHalfEdges),
    cameFrom: new Int32Array(totalHalfEdges),
    closed: new Uint8Array(totalHalfEdges),
    stamp: new Uint32Array(totalHalfEdges),
    gen: 0,
  };
}

export interface RailSearchOptions {
  allowEmergencyDivide?: boolean;
  scratch?: RailSearchScratch;
  blockedCell?: Uint8Array;
  /** Cells the line must pass through on the way, in order (its calls). */
  via?: ReadonlyArray<number>;
  /** Set by a failed search: how many of `via` the search got through before it ran out of ways on. */
  reached?: number;
  /**
   * By station cell, the only tracks there that new track may carry on from (cells next to the
   * station). Applies where the line starts, where it leaves track it has ridden, and where it
   * reaches one of `goals`. A station not listed may be left along any of its tracks.
   */
  partnersAt?: ReadonlyMap<number, ReadonlySet<number>>;
  /**
   * Instead of one goal: search new track outwards from the start until it reaches any of these
   * station cells, each with a price added for ending there. Existing track is not ridden.
   */
  goals?: ReadonlyMap<number, number>;
  /** When given, the search keeps to cells marked 1. */
  corridor?: Uint8Array;
  /** When given, the search keeps to cells marked 1, like `corridor`, but is otherwise an open search (it bounds a search that may fail). */
  area?: Uint8Array;
  /** Station cells new track may run through at up to the open-country limit (see `bentThrough`). */
  bentThrough?: ReadonlySet<number>;
  /** Tunnelling rules; absent when the world builds no tunnels. */
  tunnel?: TunnelRules;
  /** Give up once the cheapest line left to try would cost more than this. */
  maxCost?: number;
  /** Give up once this many states have been settled without reaching a goal. */
  maxSettled?: number;
  /** Set by the search: states it settled. */
  settled?: number;
  /** New track only: existing track is not ridden (a line of its own from end to end). */
  newOnly?: boolean;
}

/**
 * Whether new track cannot be laid on half-edge `he`, entered with a turn of `turnAngleRad` from
 * half-edge `heIn` (-1 at a start). In the open the curve-compensated grade may not pass the
 * ruling gradient. A step whose own grade is over it can only be tunnelled: where tunnels are
 * allowed, and the tunnel, together with the one on the step before, is within the length cap.
 */
export function gradeForbids(
  heMetrics: HalfEdgeMetrics,
  tunnel: TunnelRules | undefined,
  he: number,
  heIn: number,
  turnAngleRad: number,
): boolean {
  if (heMetrics.steep[he] === 1) {
    if (!tunnel) return true;
    let meters = tunnel.meters[he]!;
    let cap = tunnel.capMeters[he]!;
    if (heIn >= 0 && heMetrics.steep[heIn] === 1) {
      meters += tunnel.meters[heIn]!;
      cap = Math.min(cap, tunnel.capMeters[heIn]!);
    }
    return meters > cap;
  }
  const compSlope =
    heMetrics.rawSlope[he]! *
    (1 + RAILWAY_ENGINEERING_RULES.curveGradeCompensationFactor * detSin(turnAngleRad * 0.5));
  return compSlope > RAILWAY_ENGINEERING_RULES.rulingGradient;
}
