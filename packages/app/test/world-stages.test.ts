import { describe, expect, it } from 'vitest';
import {
  computeWorldBounds,
  resolveAspectId,
  type ClimateBandId,
  type WorldState,
} from '@fantasy-maps/core';
import { generateWorld, recomputeWorldClimate, rescaleWorldState } from '@fantasy-maps/generator';
import { WorldStages, type GenerateParams, type StageFns } from '../src/worker/world-stages.js';

// Identical settings → identical world (docs/superpowers/specs/2026-11-27-identical-settings-identical-world-design.md):
// whatever order Width/Latitude were changed in, the same final settings give the same world.

const SEED = 2026;

const realFns: StageFns = {
  generate: (seed, params) => generateWorld({ worldSeed: seed, ...params }),
  rescale: (state, mapWidthKm) => void rescaleWorldState(state, mapWidthKm),
  climate: (state, o) => void recomputeWorldClimate(state, o),
  clone: (state) => structuredClone(state),
};

/** Generate-request params as the app sends them, at 2000 cells. */
function paramsFor(
  mapWidthKm = 3200,
  climateBand: ClimateBandId = 'temperate',
  rotationQuarterTurns: 0 | 1 | 2 | 3 = 0,
): GenerateParams {
  const orientation = rotationQuarterTurns % 2 === 1 ? 'portrait' : 'landscape';
  const aspectPreset = resolveAspectId('16:9', orientation);
  return {
    template: 'continents',
    aspectPreset,
    formatId: '16:9',
    orientation,
    rotationQuarterTurns,
    mapWidthKm,
    climateBand,
    temperatureOffsetC: 0,
    bounds: computeWorldBounds({ aspect: aspectPreset, mapWidthKm, climateBand }),
    targetCellCount: 2000,
    polityCount: 6,
    settlementCount: 'auto',
  };
}

function hashBytes(h: number, view: ArrayBufferView): number {
  const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  for (let i = 0; i < bytes.length; i += 1) h = Math.imul(h ^ bytes[i]!, 16777619) >>> 0;
  return h;
}

function fingerprint(state: WorldState) {
  return {
    settlements: state.settlements.map((s) => s.name),
    realms: state.polities.map((p) => p.name),
    cells: hashBytes(hashBytes(2166136261, state.cells.elevationMeters), state.cells.biomeId),
  };
}

describe('one fixed route from settings to world', () => {
  it('same final settings by different routes give the same world', () => {
    for (const rotation of [0, 1] as const) {
      const stages = new WorldStages(realFns);
      stages.build(SEED, paramsFor(6000, 'temperate', rotation));
      stages.build(SEED, paramsFor(6000, 'subtropical', rotation));
      stages.build(SEED, paramsFor(4500, 'subtropical', rotation));
      const routed = stages.build(SEED, paramsFor(6000, 'subtropical', rotation)).state;

      const direct = new WorldStages(realFns).build(SEED, paramsFor(6000, 'subtropical', rotation)).state;
      expect(fingerprint(routed)).toEqual(fingerprint(direct));
    }
  });

  it('a fresh stage cache builds the same world as a warm one', () => {
    const warm = new WorldStages(realFns);
    warm.build(SEED, paramsFor(6000));
    const warmWorld = warm.build(SEED, paramsFor(6000, 'polar')).state;
    const freshWorld = new WorldStages(realFns).build(SEED, paramsFor(6000, 'polar')).state;
    expect(fingerprint(warmWorld)).toEqual(fingerprint(freshWorld));
  });

  it("default settings give today's world", () => {
    const params = paramsFor();
    const built = new WorldStages(realFns).build(SEED, params).state;
    const today = generateWorld({ worldSeed: SEED, ...params });
    expect(fingerprint(built)).toEqual(fingerprint(today));
    expect(built.meta).toEqual(today.meta);
  });

  it('a world handed out is never a kept stage: changing it does not change the next build', () => {
    const stages = new WorldStages(realFns);
    const first = stages.build(SEED, paramsFor(6000)).state;
    const expected = fingerprint(first);
    first.settlements.length = 0;
    first.cells.elevationMeters.fill(0);
    expect(fingerprint(stages.build(SEED, paramsFor(6000)).state)).toEqual(expected);
  });
});

describe('the stage cache', () => {
  function counting() {
    const calls = { generate: 0, rescale: 0, climate: 0 };
    const fns: StageFns = {
      generate: (seed, params) => {
        calls.generate += 1;
        return { meta: { worldSeed: seed, params: structuredClone(params) } } as unknown as WorldState;
      },
      rescale: () => void (calls.rescale += 1),
      climate: () => void (calls.climate += 1),
      clone: (state) => structuredClone(state),
    };
    const reset = () => Object.assign(calls, { generate: 0, rescale: 0, climate: 0 });
    return { stages: new WorldStages(fns), calls, reset };
  }

  it('resumes from the deepest valid stage', () => {
    const { stages, calls, reset } = counting();
    stages.build(SEED, paramsFor(6000));
    expect(calls).toEqual({ generate: 1, rescale: 1, climate: 0 });

    reset();
    const latitude = stages.build(SEED, paramsFor(6000, 'polar'));
    expect(calls).toEqual({ generate: 0, rescale: 0, climate: 1 });
    expect(latitude.resumedFrom).toBe('width');

    reset();
    const width = stages.build(SEED, paramsFor(4500, 'polar'));
    expect(calls).toEqual({ generate: 0, rescale: 1, climate: 1 });
    expect(width.resumedFrom).toBe('base');

    reset();
    const rotation = stages.build(SEED, paramsFor(4500, 'polar', 1));
    expect(calls).toEqual({ generate: 1, rescale: 1, climate: 1 });
    expect(rotation.resumedFrom).toBeNull();
  });

  it('skips a stage whose setting is the base value, and a repeat build reuses the last stage', () => {
    const { stages, calls, reset } = counting();
    stages.build(SEED, paramsFor(3200, 'polar'));
    expect(calls).toEqual({ generate: 1, rescale: 0, climate: 1 });

    reset();
    expect(stages.build(SEED, paramsFor(3200, 'polar')).resumedFrom).toBe('climate');
    expect(calls).toEqual({ generate: 0, rescale: 0, climate: 0 });
  });

  it('clear forgets every stage', () => {
    const { stages, calls, reset } = counting();
    stages.build(SEED, paramsFor(6000));
    stages.clear();
    reset();
    expect(stages.build(SEED, paramsFor(6000)).resumedFrom).toBeNull();
    expect(calls.generate).toBe(1);
  });
});
