// `CityMicroLabel`, `tripServiceIdFor`, `isTripServiceId`, `CityRailServicePath`, `CityTransitHubs`, `CityPeriUrbanBelt` and what goes with them.
export type {
  CityMicroLabel,
  CityPeriUrbanBelt,
  CityRailApproach,
  CityRailServicePath,
  CityTransitHubs,
  CityTransitRailApproaches,
  RealizedSettlementGeometry,
} from '../generated/index.js';
import type { RealizedSettlementGeometry, Settlement, WorldState } from '../generated/index.js';
import { degToRad, EARTH_RADIUS_METERS, offsetLonLatMeters } from '../geo.js';
import { CITY_MAX_QUANTIZED, CITY_METER_SCALE } from './city-poly-role.js';

// Under 2^24 with any town id, so it survives a float32 vertex attribute.
export const TRIP_SERVICE_ID_BASE = 1_000_000;

export function tripServiceIdFor(settlementId: number): number {
  return TRIP_SERVICE_ID_BASE + settlementId;
}

export function isTripServiceId(id: number): boolean {
  return id >= TRIP_SERVICE_ID_BASE;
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
