// `pickCanvasInspectableSettlement`, `BiomeGuideEntry`, `styleUsesTimeUniform`, `getVisibleTravelModes`, `kmhToDisplay`, `displayToKmh` and what goes with them.
import { projectLonLatToScreen, type ScreenCameraSnapshot } from './cartographic-overlays.js';
import { type DistanceUnit, formatSlugLabel } from './compute-scale-bar.js';
import {
  type Biome,
  BIOMES,
  type Language,
  type Polity,
  type Religion,
  type Settlement,
  type TransportTechParams,
  TRAVEL_MODES,
  type TravelMode,
} from '@fantasy-maps/core';
import type { MapStyleSpec } from '@fantasy-maps/renderer';

/** A screen rectangle in canvas pixels, such as a panel laid over the map. */
export interface ScreenRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** How far outside a panel a place must be drawn for a click on it to reach the map. */
const PANEL_CLEARANCE_PX = 24;

/**
 * The settlement, capitals first, drawn where a click reaches the map: right of the side panel
 * (`safeLeftPx`), clear of the screen edges and of every panel in `panels`.
 */
export function pickCanvasInspectableSettlement(
  settlements: readonly Settlement[],
  camera: ScreenCameraSnapshot,
  safeLeftPx: number = 360,
  panels: readonly ScreenRect[] = [],
): Settlement | null {
  if (settlements.length === 0) return null;
  const isUnobstructed = (s: Settlement): boolean => {
    const [sx, sy] = projectLonLatToScreen(s.lon, s.lat, camera);
    const underPanel = panels.some(
      (p) =>
        sx >= p.left - PANEL_CLEARANCE_PX &&
        sx <= p.right + PANEL_CLEARANCE_PX &&
        sy >= p.top - PANEL_CLEARANCE_PX &&
        sy <= p.bottom + PANEL_CLEARANCE_PX,
    );
    return (
      !underPanel &&
      sx >= safeLeftPx &&
      sx <= camera.widthPx - 32 &&
      sy >= 24 &&
      sy <= camera.heightPx - 60
    );
  };
  const capitals = settlements.filter((s) => s.administrativeTier === 'capital');
  return (
    capitals.find(isUnobstructed) ??
    settlements.find(isUnobstructed) ??
    capitals[0] ??
    settlements[0] ??
    null
  );
}

const TIME_UNIFORM_RE = /\bu_time\b/;

export interface BiomeGuideEntry {
  id: Biome;
  label: string;
  swatchHex: string;
  description: string;
}

const BIOME_METADATA: Record<Biome, { swatchHex: string; description: string }> = {
  ocean: {
    swatchHex: '#4971a5',
    description:
      'Open marine waters shaped by continental shelves, deep basins, and wind-driven currents.',
  },
  lake: {
    swatchHex: '#5b88bb',
    description:
      'Inland freshwater or endorheic salt basins fed by surrounding upland watersheds.',
  },
  ice: {
    swatchHex: '#e8f1f6',
    description:
      'Permanent glaciers and polar ice caps locked in year-round sub-zero temperatures.',
  },
  tundra: {
    swatchHex: '#bbc1ac',
    description:
      'Treeless subpolar plains of mosses, sedges, and dwarf shrubs underlain by permafrost.',
  },
  'boreal-forest': {
    swatchHex: '#558165',
    description:
      'Cold high-latitude taiga of spruce, fir, and pine adapted to long snowy winters.',
  },
  'temperate-rainforest': {
    swatchHex: '#447e62',
    description:
      'Cool, mist-shrouded coastal conifer and broadleaf forests drenched by heavy onshore rain.',
  },
  'temperate-deciduous-forest': {
    swatchHex: '#74a26b',
    description:
      'Mid-latitude broadleaf woodlands of oak, beech, and maple with four distinct seasons.',
  },
  'temperate-grassland': {
    swatchHex: '#b6cb88',
    description:
      'Fertile continental prairies and steppes where seasonal moisture favors grasses over trees.',
  },
  'mediterranean-scrub': {
    swatchHex: '#c3b981',
    description:
      'Sunlit coastal chaparral and olive-oak woodlands adapted to mild wet winters and dry summers.',
  },
  desert: {
    swatchHex: '#e7d5a2',
    description:
      'Arid rain-shadow basins and subtropical ergs where evaporation far exceeds scarce rainfall.',
  },
  savanna: {
    swatchHex: '#d1c380',
    description:
      'Warm tropical grasslands dotted with drought-hardy trees across alternating wet and dry seasons.',
  },
  'tropical-seasonal-forest': {
    swatchHex: '#5d985d',
    description:
      'Monsoon woodlands whose canopy flushes in heavy summer rains and thins through the dry season.',
  },
  'tropical-rainforest': {
    swatchHex: '#39794f',
    description:
      'Dense, multi-layered equatorial jungle sustained by year-round warmth and abundant rainfall.',
  },
  wetland: {
    swatchHex: '#5d9386',
    description:
      'Waterlogged floodplains, deltas, and marshes saturated by slow drainage and high river runoff.',
  },
  alpine: {
    swatchHex: '#b9b4ad',
    description:
      'Wind-scoured high-altitude crags and meadows rising above the mountain treeline.',
  },
};

export const BIOME_GUIDE_ENTRIES: readonly BiomeGuideEntry[] = BIOMES.map((id) => ({
  id,
  label: formatSlugLabel(id),
  swatchHex: BIOME_METADATA[id].swatchHex,
  description: BIOME_METADATA[id].description,
}));

export function styleUsesTimeUniform(style: MapStyleSpec): boolean {
  for (const layer of style.layers) {
    if (layer.visible === false) continue;
    if (layer.vertexShader && TIME_UNIFORM_RE.test(layer.vertexShader)) return true;
    if (layer.fragmentShader && TIME_UNIFORM_RE.test(layer.fragmentShader)) return true;
  }
  for (const pass of style.postProcess ?? []) {
    if (pass.enabled === false) continue;
    if (TIME_UNIFORM_RE.test(pass.fragmentShader)) return true;
  }
  return false;
}

export const TRAVEL_MODE_TRANSPORT_TECH_KEY: Partial<
  Record<TravelMode, keyof TransportTechParams>
> = {
  rail: 'rail',
  airship: 'airship',
};

export function getVisibleTravelModes(
  transportTech: TransportTechParams,
): readonly TravelMode[] {
  return TRAVEL_MODES.filter((m) => {
    const key = TRAVEL_MODE_TRANSPORT_TECH_KEY[m];
    return key === undefined || transportTech[key];
  });
}

export const TRAVEL_MODE_LABELS: Record<TravelMode, string> = {
  sea: 'Sea',
  river: 'River',
  trail: 'Trail',
  'unpaved-road': 'Unpaved',
  'paved-road': 'Paved',
  rail: 'Rail',
  airship: 'Airship',
};

export const MIN_TRAVEL_SPEED_KMH = 1;

export const MAX_TRAVEL_SPEED_KMH = 2000;

export const KM_PER_MILE = 1.609344;

export function kmhToDisplay(kmh: number, unit: DistanceUnit): number {
  const v = unit === 'imperial' ? kmh / KM_PER_MILE : kmh;
  return Math.max(1, Math.round(v));
}

export function displayToKmh(value: number, unit: DistanceUnit): number {
  return unit === 'imperial' ? value * KM_PER_MILE : value;
}

export function formatSpeedUnit(unit: DistanceUnit): 'km/h' | 'mph' {
  return unit === 'imperial' ? 'mph' : 'km/h';
}

/**
 * Parse a travel-speed draft typed in the given display unit, rounding to the
 * nearest integer speed. Returns km/h, or null when the draft is not a finite
 * number, rounds below 1, or falls outside [MIN_TRAVEL_SPEED_KMH, MAX_TRAVEL_SPEED_KMH]
 * after conversion (spec §4: invalid input reverts rather than clamping).
 */
export function parseSpeedDraft(draft: string, unit: DistanceUnit): number | null {
  const t = draft.trim();
  if (t === '') return null;
  const v = Number(t);
  if (!Number.isFinite(v)) return null;
  const rounded = Math.round(v);
  if (rounded < 1) return null;
  const kmh = displayToKmh(rounded, unit);
  return kmh >= MIN_TRAVEL_SPEED_KMH && kmh <= MAX_TRAVEL_SPEED_KMH ? kmh : null;
}

export function parseCountDraft(draft: string, min: number, max: number): number | null {
  const t = draft.trim();
  if (!/^\d+$/.test(t)) return null;
  const n = Number(t);
  return n >= min && n <= max ? n : null;
}

/**
 * Formats purely in-world secondary metadata for a language: classical/extinct status and dialect
 * lineage (e.g. "Dialect of Tirilmic", "Classical"). Never leaks Earth-coded sound preset labels.
 */
export function formatLanguageMeta(
  lang: Language,
  allLanguages: readonly Language[],
): string {
  const parts: string[] = [];
  if (lang.status === 'liturgical') {
    parts.push('Classical');
  } else if (lang.status === 'extinct') {
    parts.push('Extinct');
  }
  if (lang.kind === 'dialect') {
    const parent =
      lang.parentLanguageId != null
        ? allLanguages.find((l) => l.id === lang.parentLanguageId)
        : undefined;
    parts.push(parent ? `Dialect of ${parent.name}` : 'Dialect');
  }
  return parts.join(' · ');
}

/**
 * Computes the population-weighted dominant living spoken language across a polity's settlements
 * for display when a polity has no de jure official language (`officialLanguageIds` is empty).
 */
export function resolveDeFactoPolityLanguage(
  polity: Polity,
  settlements: readonly Settlement[],
  languages: readonly Language[],
): Language | null {
  const livingById = new Map<number, Language>();
  for (const l of languages) {
    if (l.status === 'living') livingById.set(l.id, l);
  }
  if (livingById.size === 0) return null;

  const totals = new Map<number, number>();
  for (const s of settlements) {
    if (s.polityId !== polity.id || !s.languageShares) continue;
    const pop = Math.max(1, s.population);
    for (const [key, share] of Object.entries(s.languageShares)) {
      if (!(share > 0)) continue;
      const lid = Number(key);
      if (!livingById.has(lid)) continue;
      totals.set(lid, (totals.get(lid) ?? 0) + pop * share);
    }
  }

  let bestId = -1;
  let bestScore = -1;
  for (const [lid, score] of totals) {
    if (score > bestScore || (score === bestScore && (bestId < 0 || lid < bestId))) {
      bestScore = score;
      bestId = lid;
    }
  }
  return bestId >= 0 ? (livingById.get(bestId) ?? null) : null;
}

export interface StreetBuildingReligion {
  label: string;
  religion: Religion | null;
}

export function matchReligionByTag(tag: string, religions: readonly Religion[]): Religion | null {
  for (const r of religions) {
    if (r.name === tag) return r;
  }
  for (const r of religions) {
    if (tag.endsWith(`(${r.name})`)) return r;
  }
  return null;
}
