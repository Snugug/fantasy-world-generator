export type {
  CityBuildingFootprint,
  CityBuildingKind,
  CityFortNode,
  CityFortNodeKind,
  CityGroundArea,
  CityGroundKind,
  CityLandmarkFeature,
  CityLandmarkPart,
  CityLandmarkPartRole,
  CityRailCrossing,
  CityStreetSegment,
  CityStreetTier,
  CityWallSegment,
  CityWardPolygon,
  CityWaterArea,
  CityWaterKind,
  CityWaterLine,
} from '../generated/index.js';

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
