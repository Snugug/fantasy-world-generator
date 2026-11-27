// Time budgets from the city-level tile rendering design (§4.4): laying out a village under 3 ms and
// a metropolis under 15 ms. A report, not a test (`pnpm bench`): on a shared machine the clock
// measures the machine's load as much as the code (owner, 2026-11-27).
import { bench, describe } from 'vitest';
import { generateWorld, synthesizeSettlementGeometry } from '../src/index.js';
import { makeScaledTestState } from './helpers/city-test-states.js';

const baseWorld = generateWorld({ worldSeed: 2026, targetCellCount: 2500, polityCount: 5, settlementCount: 30 });
const inland = baseWorld.settlements.find((s) => !s.physicalForm.terrainFeatures.includes('harbor')) ?? baseWorld.settlements[0]!;
const village = makeScaledTestState(baseWorld, inland, 'medieval-european', 'village');
const metropolis = makeScaledTestState(baseWorld, inland, 'medieval-european', 'metropolis');

describe('laying out a city', () => {
  bench('village (budget 3 ms)', () => {
    synthesizeSettlementGeometry(village.state, village.settlement);
  }, { warmupIterations: 15 });
  bench('metropolis (budget 15 ms)', () => {
    synthesizeSettlementGeometry(metropolis.state, metropolis.settlement);
  }, { warmupIterations: 15 });
});
