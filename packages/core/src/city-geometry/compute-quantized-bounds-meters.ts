// `CityMicroLabel`, `tripServiceIdFor`, `isTripServiceId`, `CityRailServicePath`, `CityTransitHubs`, `CityPeriUrbanBelt` and what goes with them.
import { degToRad, EARTH_RADIUS_METERS, offsetLonLatMeters } from '../geo.js';
import type { ArchitecturalStyle, Settlement, SettlementScaleBand } from '../ontology.js';
import type { AgrarianRegime } from '../rural-economy.js';
import type { WorldState } from '../world-state.js';
import {
  CITY_MAX_QUANTIZED,
  CITY_METER_SCALE,
  type CityBuildingFootprint,
  type CityFortNode,
  type CityGroundArea,
  type CityLandmarkFeature,
  type CityStreetSegment,
  type CityWallSegment,
  type CityWardPolygon,
  type CityWaterArea,
  type CityWaterLine,
} from './city-poly-role.js';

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

export interface CityRailApproach {
  routeId: number;
  end: 'a' | 'b';
  spliceMeters: [number, number];
  stationEndMeters: [number, number];
  pts: Array<[number, number]>;
  junctionIdx?: number;
}

export interface CityTransitRailApproaches {
  throatEndsM: { a: number; b: number };
  approaches: CityRailApproach[];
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
  /** Authoritative solved rail approach centerlines shared by Rust city generation and TS tile compilation. */
  railApproaches?: CityTransitRailApproaches | null;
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
  streets?: CityStreetSegment[];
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
