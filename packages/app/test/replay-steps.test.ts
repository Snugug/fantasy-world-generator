import { describe, expect, it } from 'vitest';
import { generateRequestFor } from '../src/lib/persistence/recipe';
import { replaySteps } from '../src/lib/persistence/replay';
import { worldSettingsSlice, type WorldRecipe } from '../src/lib/persistence/slices/index';

const recipe = (edits: WorldRecipe['edits']): WorldRecipe => ({
  base: { ...worldSettingsSlice.value, seed: 11 },
  edits,
});

// Session persistence design: a saved world is rebuilt by replaying how it was made. Edits are
// replayed one by one, never merged, and tiles are built once, for the final world only.
describe('replaying a saved world', () => {
  it('posts the base generate, then every edit in order, unmerged', () => {
    const r = recipe([
      { type: 'rotate', quarterTurnsCw: 1 },
      { type: 'rotate', quarterTurnsCw: 1 },
      { type: 'rescale', mapWidthKm: 6000 },
      { type: 'recomputeClimate', climateBand: 'subarctic', temperatureOffsetC: 4 },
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
  });

  it('with no edits, the generate is the shown step', () => {
    const steps = replaySteps(recipe([]));
    expect(steps).toHaveLength(1);
    expect(steps[0]!.deferBuild).toBeUndefined();
  });
});
