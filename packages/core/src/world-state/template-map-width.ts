import { DEFAULT_MAP_WIDTH_KM, type LandmassTemplate } from './compute-world-bounds.js';

/**
 * Automatic physical map width (km) for each landmass template, calibrated to the
 * cartographic scale of the geography it represents (from a 400 km coral atoll up to
 * a 9,600 km Pangea supercontinent).
 */
export const TEMPLATE_DEFAULT_MAP_WIDTH_KM: Readonly<Record<LandmassTemplate, number>> = Object.freeze({
  pangea: 9_600,
  continents: 6_400,
  continent: 6_400,
  'old-world': 2_800,
  fractious: 4_800,
  shattered: 4_000,
  mediterranean: 3_600,
  'inland-sea': 3_600,
  archipelago: 2_400,
  taklamakan: 2_200,
  peninsula: 1_800,
  isthmus: 1_800,
  'high-island': 1_000,
  'low-island': 900,
  volcano: 600,
  atoll: 400,
});

/** Returns the automatic physical map width (km) for `template`. */
export function getDefaultMapWidthKmForTemplate(template: LandmassTemplate = 'continents'): number {
  return TEMPLATE_DEFAULT_MAP_WIDTH_KM[template] ?? DEFAULT_MAP_WIDTH_KM;
}
