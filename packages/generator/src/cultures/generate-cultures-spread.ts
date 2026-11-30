// `generateCulturesSpread`, `recomputeCultures`.
import { detExp } from '../det-math.js';
import { generateLanguagesSpread, recomputeLanguages } from '../languages.js';
import { buildSettlementGraph } from '../settlement-graph.js';
import { synthesizeSettlementOntologies } from '../settlement-ontology.js';
import { generateCultures } from './generate-cultures.js';
import { projectCulturesToCells } from './project-cultures-to-cells.js';
import {
  hasAdjacentOceanCell,
  normalizeCultureWeights,
  resolveSettlementArchitecture,
  RULING_ENCLAVE_WEIGHT,
  SUBSTRATE_URBAN_MULT,
} from './resolve-settlement-architecture.js';
import { type Culture, isLivingCulture, type Polity, type WorldState } from '@fantasy-maps/core';

/**
 * Phase B (Stage 5): Computes Phase 1 pre-industrial `Settlement.cultureShares`, projects living
 * culture shares onto `WorldCells`, and resolves `Settlement.architecture` palimpsests.
 */
export function generateCulturesSpread(state: WorldState): void {
  const { settlements, polities, cultures, cells } = state;
  if (cultures.length === 0) {
    projectCulturesToCells(state);
    return;
  }

  const cultureById = new Map<number, Culture>(cultures.map((c) => [c.id, c]));
  const polityById = new Map<number, Polity>(polities.map((p) => [p.id, p]));
  const livingIds = new Set<number>(cultures.filter(isLivingCulture).map((c) => c.id));
  if (livingIds.size === 0) {
    for (const c of cultures) livingIds.add(c.id);
  }
  const firstLivingId = livingIds.values().next().value as number;

  if (settlements.length === 0) {
    projectCulturesToCells(state);
    return;
  }

  const graph = buildSettlementGraph(state, false);
  const sCount = settlements.length;
  const baseLivingCid = new Uint16Array(sCount);
  const isHarbor = new Uint8Array(sCount);

  for (let i = 0; i < sCount; i++) {
    const s = settlements[i]!;
    const cellCid =
      s.cellId >= 0 && s.cellId < cells.cultureId.length ? cells.cultureId[s.cellId]! : 0;
    baseLivingCid[i] = livingIds.has(s.cultureId)
      ? s.cultureId
      : livingIds.has(cellCid)
        ? cellCid
        : firstLivingId;
    isHarbor[i] = hasAdjacentOceanCell(state, s) ? 1 : 0;
  }

  for (let i = 0; i < sCount; i++) {
    const s = settlements[i]!;
    if (s.pinned && Object.keys(s.cultureShares ?? {}).length > 0) {
      if (!s.architecture) {
        s.architecture = resolveSettlementArchitecture(state, s, polityById, cultureById);
      }
      continue;
    }

    const baseCid = baseLivingCid[i]!;
    const weights = new Map<number, number>([[baseCid, 1.0]]);
    const addWeight = (cid: number, delta: number): void => {
      if (delta <= 0 || !livingIds.has(cid)) return;
      weights.set(cid, (weights.get(cid) ?? 0) + delta);
    };

    // 1. Elite dominance / ruling superstrate enclave
    const polity = polityById.get(s.polityId);
    if (polity && livingIds.has(polity.dominantCultureId) && polity.dominantCultureId !== baseCid) {
      addWeight(polity.dominantCultureId, RULING_ENCLAVE_WEIGHT[s.administrativeTier]);
    }

    // 2. Surviving living substrate urban community
    const subCid =
      s.cellId >= 0 && s.cellId < cells.substrateCultureId.length
        ? cells.substrateCultureId[s.cellId]!
        : 0;
    const subStr =
      s.cellId >= 0 && s.cellId < cells.substrateStrength.length
        ? cells.substrateStrength[s.cellId]! / 255
        : 0;
    if (subCid > 0 && subCid !== baseCid && livingIds.has(subCid) && subStr >= 0.35) {
      addWeight(subCid, subStr * SUBSTRATE_URBAN_MULT[s.administrativeTier]);
    }

    // 3. Trade-partner, port & cross-border minorities (1-hop + attenuated 2-hop for major ports/capitals)
    const edges = graph.adj[i] ?? [];
    const seenTwoHop = new Set<number>([i]);
    for (const edge of edges) {
      seenTwoHop.add(edge.toIdx);
      const nb = settlements[edge.toIdx]!;
      const nbCid = baseLivingCid[edge.toIdx]!;
      if (nbCid === baseCid || !livingIds.has(nbCid)) continue;

      const tradeFactor = Math.min(1, Math.max(0, edge.trade));
      const rawContact =
        detExp(-edge.baseCost / 440) *
        (0.35 + 0.65 * tradeFactor) *
        Math.sqrt(Math.max(100, nb.population) / Math.max(600, s.population));
      let contact = Math.min(0.38, Math.max(0, rawContact));
      if (edge.medium === 'sea' || edge.medium === 'river' || isHarbor[i] === 1) {
        contact *= 1.4;
      }
      if (nb.polityId !== s.polityId) {
        contact *= 1.3;
      }
      addWeight(nbCid, contact * 0.36);
    }

    const allowTwoHop =
      isHarbor[i] === 1 || s.population >= 10_000 || s.administrativeTier === 'capital';
    if (allowTwoHop) {
      for (const e1 of edges) {
        const midEdges = graph.adj[e1.toIdx] ?? [];
        for (const e2 of midEdges) {
          if (seenTwoHop.has(e2.toIdx)) continue;
          seenTwoHop.add(e2.toIdx);
          const nb2 = settlements[e2.toIdx]!;
          const nb2Cid = baseLivingCid[e2.toIdx]!;
          if (nb2Cid === baseCid || !livingIds.has(nb2Cid)) continue;
          const totalCost = e1.baseCost + e2.baseCost;
          const tradeFactor = Math.min(1, Math.max(0, Math.min(e1.trade, e2.trade)));
          const rawContact =
            detExp(-totalCost / 440) *
            (0.35 + 0.65 * tradeFactor) *
            Math.sqrt(Math.max(100, nb2.population) / Math.max(600, s.population));
          let contact = Math.min(0.38, Math.max(0, rawContact)) * 0.35;
          if (e1.medium === 'sea' || e2.medium === 'sea') contact *= 1.3;
          addWeight(nb2Cid, contact * 0.36);
        }
      }
    }

    const normalized = normalizeCultureWeights(weights, baseCid);
    s.cultureShares = normalized;

    let topCid = baseCid;
    let topShare = -1;
    for (const [k, v] of Object.entries(normalized)) {
      const cid = Number(k);
      if (v > topShare || (v === topShare && cid < topCid)) {
        topShare = v;
        topCid = cid;
      }
    }
    s.cultureId = topCid;
  }

  projectCulturesToCells(state);

  for (const s of settlements) {
    if (s.pinned && s.architecture) continue;
    s.architecture = resolveSettlementArchitecture(state, s, polityById, cultureById);
  }
}

/**
 * Selectively recomputes `Settlement.cultureShares`, `Settlement.architecture`, and cell CSR
 * projections from existing `state.cultures` while preserving pinned cultures, pinned settlements,
 * and `PIN_CULTURE` cells. Pass `{ cascade: true }` to also refresh languages & settlement ontology.
 */
export function recomputeCultures(
  state: WorldState,
  options: { cascade?: boolean } = {},
): void {
  if (state.cultures.length === 0) {
    generateCultures(state);
  }
  generateCulturesSpread(state);
  for (const s of state.settlements) {
    if (!s.pinned) {
      s.realizedGeometry = null;
    }
  }
  if (options.cascade) {
    if (state.languages.length > 0) {
      recomputeLanguages(state);
    } else {
      generateLanguagesSpread(state);
    }
    synthesizeSettlementOntologies(state);
  }
}
