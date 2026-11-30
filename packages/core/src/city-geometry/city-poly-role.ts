// `CityGroundKind`, `CityWaterKind`, `CityStreetTier`, `CityBuildingKind`, `CityLandmarkPartRole`, `CityFortNodeKind` and what goes with them.
import type { InstitutionKind, InstitutionScale, TradeGood, UrbanDensity, WallMaterial, WardLandUse, WealthStratum } from '../ontology.js';

export const CITY_METER_SCALE = 4;

 // 0.25 m per quantized integer unit
export const CITY_MAX_QUANTIZED = 32767;

export const ARCHITECTURAL_LABEL_EXTRA_CHARS =
  'āēīōūĀĒĪŌŪöüäÖÜÄéáóúíÁÉÓÚÍûîêâôãñÑæÆśŚṣṢṇṆḍḌʻ’‘“”–—';

export const CITY_POLY_ROLE = {
  // Ground (0..8)
  'urban-pad': 0,
  block: 1,
  plaza: 2,
  park: 3,
  garden: 4,
  field: 5,
  terrace: 6,
  'canopy-zone': 7,
  platform: 8,
  // Water (10..17)
  canal: 10,
  moat: 11,
  baray: 12,
  pond: 13,
  'tidal-pool': 14,
  quay: 15,
  aqueduct: 16,
  stepwell: 17,
  // Buildings (20..23)
  shadow: 20,
  'building-standard': 21,
  'building-waterfront': 22,
  'building-specialty': 23,
  // Landmarks (30..35)
  'landmark-plinth': 30,
  'landmark-main': 31,
  'landmark-crown': 32,
  'landmark-court': 33,
  'landmark-water': 34,
  'landmark-subterranean': 35,
  // Fort nodes & ruins (40..43)
  'fort-tower': 40,
  'fort-bastion': 41,
  'fort-gatehouse': 42,
  'ruin-masonry': 43,
  // Rural, peri-urban agricultural & industrial ground surfaces (44..49)
  pasture: 44,
  orchard: 45,
  paddy: 46,
  'quarry-pit': 47,
  'salt-pan': 48,
  'industrial-yard': 49,
} as const;

export const CITY_LINE_KIND = {
  // Streets (0..8)
  arterial: 0,
  secondary: 1,
  alley: 2,
  bridge: 3,
  'canopy-walk': 4,
  subterranean: 5,
  causeway: 6,
  'rail-spur': 7,
  'water-line': 8,
  // Walls (10..19)
  'ashlar-masonry': 10,
  'dry-stone': 11,
  mudbrick: 12,
  earthwork: 13,
  palisade: 14,
  'roomblock-perimeter': 15,
  'chitin-resin': 16,
  'living-thorn': 17,
  'brass-lattice': 18,
  'ruined-wall': 19,
  // Details (20..23)
  'building-outline': 20,
  'landmark-outline': 21,
  'courtyard-outline': 22,
  'subterranean-outline': 23,
} as const;

export type CityGroundKind =
  | 'urban-pad'
  | 'block'
  | 'plaza'
  | 'park'
  | 'garden'
  | 'field'
  | 'terrace'
  | 'canopy-zone'
  | 'platform'
  | 'pasture'
  | 'orchard'
  | 'paddy'
  | 'quarry-pit'
  | 'salt-pan'
  | 'industrial-yard';

export type CityWaterKind =
  | 'canal'
  | 'moat'
  | 'baray'
  | 'pond'
  | 'tidal-pool'
  | 'quay'
  | 'aqueduct'
  | 'stepwell';

export type CityStreetTier =
  | 'arterial'
  | 'secondary'
  | 'alley'
  | 'bridge'
  | 'canopy-walk'
  | 'subterranean'
  | 'causeway'
  | 'rail-spur';

export type CityBuildingKind =
  | 'residential'
  | 'commercial'
  | 'workshop'
  | 'warehouse'
  | 'dock'
  | 'tent'
  | 'burrow'
  | 'canopy-deck'
  | 'hive-cell'
  | 'flora-pod'
  | 'clockwork-module'
  | 'shrine'
  | 'barn'
  | 'granary'
  | 'mill'
  | 'smithy'
  | 'bakery'
  | 'brewery'
  | 'tannery'
  | 'kiln'
  | 'smelter'
  | 'mine-head'
  | 'sawmill';

export type CityLandmarkPartRole =
  | 'plinth'
  | 'main'
  | 'wing'
  | 'courtyard'
  | 'tower'
  | 'dome'
  | 'precinct'
  | 'water'
  | 'track'
  | 'subterranean';

export type CityFortNodeKind = 'tower' | 'bastion' | 'gatehouse';

export interface CityWardPolygon {
  wardId: string;
  name: string;
  landUse: WardLandUse;
  wealth: WealthStratum;
  density: UrbanDensity;
  enclosureRank: number;
  ring: Int16Array;
  centroid: [number, number];
  styleIndex?: number;
}

export interface CityGroundArea {
  id: number;
  kind: CityGroundKind;
  wardId: string;
  ring: Int16Array;
  holes?: Int16Array[];
  tone: number;
  minZoom: number;
  styleIndex?: number;
  /** Optional specific crop, orchard, livestock, or mine name (e.g., "Winter Wheat", "Apple Orchard", "Iron Mine"). */
  detailLabel?: string;
  /** Optional parcel form / subtype shown in inspector kicker (e.g., "Open-field strip", "Market garden", "Draft paddock"). */
  parcelForm?: string;
  /** Optional primary trade good produced on this parcel (e.g., `'fruit'`, `'grain'`, `'dairy'`, `'olive-oil'`, `'gems'`). */
  produceGood?: TradeGood;
}

export interface CityWaterArea {
  id: number;
  kind: CityWaterKind;
  ring: Int16Array;
  holes?: Int16Array[];
  minZoom: number;
}

export interface CityWaterLine {
  id: number;
  kind: CityWaterKind;
  coords: Int16Array;
  widthMeters: number;
  minZoom: number;
}

export interface CityStreetSegment {
  id: number;
  tier: CityStreetTier;
  coords: Int16Array;
  widthMeters: number;
  minZoom: number;
  /** A station's freight branch or goods depot track (rail-spur): drawn at every city zoom, never faded with the station's own tracks. */
  freight?: boolean;
  /**
   * Drawn over a railway the street crosses (owner 2026-11-25), above the rail layers: 'bridge' a
   * road bridge's deck, 'level' the street's surface over a level crossing, 'rails' a rail laid
   * through that surface. `tier` is the street carried; the street itself runs on beneath.
   */
  railCrossing?: CityRailCrossing;
  /**
   * The deck of a railway bridge (rail-spur, with `freight`): a freight branch's river crossing
   * (core rail-stations.ts rule 9d), drawn beneath the track it carries, with parapets.
   */
  railBridge?: boolean;
}

/** How a street crosses a railway (CityStreetSegment.railCrossing). */
export type CityRailCrossing = 'bridge' | 'level' | 'rails';

export interface CityWallSegment {
  id: number;
  coords: Int16Array;
  material: WallMaterial;
  thicknessMeters: number;
  enclosureRank: number;
  minZoom: number;
  styleIndex?: number;
  ruined?: boolean;
}

export interface CityFortNode {
  id: number;
  kind: CityFortNodeKind;
  material: WallMaterial;
  ring: Int16Array;
  minZoom: number;
  styleIndex?: number;
  ruined?: boolean;
}

export interface CityBuildingFootprint {
  id: number;
  wardId: string;
  kind: CityBuildingKind;
  ring: Int16Array;
  holes?: Int16Array[];
  roofTone: number;
  heightClass: 1 | 2 | 3;
  minZoom: number;
  styleIndex?: number;
}

export interface CityLandmarkPart {
  ring: Int16Array;
  holes?: Int16Array[];
  role: CityLandmarkPartRole;
  roofTone: number;
  heightClass: 1 | 2 | 3 | 4;
}

export interface CityLandmarkFeature {
  id: number;
  institutionId: string;
  wardId: string;
  kind: InstitutionKind;
  localizedLabel: string;
  scale: InstitutionScale;
  parts: CityLandmarkPart[];
  centroid: [number, number];
  boundsMeters: [number, number, number, number];
  minZoom: number;
  styleIndex?: number;
  ruined?: boolean;
}
