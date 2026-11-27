// Time budget from the religions design: generating religions on a full 32,000-cell world under
// 30 ms. A report, not a test (`pnpm bench`): on a shared machine the clock measures the machine's
// load as much as the code (owner, 2026-11-27).
import { bench, describe } from 'vitest';
import { generateReligions } from '../src/index.js';
import { makeMacroPreReligionWorld } from './helpers/religion-worlds.js';

const state = makeMacroPreReligionWorld(2026, 32_000);

describe('religions', () => {
  bench('32,000-cell world (budget 30 ms)', () => {
    state.religions = [];
    generateReligions(state);
  });
});
