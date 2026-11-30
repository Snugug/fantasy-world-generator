// `hasAdjacentOceanCell`, `normalizeCultureWeights`, `resolveSettlementArchitecture`, `RULING_ENCLAVE_WEIGHT`, `SUBSTRATE_URBAN_MULT`, `TIER_SURVIVAL_BONUS`.
import { adaptStyleToCellBiome } from './is-style-biomically-plausible.js';
import {
  type ArchitecturalStyle,
  type Culture,
  DEFAULT_WORLD_TONE,
  getStylesForTone,
  type Polity,
  resolveSettlementScaleBand,
  type Settlement,
  type SettlementArchitecture,
  type WorldState,
} from '@fantasy-maps/core';

// ─── Phase B (Stage 5): Multi-Cultural Settlement Shares, Cell Projection & Palimpsest ───

export const RULING_ENCLAVE_WEIGHT: Readonly<Record<Settlement['administrativeTier'], number>> = {
  capital: 0.36,
  provincial: 0.24,
  municipal: 0.14,
  none: 0.05,
};

export const SUBSTRATE_URBAN_MULT: Readonly<Record<Settlement['administrativeTier'], number>> = {
  capital: 0.55,
  provincial: 0.45,
  municipal: 0.35,
  none: 0.25,
};

const TIER_SURVIVAL_BONUS: Readonly<Record<Settlement['administrativeTier'], number>> = {
  capital: 0.25,
  provincial: 0.16,
  municipal: 0.08,
  none: -0.1,
};

export function hasAdjacentOceanCell(state: WorldState, s: Settlement): boolean {
  if (s.physicalForm.terrainFeatures.includes('harbor')) return true;
  const { mesh, cells } = state;
  const c = s.cellId;
  if (c < 0 || c >= mesh.cellCount) return false;
  const start = mesh.cellNeighborOffsets[c]!;
  const end = mesh.cellNeighborOffsets[c + 1]!;
  for (let i = start; i < end; i++) {
    if (cells.waterbodyId[mesh.cellNeighborIds[i]!] === 0) return true;
  }
  return false;
}

export function normalizeCultureWeights(weights: ReadonlyMap<number, number>, fallbackId: number): Record<number, number> {
  let total = 0;
  for (const v of weights.values()) {
    if (v > 0 && Number.isFinite(v)) total += v;
  }
  if (total <= 0) return { [fallbackId]: 1 };

  const entries = Array.from(weights.entries())
    .filter(([, v]) => v > 0 && Number.isFinite(v))
    .map(([id, v]) => ({ id, share: v / total }))
    .sort((a, b) => b.share - a.share || a.id - b.id);

  const kept = entries.filter((e, idx) => idx === 0 || e.share >= 0.04);
  const keptSum = kept.reduce((acc, e) => acc + e.share, 0) || 1;
  const rounded = kept.map((e) => ({
    id: e.id,
    share: Math.round((e.share / keptSum) * 10000) / 10000,
  }));
  const roundedSum = rounded.reduce((acc, e) => acc + e.share, 0);
  const diff = Math.round((1 - roundedSum) * 10000) / 10000;
  if (rounded.length > 0 && diff !== 0) {
    rounded[0]!.share = Math.max(0.0001, Math.round((rounded[0]!.share + diff) * 10000) / 10000);
  }
  const out: Record<number, number> = {};
  for (const e of rounded) {
    out[e.id] = e.share;
  }
  return out;
}

/**
 * Resolves a settlement's `SettlementArchitecture` palimpsest from its living culture, ruling polity,
 * contiguous cell substrate gradient, and multi-cultural shares.
 */
export function resolveSettlementArchitecture(
  state: WorldState,
  s: Settlement,
  polityById: ReadonlyMap<number, Polity>,
  cultureById: ReadonlyMap<number, Culture>,
): SettlementArchitecture {
  const stylePool = getStylesForTone(state.meta.params.worldTone ?? DEFAULT_WORLD_TONE);
  const adapt = (st: ArchitecturalStyle): ArchitecturalStyle =>
    adaptStyleToCellBiome(st, state, s.cellId, stylePool);

  const livingCulture = cultureById.get(s.cultureId);
  const livingStyle: ArchitecturalStyle = adapt(
    livingCulture?.architecturalStyle ?? 'medieval-european',
  );
  const scaleBand = resolveSettlementScaleBand(s.population, s.administrativeTier);
  const polity = polityById.get(s.polityId);
  const rulerCulture = polity ? cultureById.get(polity.dominantCultureId) : undefined;
  const rulerStyle = rulerCulture ? adapt(rulerCulture.architecturalStyle) : undefined;

  const subCid =
    s.cellId >= 0 && s.cellId < state.cells.substrateCultureId.length
      ? state.cells.substrateCultureId[s.cellId]!
      : 0;
  const subStr =
    s.cellId >= 0 && s.cellId < state.cells.substrateStrength.length
      ? state.cells.substrateStrength[s.cellId]! / 255
      : 0;
  const subCulture = subCid > 0 ? cultureById.get(subCid) : undefined;
  const subStyle = subCulture ? adapt(subCulture.architecturalStyle) : undefined;
  const survivalScore = subStr + TIER_SURVIVAL_BONUS[s.administrativeTier];

  // 1. Reoccupied Ruin (extinct precursor heartland/mid-ring)
  if (
    subCulture &&
    subStyle &&
    subCulture.status === 'extinct' &&
    subStr >= 0.42 &&
    survivalScore >= 0.45 &&
    subStyle !== livingStyle
  ) {
    return {
      primaryStyle: livingStyle,
      substrateStyle: subStyle,
      substrateCultureId: subCulture.id,
      layeringMode: 'reoccupied-ruin',
    };
  }

  // 2. Dual City (ruling superstrate minority in an urban seat over majority conquered civilian town)
  if (
    rulerCulture &&
    rulerStyle &&
    rulerCulture.id !== s.cultureId &&
    rulerStyle !== livingStyle &&
    (scaleBand === 'city' ||
      scaleBand === 'metropolis' ||
      s.administrativeTier === 'capital' ||
      s.administrativeTier === 'provincial')
  ) {
    const rulerShare = s.cultureShares?.[rulerCulture.id] ?? 0;
    if (rulerShare >= 0.08 && rulerShare <= 0.48) {
      return {
        primaryStyle: rulerStyle,
        substrateStyle: livingStyle,
        substrateCultureId: s.cultureId,
        layeringMode: 'dual-city',
      };
    }
  }

  // 3. Conquest Overlay (conquered/subsumed urban core with strong substrate survival)
  if (
    subCulture &&
    subStyle &&
    subCulture.status !== 'extinct' &&
    subStr >= 0.5 &&
    survivalScore >= 0.56 &&
    subStyle !== livingStyle
  ) {
    return {
      primaryStyle: livingStyle,
      substrateStyle: subStyle,
      substrateCultureId: subCulture.id,
      layeringMode: 'conquest-overlay',
    };
  }

  // 4. Syncretic (strong cross-sphere minority >= 22% OR moderate substrate on non-village)
  const sortedShares = Object.entries(s.cultureShares ?? {})
    .map(([k, v]) => [Number(k), v] as const)
    .filter(([cid]) => cid !== s.cultureId)
    .sort((a, b) => b[1] - a[1] || a[0] - b[0]);
  for (const [minCid, share] of sortedShares) {
    if (share < 0.22) break;
    const minCult = cultureById.get(minCid);
    if (minCult) {
      const minStyle = adapt(minCult.architecturalStyle);
      if (minStyle !== livingStyle) {
        return {
          primaryStyle: livingStyle,
          substrateStyle: minStyle,
          substrateCultureId: minCult.id,
          layeringMode: 'syncretic',
        };
      }
    }
  }
  if (
    subCulture &&
    subStyle &&
    subStr >= 0.35 &&
    subStr < 0.5 &&
    scaleBand !== 'village' &&
    subStyle !== livingStyle
  ) {
    return {
      primaryStyle: livingStyle,
      substrateStyle: subStyle,
      substrateCultureId: subCulture.id,
      layeringMode: 'syncretic',
    };
  }

  // 5. Native
  return {
    primaryStyle: livingStyle,
    layeringMode: 'native',
  };
}
