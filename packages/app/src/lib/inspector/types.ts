// Shared view-model types and palette constants for the map inspector.
import type { Biome, Culture, Language, Religion, WealthStratum } from '@fantasy-maps/core';
import type { NaturalLandmarkKind, TerritoryGeographySummary } from '../../worker/protocol.js';

/**
 * Exact hex swatches matching `biomeColor()` in `packages/renderer/src/default-shaders.ts`.
 */
export const BIOME_SWATCH_HEX: Record<Biome, string> = {
  ocean: '#4971a4',
  lake: '#5b88bb',
  ice: '#e8f1f6',
  tundra: '#bbc0ac',
  'boreal-forest': '#558165',
  'temperate-rainforest': '#447e62',
  'temperate-deciduous-forest': '#74a26b',
  'temperate-grassland': '#b6cb88',
  'mediterranean-scrub': '#c3b981',
  desert: '#e7d5a2',
  savanna: '#d1c380',
  'tropical-seasonal-forest': '#5d985d',
  'tropical-rainforest': '#39794f',
  wetland: '#5d9386',
  alpine: '#b9b4ad',
};

export type TerritoryKind = 'realm' | 'province' | 'municipality';

export interface BreadcrumbItem {
  id: string;
  label: string;
  target:
    | { kind: TerritoryKind; id: number }
    | { kind: 'settlement'; settlementId: number }
    | { kind: 'ward'; settlementId: number; wardId: string };
}

export const STRATA_ORDER: ReadonlyArray<{ id: WealthStratum; label: string }> = [
  { id: 'elite', label: 'Elite' },
  { id: 'affluent', label: 'Well-off' },
  { id: 'modest', label: 'Modest' },
  { id: 'poor', label: 'Poor' },
  { id: 'destitute', label: 'Destitute' },
];

export type TerritoryLandmark =
  | {
      kind: 'institution';
      settlementId: number;
      institutionId: string;
      label: string;
      settlementName: string;
    }
  | {
      kind: 'volcano';
      volcanoId: number;
      label: string;
      activity: 'active' | 'dormant';
      sacred?: boolean;
    }
  | {
      kind: 'natural';
      landmarkId: string;
      naturalKind: NaturalLandmarkKind;
      label: string;
      sacred?: boolean;
    };

export interface TerritoryViewModel {
  kind: TerritoryKind;
  id: number;
  name: string;
  breadcrumbs: BreadcrumbItem[];
  seat: { id: number; name: string; role: 'Capital' | 'Provincial seat' | 'Municipal seat' } | null;
  population: number;
  settlementCount: number;
  subdivisionCount: number | null;
  subdivisionLabel: 'Provinces' | 'Municipalities' | null;
  primaryLanguage: Language | null;
  primaryLanguageDeFacto: boolean;
  primaryReligion: Religion | null;
  dominantCulture: Culture | null;
  wealthSummary: string;
  wealthShares: Record<WealthStratum, number>;
  religions: Array<{ religion: Religion; share: number }>;
  languages: Array<{ language: Language; share: number }>;
  cultures: Array<{ culture: Culture; share: number }>;
  biomes: Array<{ biome: Biome; label: string; colorHex: string; share: number }>;
  majorLandmarks: TerritoryLandmark[];
  geography: TerritoryGeographySummary | null;
}
