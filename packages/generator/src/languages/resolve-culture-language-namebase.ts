// `resolveCultureLanguageNamebase`, `resolveNamebaseById`, `buildCultureAdjacency`, `pickPaletteColor`.
import { getBuiltInNamebase } from '../namebases.js';
import { LANGUAGE_PALETTE, type Namebase, type WorldState } from '@fantasy-maps/core';

/**
 * Resolves the Namebase for a culture by traversing `Culture -> primaryLanguageId -> Language ->
 * Namebase`, falling back gracefully to `culture.namebaseId` when `state.languages` is unseeded.
 */
export function resolveCultureLanguageNamebase(
  state: WorldState,
  cultureId: number | undefined,
): Namebase {
  const culture =
    cultureId !== undefined ? state.cultures.find((c) => c.id === cultureId) : undefined;
  let nbId = culture?.namebaseId;
  if (culture && culture.primaryLanguageId > 0 && state.languages.length > 0) {
    const lang = state.languages.find((l) => l.id === culture.primaryLanguageId);
    if (lang?.namebaseId) {
      nbId = lang.namebaseId;
    }
  }
  if (nbId) {
    const fromState = state.namebases.find((nb) => nb.id === nbId);
    if (fromState) return fromState;
    try {
      return getBuiltInNamebase(nbId);
    } catch {
      // fall through
    }
  }
  return state.namebases[0] ?? getBuiltInNamebase('medieval-romance');
}

export function resolveNamebaseById(state: WorldState, namebaseId: string): Namebase {
  const match = state.namebases.find((nb) => nb.id === namebaseId);
  if (match) return match;
  try {
    return getBuiltInNamebase(namebaseId);
  } catch {
    return state.namebases[0] ?? getBuiltInNamebase('medieval-romance');
  }
}

export function buildCultureAdjacency(state: WorldState): Map<number, Set<number>> {
  const { mesh, cells } = state;
  const adj = new Map<number, Set<number>>();
  const n = mesh.cellCount;
  for (let c = 0; c < n; c++) {
    const cid = cells.cultureId[c]!;
    if (cid <= 0) continue;
    let set = adj.get(cid);
    if (!set) {
      set = new Set<number>();
      adj.set(cid, set);
    }
    const start = mesh.cellNeighborOffsets[c]!;
    const end = mesh.cellNeighborOffsets[c + 1]!;
    for (let i = start; i < end; i++) {
      const nbCid = cells.cultureId[mesh.cellNeighborIds[i]!]!;
      if (nbCid > 0 && nbCid !== cid) {
        set.add(nbCid);
      }
    }
  }
  return adj;
}

export function pickPaletteColor(usedCounts: Int32Array, seedOffset: number): string {
  let bestIdx = seedOffset % LANGUAGE_PALETTE.length;
  let bestCount = usedCounts[bestIdx]!;
  for (let i = 0; i < LANGUAGE_PALETTE.length; i++) {
    const idx = (seedOffset + i) % LANGUAGE_PALETTE.length;
    if (usedCounts[idx]! < bestCount) {
      bestCount = usedCounts[idx]!;
      bestIdx = idx;
    }
  }
  usedCounts[bestIdx] = usedCounts[bestIdx]! + 1;
  return LANGUAGE_PALETTE[bestIdx]!;
}
