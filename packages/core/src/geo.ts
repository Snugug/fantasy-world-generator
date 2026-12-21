import type { GeoBounds } from './generated/index.js';
export type { GeoBounds } from './generated/index.js';
export const EARTH_RADIUS_METERS = 6_371_008.8;
export const MAX_MERCATOR_LAT = 85.0511287798066;

export interface TileCoord {
  z: number;
  x: number;
  y: number;
}

export function degToRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

export function radToDeg(rad: number): number {
  return (rad * 180) / Math.PI;
}

export function clampLat(lat: number): number {
  return Math.max(-MAX_MERCATOR_LAT, Math.min(MAX_MERCATOR_LAT, lat));
}

export function haversineMeters(
  lon1: number,
  lat1: number,
  lon2: number,
  lat2: number,
  radiusMeters: number = EARTH_RADIUS_METERS,
): number {
  const dLat = degToRad(lat2 - lat1);
  const dLon = degToRad(lon2 - lon1);
  const rLat1 = degToRad(lat1);
  const rLat2 = degToRad(lat2);
  const sinLat = Math.sin(dLat / 2);
  const sinLon = Math.sin(dLon / 2);
  const h = sinLat * sinLat + Math.cos(rLat1) * Math.cos(rLat2) * sinLon * sinLon;
  return 2 * radiusMeters * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function offsetLonLatMeters(
  lon: number,
  lat: number,
  eastMeters: number,
  northMeters: number,
  radiusMeters: number = EARTH_RADIUS_METERS,
): [number, number] {
  const dLat = radToDeg(northMeters / radiusMeters);
  const cosLat = Math.max(1e-6, Math.cos(degToRad(lat)));
  const dLon = radToDeg(eastMeters / (radiusMeters * cosLat));
  return [lon + dLon, clampLat(lat + dLat)];
}

export function lonLatToMercatorNormalized(lon: number, lat: number): [number, number] {
  const x = (lon + 180) / 360;
  const sinLat = Math.sin(degToRad(clampLat(lat)));
  const y = 0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI);
  return [x, y];
}

export function mercatorNormalizedToLonLat(nx: number, ny: number): [number, number] {
  const lon = nx * 360 - 180;
  const n = Math.PI - 2 * Math.PI * ny;
  const lat = radToDeg(Math.atan(0.5 * (Math.exp(n) - Math.exp(-n))));
  return [lon, lat];
}

export function lonLatToTileXY(lon: number, lat: number, z: number): TileCoord {
  const scale = 2 ** z;
  const [nx, ny] = lonLatToMercatorNormalized(lon, lat);
  const x = Math.min(scale - 1, Math.max(0, Math.floor(nx * scale)));
  const y = Math.min(scale - 1, Math.max(0, Math.floor(ny * scale)));
  return { z, x, y };
}

export function tileXYToBounds(coord: TileCoord): GeoBounds {
  const scale = 2 ** coord.z;
  const [minLon, maxLat] = mercatorNormalizedToLonLat(coord.x / scale, coord.y / scale);
  const [maxLon, minLat] = mercatorNormalizedToLonLat((coord.x + 1) / scale, (coord.y + 1) / scale);
  return { minLon, minLat, maxLon, maxLat };
}

export function lonLatToTileLocal(
  lon: number,
  lat: number,
  coord: TileCoord,
  extent: number = 4096,
): [number, number] {
  const scale = 2 ** coord.z;
  const [nx, ny] = lonLatToMercatorNormalized(lon, lat);
  const lx = (nx * scale - coord.x) * extent;
  const ly = (ny * scale - coord.y) * extent;
  return [lx, ly];
}
