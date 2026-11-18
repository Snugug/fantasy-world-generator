/**
 * Engine-independent equivalents of the `@fantasy-maps/core` geo helpers the routes and economy
 * stage calls. Core's versions use `Math.sin` / `Math.cos` / `Math.asin` / `Math.log` /
 * `Math.atan` / `Math.exp`, whose last digits differ between JavaScript engines; these compute the
 * same formulas with `det-math.ts`, so the stage builds the same world in every engine.
 *
 * Same signatures and semantics as core: haversineMeters, offsetLonLatMeters,
 * lonLatToMercatorNormalized, mercatorNormalizedToLonLat. Internal to the generator.
 */
import { clampLat, degToRad, EARTH_RADIUS_METERS, radToDeg } from '@fantasy-maps/core';
import { detAsin, detAtan, detCos, detLog, detSin, detSinh } from './det-math.js';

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
  const sinLat = detSin(dLat / 2);
  const sinLon = detSin(dLon / 2);
  const h = sinLat * sinLat + detCos(rLat1) * detCos(rLat2) * sinLon * sinLon;
  return 2 * radiusMeters * detAsin(Math.min(1, Math.sqrt(h)));
}

export function offsetLonLatMeters(
  lon: number,
  lat: number,
  eastMeters: number,
  northMeters: number,
  radiusMeters: number = EARTH_RADIUS_METERS,
): [number, number] {
  const dLat = radToDeg(northMeters / radiusMeters);
  const cosLat = Math.max(1e-6, detCos(degToRad(lat)));
  const dLon = radToDeg(eastMeters / (radiusMeters * cosLat));
  return [lon + dLon, clampLat(lat + dLat)];
}

export function lonLatToMercatorNormalized(lon: number, lat: number): [number, number] {
  const x = (lon + 180) / 360;
  const sinLat = detSin(degToRad(clampLat(lat)));
  const y = 0.5 - detLog((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI);
  return [x, y];
}

export function mercatorNormalizedToLonLat(nx: number, ny: number): [number, number] {
  const lon = nx * 360 - 180;
  const n = Math.PI - 2 * Math.PI * ny;
  const lat = radToDeg(detAtan(detSinh(n)));
  return [lon, lat];
}
