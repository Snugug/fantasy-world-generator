import { seedLanguages } from '../languages.js';
import { generateCultureEthnonym } from '../naming.js';
import { pickPaletteColorForCulture } from './build-architectural-spheres.js';
import type { CulturesFinalSubsumed } from './final-subsumed.js';
import type { GenerateCulturesArgs } from './generate-cultures-args.js';
import type { CulturesPinnedCultures } from './pinned-cultures.js';
import { resolveNamebaseById } from './score-style-ecological-fit.js';
import { CULTURE_PALETTE } from '@fantasy-maps/core';

/** Part of `generateCultures`: `slotCounts`, `assignedColorById`, `emptySet`, `nonLivingAll`, `usedNames`, `languageNames`. */
export function culturesSlotCounts(
  args: GenerateCulturesArgs, pinnedCulturesPart: CulturesPinnedCultures, finalSubsumedPart: CulturesFinalSubsumed,
) {
  const { state } = args;
  const { cells, dryLandMask, mesh, n, nameRng } = pinnedCulturesPart;
  const { allCultures, finalExtinct, finalLiving, finalSubsumed, livingAdj, livingIdSet } = finalSubsumedPart;
  for (let c = 0; c < n; c++) {
    if (dryLandMask[c] === 0) continue;
    const cid = cells.cultureId[c]!;
    if (!livingIdSet.has(cid)) continue;
    let set = livingAdj.get(cid);
    if (!set) {
      set = new Set<number>();
      livingAdj.set(cid, set);
    }
    const s = mesh.cellNeighborOffsets[c]!;
    const e = mesh.cellNeighborOffsets[c + 1]!;
    for (let i = s; i < e; i++) {
      const nbCid = cells.cultureId[mesh.cellNeighborIds[i]!]!;
      if (nbCid !== cid && livingIdSet.has(nbCid)) set.add(nbCid);
    }
  }
  const slotCounts = new Int32Array(CULTURE_PALETTE.length);
  const assignedColorById = new Map<number, string>();
  for (const c of allCultures) {
    if (!c.pinned) continue;
    assignedColorById.set(c.id, c.colorHex.toLowerCase());
    const idx = CULTURE_PALETTE.findIndex((h) => h.toLowerCase() === c.colorHex.toLowerCase());
    if (idx >= 0) slotCounts[idx] = slotCounts[idx]! + 1;
  }
  for (let i = 0; i < finalLiving.length; i++) {
    const c = finalLiving[i]!;
    if (c.pinned) continue;
    const nbColors = new Set<string>();
    for (const nbId of livingAdj.get(c.id) ?? []) {
      const col = assignedColorById.get(nbId);
      if (col) nbColors.add(col);
    }
    c.colorHex = pickPaletteColorForCulture(nbColors, slotCounts, i);
    assignedColorById.set(c.id, c.colorHex.toLowerCase());
  }
  const emptySet = new Set<string>();
  const nonLivingAll = [...finalSubsumed, ...finalExtinct];
  for (let i = 0; i < nonLivingAll.length; i++) {
    const c = nonLivingAll[i]!;
    if (c.pinned) continue;
    c.colorHex = pickPaletteColorForCulture(emptySet, slotCounts, finalLiving.length + i);
  }
  // 6. Seed languages first (uses namebaseId/status/cultureType, never culture.name), then generate Markov ethnonyms
  state.cultures = allCultures;
  seedLanguages(state);
  const usedNames = new Set<string>(allCultures.filter((c) => c.pinned && c.name).map((c) => c.name));
  const languageNames = new Set<string>(state.languages.map((l) => l.name));
  for (const c of allCultures) {
    if (c.pinned && c.name) continue;
    const base = resolveNamebaseById(state, c.namebaseId);
    c.name = generateCultureEthnonym(base, c.cultureType, nameRng, usedNames, {
      avoidNames: languageNames,
    });
  }
}

export type CulturesSlotCounts = ReturnType<typeof culturesSlotCounts>;
