import { describe, expect, it } from 'vitest';
import { generateRequestFor } from '../src/lib/persistence/recipe';
import { replaySteps } from '../src/lib/persistence/replay';
import { worldSettingsSlice, type WorldRecipe } from '../src/lib/persistence/slices/index';

const recipe = (edits: WorldRecipe['edits']): WorldRecipe => ({
  base: { ...worldSettingsSlice.value, seed: 11 },
  edits,
});

describe('replaySteps', () => {
  it('posts the base generate, then every edit in order, unmerged', () => {
    const r = recipe([
      { type: 'rotate', quarterTurnsCw: 1 },
      { type: 'rotate', quarterTurnsCw: 1 },
      { type: 'rescale', mapWidthKm: 6000 },
      { type: 'recomputeClimate', climateBand: 'arid', temperatureOffsetC: 4 },
    ]);
    const steps = replaySteps(r);
    expect(steps.map(({ deferBuild: _d, ...s }) => s)).toEqual([
      generateRequestFor(r.base),
      ...r.edits,
    ]);
  });

  it('defers the tile/index build on every step except the last', () => {
    const steps = replaySteps(
      recipe([
        { type: 'rotate', quarterTurnsCw: 1 },
        { type: 'rescale', mapWidthKm: 6000 },
        { type: 'rotate', quarterTurnsCw: 1 },
      ]),
    );
    expect(steps.map((s) => s.deferBuild === true)).toEqual([true, true, true, false]);
    expect('deferBuild' in steps[3]!).toBe(false);
  });

  it('builds the world exactly once for any edit count', () => {
    for (const n of [1, 2, 9, 64]) {
      const edits = Array.from({ length: n }, () => ({ type: 'rotate', quarterTurnsCw: 1 }) as const);
      const builds = replaySteps(recipe(edits)).filter((s) => !s.deferBuild);
      expect(builds).toHaveLength(1);
    }
  });

  it('with no edits, the generate is the shown step', () => {
    const steps = replaySteps(recipe([]));
    expect(steps).toHaveLength(1);
    expect(steps[0]!.deferBuild).toBeUndefined();
  });
});
