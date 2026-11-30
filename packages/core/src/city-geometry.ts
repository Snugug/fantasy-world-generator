import { degToRad, EARTH_RADIUS_METERS, offsetLonLatMeters } from './geo.js';
import type {
  ArchitecturalStyle,
  InstitutionKind,
  InstitutionScale,
  Settlement,
  SettlementScaleBand,
  TradeGood,
  UrbanDensity,
  WallMaterial,
  WardLandUse,
  WealthStratum,
} from './ontology.js';
import type { AgrarianRegime } from './rural-economy.js';
import type { WorldState } from './world-state.js';

export const CITY_METER_SCALE = 4; // 0.25 m per quantized integer unit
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

export interface CityMicroLabel {
  id: number;
  text: string;
  xMeters: number;
  yMeters: number;
  kind: 'ward' | 'landmark';
  minZoom: number;
  priority: number;
}

/**
 * The service id a station's trip train is drawn under (rule 9c of the plan: the trip working between
 * a depot station's exchange sidings and its depot is a train of its own, not one of the world's
 * services, which number from 1). One per station, from its town's id.
 */
// Under 2^24 with any town id, so it survives a float32 vertex attribute.
export const TRIP_SERVICE_ID_BASE = 1_000_000;
export function tripServiceIdFor(settlementId: number): number {
  return TRIP_SERVICE_ID_BASE + settlementId;
}
export function isTripServiceId(id: number): boolean {
  return id >= TRIP_SERVICE_ID_BASE;
}

/**
 * One train service's way through a station on its assigned track (CityTransitHubs.railServices),
 * in local metres in its direction of travel. `from` / `to`: the throat end it comes in by and
 * leaves by, null where it starts or ends inside the station (a bay's buffers, a goods branch).
 * It is drawn on the track as one of the bands the services there share across it, counted from
 * the left of travel: `trackBand` [k, n] along its own track; at a throat end it blends (by
 * `endWeights`, one per point: −1 at and near `from`, 0 along the track, +1 at and near `to`) into
 * its band on the running line there, which the open line beyond gives where it is drawn (tiles),
 * else `endBands` (generator station-layout.ts `assignStationServices`).
 */
export interface CityRailServicePath {
  serviceId: number;
  from: 'a' | 'b' | null;
  to: 'a' | 'b' | null;
  pts: Array<[number, number]>;
  endWeights: number[];
  trackBand: [number, number];
  endBands: { from: [number, number] | null; to: [number, number] | null };
  /**
   * On the station's goods branch or its depot (a freight track, drawn at every city zoom): drawn
   * from the zoom the branch is, not only once the station's own tracks are told apart.
   */
  freight?: boolean;
}

export interface CityTransitHubs {
  /** Radius (meters from settlement origin) where regional land highways hand off to city gate avenues. */
  roadHandOffRadiusM: number;
  /** Rail station track centerline point in local meters (east, north), or null if no rail. */
  railHubMeters: [number, number] | null;
  /** True when rail passes through the city; false when it terminates here. */
  railIsThrough: boolean;
  /** Radius of smooth C1 rail deflection influence in local meters. */
  railDeflectRadiusM: number;
  /**
   * The station's track axis, radians in local metres (east = 0, counter-clockwise), and how far out
   * along it from `railHubMeters` each throat ends, where the station's tracks have gathered back
   * into the running line(s). The macro line is drawn onto the axis at those points so it runs into
   * the station's tracks (rail-stations.ts). Zero lengths where there is no station.
   */
  railAxisRad: number;
  railThroatEndsM: { a: number; b: number };
  /**
   * The station proper (tracks, platforms, building, forecourt) as a rectangle's four corners in
   * local metres; null or absent where there is no station. No regional road is drawn across it.
   */
  railStationOutlineM?: Array<[number, number]> | null;
  /**
   * Each train service's way through the station on the track it is assigned (generator
   * station-layout.ts `assignStationServices`), for drawing it on that track from the zoom the
   * station's own tracks are shown (tiles city-tile.ts). `throatEndsM` are the throat ends the paths
   * were laid to (a path is only drawn while they are `railThroatEndsM`). Absent where there is no
   * station.
   */
  railServices?: {
    throatEndsM: { a: number; b: number };
    /** The end each stretch of track coming in to the station comes in by, by route id. */
    routeEnds?: Record<number, 'a' | 'b'>;
    paths: CityRailServicePath[];
  } | null;
  /** Maritime / river harbor dock approach point in local meters, or null if no harbor. */
  harborHubMeters: [number, number] | null;
  /** Radius of smooth C1 sea-lane deflection influence in local meters. */
  harborDeflectRadiusM: number;
  /** Skyport mooring point in local meters, or null if no skyport. */
  skyportHubMeters: [number, number] | null;
  /** Radius of smooth C1 airship deflection influence in local meters. */
  skyportDeflectRadiusM: number;
  /** Teleportation circle precinct point in local meters, or null if no teleportation hub. */
  teleportHubMeters: [number, number] | null;
  /** Radius of smooth C1 teleportation ley-line deflection influence in local meters. */
  teleportDeflectRadiusM: number;
}

export interface CityPeriUrbanBelt {
  regime: AgrarianRegime;
  boundsMeters: [number, number, number, number];
  groundAreas: CityGroundArea[];
  waterLines: CityWaterLine[];
  enclosures: CityWallSegment[];
  buildings: CityBuildingFootprint[];
}

export interface RealizedSettlementGeometry {
  version: 1;
  style: ArchitecturalStyle;
  styleIndex: number;
  streetStyleIndex?: number;
  wallStyleIndex?: number;
  scaleBand: SettlementScaleBand;
  boundsMeters: [number, number, number, number];
  wards: CityWardPolygon[];
  groundAreas: CityGroundArea[];
  waterAreas: CityWaterArea[];
  waterLines: CityWaterLine[];
  streets: CityStreetSegment[];
  walls: CityWallSegment[];
  fortNodes: CityFortNode[];
  buildings: CityBuildingFootprint[];
  landmarks: CityLandmarkFeature[];
  labels: CityMicroLabel[];
  transitHubs?: CityTransitHubs;
  /** Surrounding peri-urban fields, orchards, pastures, enclosures, and rural craft buildings. */
  periUrban?: CityPeriUrbanBelt;
}

export type SettlementGeometryResolver = (
  state: WorldState,
  settlement: Settlement,
) => RealizedSettlementGeometry | null;

export function quantizeCityMeters(meters: number): number {
  if (!Number.isFinite(meters)) return 0;
  const q = Math.round(meters * CITY_METER_SCALE);
  const clamped = Math.max(-CITY_MAX_QUANTIZED, Math.min(CITY_MAX_QUANTIZED, q));
  return clamped === 0 ? 0 : clamped;
}

export function dequantizeCityMeters(q: number): number {
  return q / CITY_METER_SCALE;
}

export function localMetersToLonLat(
  originLon: number,
  originLat: number,
  dxMeters: number,
  dyMeters: number,
  planetRadiusMeters: number = EARTH_RADIUS_METERS,
): [number, number] {
  return offsetLonLatMeters(originLon, originLat, dxMeters, dyMeters, planetRadiusMeters);
}

export function lonLatToLocalMeters(
  originLon: number,
  originLat: number,
  lon: number,
  lat: number,
  planetRadiusMeters: number = EARTH_RADIUS_METERS,
): [number, number] {
  const cosLat = Math.max(1e-6, Math.cos(degToRad(originLat)));
  const dxMeters = degToRad(lon - originLon) * planetRadiusMeters * cosLat;
  const dyMeters = degToRad(lat - originLat) * planetRadiusMeters;
  return [dxMeters, dyMeters];
}

function encodeMeterPairs(pts: ReadonlyArray<readonly [number, number]>): Int16Array {
  const out = new Int16Array(pts.length * 2);
  for (let i = 0; i < pts.length; i++) {
    out[i * 2] = quantizeCityMeters(pts[i]![0]);
    out[i * 2 + 1] = quantizeCityMeters(pts[i]![1]);
  }
  return out;
}

function decodeMeterPairs(arr: Int16Array): Array<[number, number]> {
  const count = arr.length >>> 1;
  const out: Array<[number, number]> = new Array(count);
  for (let i = 0; i < count; i++) {
    out[i] = [arr[i * 2]! / CITY_METER_SCALE, arr[i * 2 + 1]! / CITY_METER_SCALE];
  }
  return out;
}

export function encodeMeterRing(pts: ReadonlyArray<readonly [number, number]>): Int16Array {
  let len = pts.length;
  if (
    len >= 2 &&
    Math.abs(pts[0]![0] - pts[len - 1]![0]) < 1e-6 &&
    Math.abs(pts[0]![1] - pts[len - 1]![1]) < 1e-6
  ) {
    len -= 1;
  }
  return encodeMeterPairs(len === pts.length ? pts : pts.slice(0, len));
}

export function decodeMeterRing(arr: Int16Array): Array<[number, number]> {
  return decodeMeterPairs(arr);
}

export function encodeMeterPolyline(pts: ReadonlyArray<readonly [number, number]>): Int16Array {
  return encodeMeterPairs(pts);
}

export function decodeMeterPolyline(arr: Int16Array): Array<[number, number]> {
  return decodeMeterPairs(arr);
}

export function computeQuantizedBoundsMeters(
  ring: Int16Array,
): [number, number, number, number] {
  if (ring.length < 2) return [0, 0, 0, 0];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i + 1 < ring.length; i += 2) {
    const x = ring[i]! / CITY_METER_SCALE;
    const y = ring[i + 1]! / CITY_METER_SCALE;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return [minX, minY, maxX, maxY];
}

export function pointInQuantizedRing(xM: number, yM: number, ring: Int16Array): boolean {
  const n = ring.length >>> 1;
  if (n < 3) return false;
  const px = xM * CITY_METER_SCALE;
  const py = yM * CITY_METER_SCALE;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = ring[i * 2]!;
    const yi = ring[i * 2 + 1]!;
    const xj = ring[j * 2]!;
    const yj = ring[j * 2 + 1]!;
    const intersect = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function pointInQuantizedPolygon(
  xM: number,
  yM: number,
  ring: Int16Array,
  holes?: readonly Int16Array[],
): boolean {
  if (!pointInQuantizedRing(xM, yM, ring)) return false;
  if (holes) {
    for (let i = 0; i < holes.length; i++) {
      if (pointInQuantizedRing(xM, yM, holes[i]!)) return false;
    }
  }
  return true;
}
