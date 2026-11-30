// `ReligionEcology`, `deriveReligionEcology`, `ecologicalCompatibility`, `resolveNamebaseForCulture`, `settlementHasHarbor`, `buildNamingContext` and what goes with them.
import { resolveCultureLanguageNamebase } from '../languages.js';
import type { ReligionNamingContext } from '../naming.js';
import {
  type Biome,
  BIOMES,
  type Namebase,
  type Religion,
  RELIGION_PALETTE,
  type ReligionExclusivity,
  type ReligionForm,
  type ReligionOutreach,
  type Settlement,
  type WorldState,
} from '@fantasy-maps/core';

export type ReligionEcology =
  | 'universal'
  | 'forest'
  | 'riparian'
  | 'maritime'
  | 'highland'
  | 'arid'
  | 'tundra'
  | 'steppe';

const FOREST_RELIGION_BIOMES: ReadonlySet<Biome> = new Set<Biome>([
  'temperate-deciduous-forest',
  'temperate-rainforest',
  'boreal-forest',
  'tropical-rainforest',
  'tropical-seasonal-forest',
]);

/**
 * Classifies a religion's ecological affinity from its paradigm, tenets, sacred figures, and hearth.
 * Doctrinal faiths (`sovereign`, `communion`, `mystery`, `veneration`, generic `pantheon`) stay
 * `'universal'`, while nature- and place-bound faiths carry a concrete biome/hydrology affinity.
 */
export function deriveReligionEcology(
  r: Pick<Religion, 'form' | 'tenets' | 'deities'>,
  hearthBiome: Biome,
  hearthElev: number,
  hearthFlux: number,
  hearthHarbor: boolean,
): ReligionEcology {
  const tenets = r.tenets ?? [];
  const spheres = (r.deities ?? []).map((d) => d.sphere);
  if (r.form === 'animism') {
    if (tenets.includes('Sacred Waters') || spheres.some((s) => s.includes('Rivers'))) return 'riparian';
    if (tenets.includes('Tidal Offerings') || spheres.some((s) => s.includes('Tides'))) return 'maritime';
    if (tenets.includes('Sacred Groves') || spheres.some((s) => s.includes('Groves'))) return 'forest';
    if (tenets.includes('Highland Sanctuaries') || spheres.some((s) => s.includes('Peaks'))) return 'highland';
    if (tenets.includes('Oasis Custodianship') || spheres.some((s) => s.includes('Oases'))) return 'arid';
    if (tenets.includes('Hearth-Keeping') || spheres.some((s) => s.includes('Frost'))) return 'tundra';
    if (tenets.includes('Open-Sky Rites') || spheres.some((s) => s.includes('Sky & Thunder'))) return 'steppe';
    if (hearthFlux >= 6 || hearthBiome === 'wetland') return 'riparian';
    if (FOREST_RELIGION_BIOMES.has(hearthBiome)) return 'forest';
    if (hearthHarbor) return 'maritime';
    if (hearthElev >= 600 || hearthBiome === 'alpine') return 'highland';
    if (hearthBiome === 'desert') return 'arid';
    if (hearthBiome === 'tundra' || hearthBiome === 'ice') return 'tundra';
    if (hearthBiome === 'temperate-grassland' || hearthBiome === 'savanna') return 'steppe';
    return 'universal';
  }
  if (r.form === 'patron' || r.form === 'pantheon' || r.form === 'discipline') {
    if (tenets.includes('Tidal Offerings') || spheres.some((s) => s.includes('Tides') || s.includes('Seas'))) {
      return 'maritime';
    }
    if (tenets.includes('Highland Sanctuaries') && (hearthElev >= 600 || hearthBiome === 'alpine')) {
      return 'highland';
    }
    if (tenets.includes('Oasis Custodianship') && hearthBiome === 'desert') {
      return 'arid';
    }
  }
  return 'universal';
}

/**
 * Returns ecological compatibility `[0.16..1.12]` of a religion's ecology with a settlement's biome,
 * elevation, river flux, and coastal access. Note: riparian water-worship thrives along desert
 * river valleys (`flux >= 6`, Nile/Euphrates style) while fading in dry deserts and frozen tundra.
 */
export function ecologicalCompatibility(
  ecology: ReligionEcology,
  biome: Biome,
  elev: number,
  flux: number,
  hasHarbor: boolean,
): number {
  switch (ecology) {
    case 'universal':
      return 1.0;
    case 'riparian':
      if (flux >= 6 || biome === 'wetland') return 1.1;
      if (FOREST_RELIGION_BIOMES.has(biome) || hasHarbor) return 0.72;
      if (biome === 'desert' || biome === 'tundra' || biome === 'ice') return 0.16;
      return 0.48;
    case 'forest':
      if (FOREST_RELIGION_BIOMES.has(biome)) return 1.1;
      if (biome === 'wetland') return 0.75;
      if (biome === 'desert' || biome === 'tundra' || biome === 'ice' || biome === 'alpine') return 0.16;
      return 0.36;
    case 'maritime':
      if (hasHarbor) return 1.12;
      if (flux >= 12 || biome === 'wetland') return 0.68;
      return 0.22;
    case 'highland':
      if (elev >= 550 || biome === 'alpine') return 1.1;
      if (elev >= 300) return 0.68;
      return 0.28;
    case 'arid':
      if (biome === 'desert' || biome === 'mediterranean-scrub') return 1.1;
      if (biome === 'savanna' || biome === 'temperate-grassland') return 0.72;
      if (biome === 'tundra' || biome === 'ice' || biome === 'tropical-rainforest' || biome === 'temperate-rainforest') {
        return 0.18;
      }
      return 0.42;
    case 'tundra':
      if (biome === 'tundra' || biome === 'ice' || biome === 'boreal-forest' || biome === 'alpine') return 1.1;
      if (biome === 'temperate-deciduous-forest' || biome === 'temperate-grassland') return 0.48;
      return 0.16;
    case 'steppe':
      if (biome === 'temperate-grassland' || biome === 'savanna' || biome === 'mediterranean-scrub') return 1.1;
      if (biome === 'desert' || biome === 'tundra') return 0.55;
      if (biome === 'tropical-rainforest' || biome === 'temperate-rainforest' || biome === 'wetland' || biome === 'ice') {
        return 0.24;
      }
      return 0.5;
  }
}

export const DEFAULT_EXCLUSIVITY: Readonly<Record<ReligionForm, ReligionExclusivity>> = {
  pantheon: 'pluralist',
  sovereign: 'exclusive',
  animism: 'syncretic',
  veneration: 'pluralist',
  patron: 'exclusive',
  discipline: 'syncretic',
  communion: 'exclusive',
  mystery: 'syncretic',
};

export const DEFAULT_OUTREACH: Readonly<Record<ReligionForm, ReligionOutreach>> = {
  pantheon: 'communal',
  sovereign: 'missionary',
  animism: 'insular',
  veneration: 'insular',
  patron: 'communal',
  discipline: 'missionary',
  communion: 'missionary',
  mystery: 'communal',
};

export const EXCLUSIVITY_EXPONENT: Readonly<Record<ReligionExclusivity, number>> = {
  exclusive: 1.4,
  pluralist: 1.0,
  syncretic: 0.86,
};

export const BORDER_MULTIPLIER: Readonly<Record<ReligionOutreach, { polity: number; culture: number }>> = {
  missionary: { polity: 1.15, culture: 1.18 },
  communal: { polity: 1.45, culture: 1.65 },
  insular: { polity: 2.1, culture: 2.6 },
};

export const NON_MYSTERY_FORMS: readonly ReligionForm[] = [
  'pantheon',
  'sovereign',
  'animism',
  'veneration',
  'patron',
  'discipline',
  'communion',
];

export function resolveNamebaseForCulture(state: WorldState, cultureId: number | undefined): Namebase {
  return resolveCultureLanguageNamebase(state, cultureId);
}

export function settlementHasHarbor(state: WorldState, s: Settlement): boolean {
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

export function buildNamingContext(state: WorldState, s: Settlement): ReligionNamingContext {
  const biome = BIOMES[state.cells.biomeId[s.cellId]!] as Biome | undefined;
  const elev = state.cells.elevationMeters[s.cellId] ?? 0;
  const flux = state.cells.runoffFlux[s.cellId] ?? 0;
  return {
    biome,
    hasHarbor: settlementHasHarbor(state, s),
    hasRiver: flux >= 6 || s.physicalForm.terrainFeatures.includes('river-crossing'),
    isHighland: elev >= 600 || s.physicalForm.terrainFeatures.includes('bluffs'),
    hearthName: s.name,
  };
}

export function pickPaletteColor(usedColors: Set<string>, avoidColors: ReadonlySet<string>, startIdx: number): string {
  for (let i = 0; i < RELIGION_PALETTE.length; i++) {
    const c = RELIGION_PALETTE[(startIdx + i) % RELIGION_PALETTE.length]!;
    const low = c.toLowerCase();
    if (!usedColors.has(low) && !avoidColors.has(low)) {
      usedColors.add(low);
      return c;
    }
  }
  for (let i = 0; i < RELIGION_PALETTE.length; i++) {
    const c = RELIGION_PALETTE[(startIdx + i) % RELIGION_PALETTE.length]!;
    if (!avoidColors.has(c.toLowerCase())) {
      usedColors.add(c.toLowerCase());
      return c;
    }
  }
  return RELIGION_PALETTE[startIdx % RELIGION_PALETTE.length]!;
}
