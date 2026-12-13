import { describe, expect, it } from 'vitest';
import {
  computeWorldBounds,
  getDefaultMapWidthKmForTemplate,
  resolveAspectId,
  type ClimateBandId,
  type WorldState,
} from '@fantasy-maps/core';
import {
  completeTransportNetworks,
  generateWorld,
  recomputeWorldClimate,
  rescaleWorldState,
} from '@fantasy-maps/generator';
import { baseParamsOf, WorldStages, type GenerateParams, type StageFns } from '../src/worker/world-stages.js';
import { generateRequestFor } from '../src/lib/persistence/recipe.js';
import { worldSettingsSlice } from '../src/lib/persistence/slices/index.js';

// Identical settings → identical world (docs/superpowers/specs/2026-11-27-identical-settings-identical-world-design.md):
// whatever order Width/Latitude were changed in, the same final settings give the same world.

const SEED = 2026;

const baseMemo = new Map<string, WorldState>();

const realFns: StageFns = {
  generate: (seed, params, o) => {
    const key = JSON.stringify({ seed, params, stop: !!o?.stopBeforeTransport });
    let w = baseMemo.get(key);
    if (!w) {
      w = generateWorld({ worldSeed: seed, ...params }, o);
      baseMemo.set(key, w);
    }
    return structuredClone(w);
  },
  rescale: (state, mapWidthKm) => void rescaleWorldState(state, mapWidthKm),
  climate: (state, o) => void recomputeWorldClimate(state, o),
  clone: (state) => structuredClone(state),
};

const CONTINENTS_BASE_WIDTH_KM = getDefaultMapWidthKmForTemplate('continents');

/** Generate-request params as the app sends them, at a compact 1,500-cell mesh for fast real-pipeline checks. */
function paramsFor(
  mapWidthKm = CONTINENTS_BASE_WIDTH_KM,
  climateBand: ClimateBandId = 'temperate',
  rotationQuarterTurns: 0 | 1 | 2 | 3 = 0,
  settlementCount: number | 'auto' = 16,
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
    targetCellCount: 1500,
    polityCount: 4,
    settlementCount,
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
    routes: state.routes.map((r) => `${r.medium}:${r.coordinates.length}`),
    railServices: state.railServices?.length ?? 0,
  };
}

/** Stage fns that count their calls, on stand-in worlds. */
function counting() {
  const calls = { generate: 0, staged: 0, rescale: 0, climate: 0 };
  const fns: StageFns = {
    generate: (seed, params, o) => {
      calls.generate += 1;
      calls.staged += o?.stopBeforeTransport ? 1 : 0;
      return { meta: { worldSeed: seed, params: structuredClone(params) } } as unknown as WorldState;
    },
    rescale: () => void (calls.rescale += 1),
    climate: () => void (calls.climate += 1),
    clone: (state) => structuredClone(state),
  };
  const reset = () => Object.assign(calls, { generate: 0, staged: 0, rescale: 0, climate: 0 });
  return { stages: new WorldStages(fns), calls, reset };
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

describe('a world shown before its rail is planned', () => {
  // The worker shows a fresh base world before its rail, airships and teleportation are planned,
  // and keeps it as the base only once they are: Width rescales the finished world.
  it('a Width change from the finished staged world equals the direct build', () => {
    for (const settlementCount of ['auto', 16] as const) {
      const stages = new WorldStages(realFns);
      const shown = stages.build(SEED, paramsFor(CONTINENTS_BASE_WIDTH_KM, 'temperate', 0, settlementCount), { stageTransport: true });
      expect(shown.unfinished).toBe(true);
      // The transport worker plans on a copy and hands the finished copy back.
      const finished = structuredClone(shown.state);
      completeTransportNetworks(finished);
      stages.keep(SEED, paramsFor(CONTINENTS_BASE_WIDTH_KM, 'temperate', 0, settlementCount), finished);

      const targetWidth = settlementCount === 'auto' ? 1800 : 4200;
      const routed = stages.build(SEED, paramsFor(targetWidth, 'temperate', 0, settlementCount));
      expect(routed.resumedFrom).toBe('base');
      const direct = new WorldStages(realFns).build(SEED, paramsFor(targetWidth, 'temperate', 0, settlementCount));
      expect(fingerprint(routed.state)).toEqual(fingerprint(direct.state));
    }
  });
});

describe('the stage cache', () => {

  it('resumes from the deepest valid stage', () => {
    const { stages, calls, reset } = counting();
    stages.build(SEED, paramsFor(6000));
    expect(calls).toEqual({ generate: 1, staged: 0, rescale: 1, climate: 0 });

    reset();
    const latitude = stages.build(SEED, paramsFor(6000, 'polar'));
    expect(calls).toEqual({ generate: 0, staged: 0, rescale: 0, climate: 1 });
    expect(latitude.resumedFrom).toBe('width');

    reset();
    const width = stages.build(SEED, paramsFor(4500, 'polar'));
    expect(calls).toEqual({ generate: 0, staged: 0, rescale: 1, climate: 1 });
    expect(width.resumedFrom).toBe('base');

    reset();
    const rotation = stages.build(SEED, paramsFor(4500, 'polar', 1));
    expect(calls).toEqual({ generate: 1, staged: 0, rescale: 1, climate: 1 });
    expect(rotation.resumedFrom).toBeNull();
  });

  it('skips a stage whose setting is the base value, and a repeat build reuses the last stage', () => {
    const { stages, calls, reset } = counting();
    stages.build(SEED, paramsFor(CONTINENTS_BASE_WIDTH_KM, 'polar'));
    expect(calls).toEqual({ generate: 1, staged: 0, rescale: 0, climate: 1 });

    reset();
    expect(stages.build(SEED, paramsFor(CONTINENTS_BASE_WIDTH_KM, 'polar')).resumedFrom).toBe('climate');
    expect(calls).toEqual({ generate: 0, staged: 0, rescale: 0, climate: 0 });
  });

  it('clear forgets every stage', () => {
    const { stages, calls, reset } = counting();
    stages.build(SEED, paramsFor(6000));
    stages.clear();
    reset();
    expect(stages.build(SEED, paramsFor(6000)).resumedFrom).toBeNull();
    expect(calls.generate).toBe(1);
  });

  it('an unfinished world is never kept: a build before it is finished makes its base again', () => {
    const { stages, calls, reset } = counting();
    const shown = stages.build(SEED, paramsFor(), { stageTransport: true });
    expect(shown.unfinished).toBe(true);
    expect(calls).toEqual({ generate: 1, staged: 1, rescale: 0, climate: 0 });

    reset();
    expect(stages.build(SEED, paramsFor(6000)).resumedFrom).toBeNull();
    expect(calls).toEqual({ generate: 1, staged: 0, rescale: 1, climate: 0 });
  });

  it('only a world that is the base alone is shown before it is finished', () => {
    const { stages, calls } = counting();
    const wide = stages.build(SEED, paramsFor(6000), { stageTransport: true });
    expect(wide.unfinished).toBe(false);
    expect(calls.staged).toBe(0);
  });

  it('a world kept from before is the last stage of its settings: a Latitude change resumes from it', () => {
    const { stages, calls } = counting();
    const kept = { meta: { kept: true } } as unknown as WorldState;
    stages.keep(SEED, paramsFor(6000), kept);
    expect(stages.build(SEED, paramsFor(6000, 'polar')).resumedFrom).toBe('width');
    expect(calls).toEqual({ generate: 0, staged: 0, rescale: 0, climate: 1 });
  });
});

// The params the store sends, after the trip to the worker, must find the stages they made.
describe('stage keys and the requests the store sends', () => {
  const settings = () => ({ ...worldSettingsSlice.value, targetCellCount: 2000 });

  it("the base's bounds are those a generate request at the base settings sends", () => {
    const s = { ...settings(), mapWidthKm: 6000, climateBand: 'polar' as const, temperatureOffsetC: -4 };
    const atBase = { ...s, mapWidthKm: CONTINENTS_BASE_WIDTH_KM, climateBand: 'temperate' as const, temperatureOffsetC: 0 };
    expect(baseParamsOf(generateRequestFor(s).params)).toEqual(generateRequestFor(atBase).params);
  });

  it('a non-continents template at its automatic width is a pure base build with no rescale stage', () => {
    const { stages, calls } = counting();
    const pangeaWidth = getDefaultMapWidthKmForTemplate('pangea');
    const req = generateRequestFor({ ...settings(), template: 'pangea', mapWidthKm: pangeaWidth });
    const built = stages.build(SEED, req.params, { stageTransport: true });
    expect(built.unfinished).toBe(true);
    expect(calls).toEqual({ generate: 1, staged: 1, rescale: 0, climate: 0 });
  });

  it('a request copied as the worker receives it, its keys in any order, finds the same stages', () => {
    const { stages, calls, reset } = counting();
    const { params } = generateRequestFor({ ...settings(), mapWidthKm: 6000, climateBand: 'polar' as const });
    stages.build(SEED, params);
    reset();
    const reordered = Object.fromEntries(Object.entries(structuredClone(params)).reverse()) as GenerateParams;
    reordered.transportTech = Object.fromEntries(
      Object.entries(params.transportTech!).reverse(),
    ) as GenerateParams['transportTech'];
    expect(stages.build(SEED, reordered).resumedFrom).toBe('climate');
    expect(calls).toEqual({ generate: 0, staged: 0, rescale: 0, climate: 0 });
  });
});
