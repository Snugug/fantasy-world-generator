// `BuildingArchetype`, `PlazaShape`, `WallShape`, `SubsurfaceFlavor`, `WaterworksFlavor`, `CityStyleProfile`.
import type { CityBuildingKind } from '@fantasy-maps/core';

export type BuildingArchetype =
  | 'courtyard-insula'
  | 'burgage-ribbon'
  | 'timber-longhouse'
  | 'slavic-izba'
  | 'mahalla-courtyard'
  | 'mudbrick-compound'
  | 'mandapa-block'
  | 'stilt-kampung'
  | 'siheyuan-ward'
  | 'ger-tent'
  | 'banco-compound'
  | 'stone-kraal'
  | 'mound-cabin'
  | 'terraced-roomblock'
  | 'calpulli-courtyard'
  | 'patio-group'
  | 'kancha-compound'
  | 'hale-pavilion'
  | 'vaulted-hall'
  | 'turf-smial'
  | 'canopy-deck'
  | 'crag-pavilion'
  | 'lotus-court'
  | 'cyclopean-monolith'
  | 'hive-hex'
  | 'flora-pod'
  | 'clockwork-gear';

export type PlazaShape = 'rect' | 'square' | 'circle' | 'octagon' | 'trapezoid' | 'oval';

export type WallShape = 'octagon' | 'organic' | 'semicircle' | 'rect' | 'concentric-circle' | 'polygon';

export type SubsurfaceFlavor = 'none' | 'kiva' | 'delve' | 'burrow' | 'brood' | 'conduit';

export type WaterworksFlavor =
  | 'none'
  | 'aqueduct'
  | 'moat'
  | 'baray'
  | 'stepwell'
  | 'chinampa'
  | 'aguada'
  | 'tidal'
  | 'sap'
  | 'millpond';

export interface CityStyleProfile {
  archetype: BuildingArchetype;
  buildingKind: CityBuildingKind;
  blockSizeM: number;
  arterialWidthM: number;
  secondaryWidthM: number;
  alleyWidthM: number;
  bldgMinW: number;
  bldgMaxW: number;
  bldgMinD: number;
  bldgMaxD: number;
  courtyardProb: number;
  densityFactor: number;
  jitter: number;
  plazaShape: PlazaShape;
  wallShape: WallShape;
  subsurfaceFlavor: SubsurfaceFlavor;
  waterworksFlavor: WaterworksFlavor;
  emitUrbanPad: boolean;
}
