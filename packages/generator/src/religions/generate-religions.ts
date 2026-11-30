// `generateReligions`, `recomputeReligions`.
import { buildSettlementGraph } from '../settlement-graph.js';
import { assignStateReligions } from './assign-state-religions.js';
import { projectReligionsToCells, runSpreadAndFinalize } from './project-religions-to-cells.js';
import { seedFoundingReligions } from './seed-founding-religions.js';
import { createPrng, deriveSeed, type WorldState } from '@fantasy-maps/core';

/**
 * Generates religions, state religions, multi-faith settlement compositions, emergent schisms &
 * syncretic branches, holy sites, pilgrimage traffic, and cell projections on Phase 1 routes.
 */
export function generateReligions(state: WorldState): void {
  if (state.settlements.length === 0) {
    state.religions = state.religions.filter((r) => r.pinned);
    projectReligionsToCells(state);
    return;
  }

  const rng = createPrng(deriveSeed(state.meta.worldSeed, 'stage:religions'));
  const graph = buildSettlementGraph(state, false);
  state.religions = seedFoundingReligions(state, graph, rng);
  assignStateReligions(state, state.religions, graph, rng);
  runSpreadAndFinalize(state, graph, true, rng);
}

/**
 * Selectively recomputes religious spread, holy sites, pilgrimage, and cell projections from the
 * current `state.religions` (and pinned polities/settlements/cells) without spawning extra faiths.
 * Falls back to full `generateReligions(state)` if `state.religions` is empty.
 */
export function recomputeReligions(state: WorldState): void {
  if (state.religions.length === 0) {
    generateReligions(state);
    return;
  }
  const rng = createPrng(deriveSeed(state.meta.worldSeed, 'stage:religions:recompute'));
  const graph = buildSettlementGraph(state, false);
  assignStateReligions(state, state.religions, graph, rng);
  runSpreadAndFinalize(state, graph, false, rng);
}
