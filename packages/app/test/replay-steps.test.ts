import { describe, expect, it } from 'vitest';
import { generateRequestFor } from '../src/lib/persistence/recipe';
import { replaySteps } from '../src/lib/persistence/replay';
import { worldSettingsSlice } from '../src/lib/persistence/slices/index';

// Identical settings → identical world (owner 2026-11-27): a saved world is rebuilt from its
// settings alone, and its tiles are built for the shown world.
describe('replaying a saved world', () => {
  it('replay is one generate of the final settings', () => {
    const settings = { ...worldSettingsSlice.value, seed: 11, mapWidthKm: 6000, climateBand: 'subarctic' as const };
    expect(replaySteps({ base: settings, edits: [] })).toEqual([generateRequestFor(settings)]);
  });
});
