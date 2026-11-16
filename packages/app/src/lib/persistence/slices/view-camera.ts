import { MAX_MERCATOR_LAT } from '@fantasy-maps/core';
import { defineSlice } from '../registry';

export interface ViewCamera {
  lon: number;
  lat: number;
  zoom: number;
  worldFingerprint: string;
}

const inRange = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;

export function isViewCamera(v: unknown): v is ViewCamera {
  if (typeof v !== 'object' || v === null) return false;
  const c = v as Record<string, unknown>;
  return (
    inRange(c.lon, -180, 180) &&
    inRange(c.lat, -MAX_MERCATOR_LAT, MAX_MERCATOR_LAT) &&
    inRange(c.zoom, 1, 20) &&
    typeof c.worldFingerprint === 'string'
  );
}

export const viewCameraSlice = defineSlice<ViewCamera>({
  key: 'view.camera',
  version: 1,
  defaults: () => ({ lon: 0, lat: 41, zoom: 5, worldFingerprint: '' }),
  validate: isViewCamera,
});
