export type {
  SeismicHazardLevel,
  TectonicBoundary,
  TectonicBoundaryKind,
  TectonicCrustKind,
  TectonicPlate,
  Volcano,
  VolcanoActivity,
  VolcanoKind,
  VolcanoTectonicSetting,
} from './generated/index.js';
import type { SeismicHazardLevel } from './generated/index.js';

export function classifySeismicHazard(hazard0to255: number): SeismicHazardLevel {
  if (hazard0to255 >= 190) return 'severe';
  if (hazard0to255 >= 125) return 'high';
  if (hazard0to255 >= 65) return 'moderate';
  return 'minimal';
}
