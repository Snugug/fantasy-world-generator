// `DistanceUnit`, `TemperatureUnit`, `formatElevation`, `formatTemperature`, `formatPrecipitation`, `formatMapWidth` and what goes with them.
import { CANONICAL_LANDMASS_TEMPLATES, EARTH_RADIUS_METERS } from '@fantasy-maps/core';

export const DISTANCE_UNITS = ['metric', 'imperial'] as const;

export type DistanceUnit = (typeof DISTANCE_UNITS)[number];

export const TEMPERATURE_UNITS = ['celsius', 'fahrenheit'] as const;

export type TemperatureUnit = (typeof TEMPERATURE_UNITS)[number];

const FEET_PER_METER = 3.28084;

const FEET_PER_MILE = 5280;

const MM_PER_INCH = 25.4;

const MILES_PER_KM = 0.621371;

export function formatElevation(meters: number, unit: DistanceUnit = 'metric'): string {
  if (unit === 'imperial') {
    const ft = Math.round(meters * FEET_PER_METER) || 0;
    return `${ft.toLocaleString('en-US')} ft`;
  }
  const m = Math.round(meters) || 0;
  return `${m.toLocaleString('en-US')} m`;
}

export function formatTemperature(celsius: number, unit: TemperatureUnit = 'celsius'): string {
  const raw = unit === 'fahrenheit' ? (celsius * 9) / 5 + 32 : celsius;
  const fixed = Math.abs(raw) < 0.05 ? '0.0' : raw.toFixed(1);
  return unit === 'fahrenheit' ? `${fixed}°F` : `${fixed}°C`;
}

export function formatPrecipitation(mmPerYear: number, unit: DistanceUnit = 'metric'): string {
  if (unit === 'imperial') {
    const inches = Math.max(0, mmPerYear) / MM_PER_INCH;
    return `${inches.toFixed(1)} in/yr`;
  }
  const mm = Math.round(Math.max(0, mmPerYear)) || 0;
  return `${mm.toLocaleString('en-US')} mm/yr`;
}

export function formatMapWidth(km: number, unit: DistanceUnit = 'metric'): string {
  if (unit === 'imperial') {
    const mi = Math.round(km * MILES_PER_KM) || 0;
    return `${mi.toLocaleString('en-US')} mi`;
  }
  const roundedKm = Math.round(km) || 0;
  return `${roundedKm.toLocaleString('en-US')} km`;
}

export function formatTemperatureOffsetOption(
  offsetC: number,
  unit: TemperatureUnit = 'celsius',
): string {
  if (offsetC === 0) return 'Standard';
  const delta = unit === 'fahrenheit' ? Math.round((offsetC * 9) / 5) : Math.round(offsetC);
  const unitSuffix = unit === 'fahrenheit' ? '°F' : '°C';
  if (delta < 0) return `Cool ${delta}${unitSuffix}`;
  return `Warm +${delta}${unitSuffix}`;
}

export function formatSlugLabel(slug: string): string {
  return slug
    .split('-')
    .map((part) => (part.length > 0 ? part[0]!.toUpperCase() + part.slice(1) : part))
    .join(' ');
}

function snap125Floor(maxVal: number): number {
  if (!(maxVal > 0)) return 1;
  const exp = Math.floor(Math.log10(maxVal));
  const pow10 = 10 ** exp;
  const norm = maxVal / pow10;
  if (norm >= 5) return 5 * pow10;
  if (norm >= 2) return 2 * pow10;
  return 1 * pow10;
}

export interface ScaleBarMetrics {
  metersPerPx: number;
  snappedMeters: number;
  widthPx: number;
  barWidthPx: number;
  label: string;
  unit: DistanceUnit;
}

export function computeScaleBar(
  zoom: number,
  maxBarPx: number = 120,
  planetRadiusMeters: number = EARTH_RADIUS_METERS,
  unit: DistanceUnit = 'metric',
): ScaleBarMetrics {
  const safeZoom = Math.max(0, Math.min(22, zoom));
  const safeMaxPx = Math.max(40, maxBarPx);
  const metersPerPx = (2 * Math.PI * planetRadiusMeters) / (512 * 2 ** safeZoom);
  const maxMeters = metersPerPx * safeMaxPx;

  if (unit === 'imperial') {
    const maxFeet = maxMeters * FEET_PER_METER;
    if (maxFeet < FEET_PER_MILE) {
      const snappedFeet = Math.max(1, Math.round(snap125Floor(maxFeet)));
      const snappedMeters = snappedFeet / FEET_PER_METER;
      const widthPx = Math.max(1, Math.round(snappedMeters / metersPerPx));
      return {
        metersPerPx,
        snappedMeters,
        widthPx,
        barWidthPx: widthPx,
        label: `${snappedFeet} ft`,
        unit,
      };
    }

    const maxMiles = maxFeet / FEET_PER_MILE;
    const snappedMiles = Math.max(1, Math.round(snap125Floor(maxMiles)));
    const snappedMeters = (snappedMiles * FEET_PER_MILE) / FEET_PER_METER;
    const widthPx = Math.max(1, Math.round(snappedMeters / metersPerPx));
    return {
      metersPerPx,
      snappedMeters,
      widthPx,
      barWidthPx: widthPx,
      label: `${snappedMiles} mi`,
      unit,
    };
  }

  const snappedMeters = Math.max(1, Math.round(snap125Floor(maxMeters)));
  const widthPx = Math.max(1, Math.round(snappedMeters / metersPerPx));
  const label = snappedMeters >= 1000 ? `${snappedMeters / 1000} km` : `${snappedMeters} m`;

  return {
    metersPerPx,
    snappedMeters,
    widthPx,
    barWidthPx: widthPx,
    label,
    unit,
  };
}

export function pickNextWorldSeed(currentSeed: number, rng: () => number = Math.random): number {
  let candidate = Math.floor(rng() * 899999) + 100000;
  if (candidate === currentSeed) {
    candidate = ((candidate - 100000 + 1) % 899999) + 100000;
  }
  return candidate;
}

export type CanonicalLandmassTemplate = (typeof CANONICAL_LANDMASS_TEMPLATES)[number];

export interface LandmassTemplateOption {
  id: CanonicalLandmassTemplate;
  label: string;
}

export const LANDMASS_TEMPLATE_OPTIONS: readonly LandmassTemplateOption[] = [
  { id: 'continents', label: 'Continents' },
  { id: 'old-world', label: 'Old World' },
  { id: 'pangea', label: 'Pangea' },
  { id: 'archipelago', label: 'Archipelago' },
  { id: 'shattered', label: 'Shattered' },
  { id: 'fractious', label: 'Fractious' },
  { id: 'mediterranean', label: 'Mediterranean' },
  { id: 'peninsula', label: 'Peninsula' },
  { id: 'isthmus', label: 'Isthmus' },
  { id: 'high-island', label: 'High Island' },
  { id: 'low-island', label: 'Low Island' },
  { id: 'volcano', label: 'Volcano' },
  { id: 'atoll', label: 'Atoll' },
  { id: 'taklamakan', label: 'Taklamakan' },
] as const;

export type CartographicOverlayId =
  | 'polities'
  | 'provinces'
  | 'municipalities'
  | 'religions'
  | 'languages'
  | 'cultures'
  | 'land-use'
  | 'borders'
  | 'biomes'
  | 'terrain'
  | 'volcanoes'
  | 'seismic-zones'
  | 'routes'
  | 'country-labels'
  | 'city-labels'
  | 'trains'
  | 'train-routes'
  | 'airships'
  | 'teleportation'
  | 'cells';

export interface CartographicOverlayDef {
  id: CartographicOverlayId;
  label: string;
  inputId: string;
  inputName: string;
  testId: string;
  layerIds: readonly string[];
}
