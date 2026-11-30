import { computeWorldBounds, type WorldGenerationParams, type WorldState } from '@fantasy-maps/core';
import { describe, expect, it } from 'vitest';
import { generateWorld, rebuildTransportNetworks, recomputeSubdivisions } from '../src/index.js';
import { hashWorldState } from './helpers/hash-world.js';
import { OWNER_WORLD, railWorld } from './helpers/rail-worlds.js';

/**
 * JavaScript engines agree exactly on `+ - * /`, `sqrt`, `pow` and `hypot`, but not on the last
 * digits of `exp`, `log`, `sin`, `atan2` and friends (Chrome and Node differ). The routes stage must
 * give the same world whichever engine runs it, so these tests re-run it with every one of those
 * functions nudged by one unit in the last place and require the same settlements and routes.
 */
const ENGINE_DEPENDENT = [
  'exp',
  'log',
  'log2',
  'log10',
  'log1p',
  'expm1',
  'sin',
  'cos',
  'tan',
  'atan',
  'atan2',
  'asin',
  'acos',
  'sinh',
  'cosh',
  'tanh',
  'cbrt',
] as const;

type MathFn = (...args: number[]) => number;

const f64 = new Float64Array(1);
const bits = new BigInt64Array(f64.buffer);

/** The neighbouring double one unit in the last place above (`up`) or below `x`. */
function ulpStep(x: number, up: boolean): number {
  if (!Number.isFinite(x) || x === 0) return x;
  f64[0] = x;
  // For positive x the bit pattern grows with the value; for negative x it shrinks.
  bits[0] = (bits[0] ?? 0n) + (up === x > 0 ? 1n : -1n);
  return f64[0]!;
}

/**
 * Replaces the engine-dependent `Math` functions with wrappers that nudge each result by one ulp
 * up or down (seeded choice). Returns the function that puts the originals back.
 */
function installNudge(seed: number): () => void {
  let s = seed >>> 0 || 1;
  const nextBit = () => {
    // xorshift32
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return (s & 1) === 1;
  };
  const m = Math as unknown as Record<string, MathFn>;
  const originals = new Map<string, MathFn>();
  for (const name of ENGINE_DEPENDENT) {
    const original = m[name]!;
    originals.set(name, original);
    m[name] = (...args: number[]) => ulpStep(original(...args), nextBit());
  }
  return () => {
    for (const [name, original] of originals) m[name] = original;
  };
}

function withNudgedMath<T>(seed: number, fn: () => T): T {
  const restore = installNudge(seed);
  try {
    return fn();
  } finally {
    restore();
  }
}

/** Generates a world; with `nudgeSeed`, the `routes-economies` stage runs under nudged maths. */
function generate(options: Partial<WorldGenerationParams> & { worldSeed: number }, nudgeSeed?: number): WorldState {
  if (nudgeSeed === undefined) return generateWorld(options);
  let restore: (() => void) | null = null;
  try {
    return generateWorld(options, {
      onProgress: (e) => {
        if (e.stage !== 'routes-economies') return;
        if (e.phase === 'start') {
          restore = installNudge(nudgeSeed);
        } else {
          restore?.();
          restore = null;
        }
      },
    });
  } finally {
    // Reached with restore still set only if the stage threw before its 'end' event.
    (restore as (() => void) | null)?.();
  }
}

function settlementSummary(w: WorldState) {
  return w.settlements.map((s) => ({
    id: s.id,
    cellId: s.cellId,
    population: s.population,
    tier: s.administrativeTier,
    institutions: s.institutions.map((i) => i.kind),
  }));
}

function routeSummary(w: WorldState) {
  return w.routes.map((r) => ({
    id: r.id,
    medium: r.medium,
    surface: r.surface,
    from: r.fromSettlementId,
    to: r.toSettlementId,
    cellPath: Array.from(r.cellPath),
    traffic: r.traffic,
  }));
}

function expectSameWorld(a: WorldState, b: WorldState): void {
  expect(b.routes.length).toBe(a.routes.length);
  expect(settlementSummary(b)).toEqual(settlementSummary(a));
  expect(routeSummary(b)).toEqual(routeSummary(a));
  // Bit-identical, geometry and every derived number included.
  expect(hashWorldState(b)).toBe(hashWorldState(a));
}

const APP_2026: Partial<WorldGenerationParams> & { worldSeed: number } = {
  worldSeed: 2026,
  template: 'continents',
  aspectPreset: '16:9',
  formatId: '16:9',
  orientation: 'landscape',
  rotationQuarterTurns: 0,
  mapWidthKm: 3200,
  climateBand: 'temperate',
  temperatureOffsetC: 0,
  bounds: computeWorldBounds({ aspect: '16:9', mapWidthKm: 3200, climateBand: 'temperate' }),
  targetCellCount: 32000,
  polityCount: 8,
  settlementCount: 'auto',
  transportTech: { rail: true, airship: true, teleportation: true, railTunnels: true, railMaturity: 0.5 },
};

// The owner's world (the app's options for seed 2026): the world on which the app and Node were seen
// to disagree. Generated with the engine's own maths and read back from the kept worlds; tests that
// change a world work on a copy.
const plainAppWorld = (): WorldState => railWorld(OWNER_WORLD);

describe('engine independence of the routes stage', () => {
  it('the nudge helper really moves results by one ulp and restores Math', () => {
    const cos = Math.cos;
    const nudged = withNudgedMath(3, () => [Math.cos(0.5), Math.cos(0.5), Math.cos(0.5), Math.cos(0.5)]);
    expect(Math.cos).toBe(cos);
    for (const v of nudged) {
      expect(v).not.toBe(cos(0.5));
      expect(Math.abs(v - cos(0.5))).toBeLessThan(1e-15);
    }
    expect(ulpStep(1, true)).toBe(1 + Number.EPSILON);
    expect(ulpStep(-1, false)).toBe(-1 - Number.EPSILON);
  });

  it('seed 2026 continents (app options) gives the same world with last-digit maths differences', () => {
    expectSameWorld(plainAppWorld(), generate(APP_2026, 0x5eed));
  }, 300_000);

  it('rebuildTransportNetworks gives the same networks with last-digit maths differences', () => {
    const base = structuredClone(plainAppWorld());
    const copy = structuredClone(plainAppWorld());
    base.meta.params.transportTech.airship = false;
    copy.meta.params.transportTech.airship = false;
    // The rail of the world as generated stands: only the networks after it are built again.
    rebuildTransportNetworks(base, 'airship');
    const restore = installNudge(0xbeef);
    try {
      rebuildTransportNetworks(copy, 'rail');
    } finally {
      restore();
    }
    expectSameWorld(base, copy);
  }, 300_000);

  it('recomputeSubdivisions gives identical provinces and municipalities with last-digit maths differences', () => {
    const base = structuredClone(plainAppWorld());
    const copy = structuredClone(plainAppWorld());
    recomputeSubdivisions(base);
    const restore = installNudge(0xcafe);
    try {
      recomputeSubdivisions(copy);
    } finally {
      restore();
    }
    expect(copy.provinces).toEqual(base.provinces);
    expect(copy.municipalities).toEqual(base.municipalities);
    expect(Array.from(copy.cells.provinceId)).toEqual(Array.from(base.cells.provinceId));
    expect(Array.from(copy.cells.municipalityId)).toEqual(Array.from(base.cells.municipalityId));
  }, 300_000);
});
