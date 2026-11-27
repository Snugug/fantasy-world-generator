export type TectonicCrustKind = 'continental' | 'oceanic';

export type TectonicBoundaryKind =
  | 'convergent-collision'
  | 'convergent-subduction'
  | 'divergent-ridge'
  | 'divergent-rift'
  | 'transform';

export type VolcanoKind = 'stratovolcano' | 'shield' | 'caldera' | 'rift-fissure';
export type VolcanoActivity = 'active' | 'dormant';
export type VolcanoTectonicSetting = 'subduction-arc' | 'island-arc' | 'rift' | 'hotspot';

export type SeismicHazardLevel = 'minimal' | 'moderate' | 'high' | 'severe';

/**
 * Lean plate metadata stored on tectonic worlds (engine state driving continents,
 * boundaries, volcanoes, and seismic hazard — no map fill color or label overlay).
 */
export interface TectonicPlate {
  id: number;
  name: string;
  crustKind: TectonicCrustKind;
  /** Canonical unit-scale drift vector in sheet coordinates. */
  velocityX: number;
  velocityY: number;
  /** Share of visible mesh cells belonging to this plate (0..1). */
  cellFraction: number;
}

export interface TectonicBoundary {
  id: number;
  plateAId: number;
  plateBId: number;
  kind: TectonicBoundaryKind;
  /** Normalized tectonic interaction intensity (0..1). */
  intensity: number;
  /** For subduction boundaries, the overriding plate ID; otherwise null. */
  overridingPlateId: number | null;
  /** Smoothed polyline in interleaved [lon0, lat0, lon1, lat1, ...]. */
  coordinates: Float32Array;
}

export interface Volcano {
  id: number;
  name: string;
  kind: VolcanoKind;
  activity: VolcanoActivity;
  tectonicSetting: VolcanoTectonicSetting;
  cellId: number;
  lon: number;
  lat: number;
  elevationMeters: number;
  plateId: number;
}

export function classifySeismicHazard(hazard0to255: number): SeismicHazardLevel {
  if (hazard0to255 >= 190) return 'severe';
  if (hazard0to255 >= 125) return 'high';
  if (hazard0to255 >= 65) return 'moderate';
  return 'minimal';
}
