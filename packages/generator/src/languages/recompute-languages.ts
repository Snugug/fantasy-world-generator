// `recomputeLanguages`.
import { buildSettlementGraph } from '../settlement-graph.js';
import { assignLiturgicalLanguages, assignOfficialLanguages } from './assign-official-languages.js';
import { computeSpokenLanguageShares } from './compute-spoken-language-shares.js';
import { projectLanguagesToCells } from './project-languages-to-cells.js';
import { seedLanguages } from './seed-languages.js';
import { createPrng, deriveSeed, type WorldState } from '@fantasy-maps/core';

/**
 * Selectively recomputes liturgical languages, official languages, spoken settlement shares, and
 * cell projections from the current `state.languages` while preserving pinned entities and cells.
 * Re-seeds languages if `state.languages` is empty.
 */
export function recomputeLanguages(state: WorldState): void {
  if (state.languages.length === 0) {
    seedLanguages(state);
  }
  if (state.languages.length === 0) {
    projectLanguagesToCells(state);
    return;
  }
  const rng = createPrng(deriveSeed(state.meta.worldSeed, 'stage:languages:recompute'));
  const graph = buildSettlementGraph(state, false);
  assignLiturgicalLanguages(state);
  assignOfficialLanguages(state, rng);
  computeSpokenLanguageShares(state, graph);
  projectLanguagesToCells(state);
}
