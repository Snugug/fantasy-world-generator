import {
  degToRad,
  EARTH_RADIUS_METERS,
  lonLatToMercatorNormalized,
  type CANONICAL_LANDMASS_TEMPLATES,
  type Settlement,
} from '@fantasy-maps/core';
import type { MapStyleSpec } from '@fantasy-maps/renderer';

export const SCALE_STEPS_METERS = [
  5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10_000, 20_000, 50_000, 100_000, 200_000,
  500_000, 1_000_000, 2_000_000, 5_000_000, 10_000_000,
] as const;

export interface ScaleBarMetrics {
  metersPerPx: number;
  snappedMeters: number;
  barWidthPx: number;
  label: string;
}

export function computeScaleBar(
  centerLat: number,
  zoom: number,
  planetRadiusMeters: number = EARTH_RADIUS_METERS,
): ScaleBarMetrics {
  const safeLat = Math.max(-85, Math.min(85, centerLat));
  const metersPerPx =
    (Math.cos(degToRad(safeLat)) * 2 * Math.PI * planetRadiusMeters) / (512 * 2 ** zoom);

  let bestMeters: number = SCALE_STEPS_METERS[0];
  let bestInRangeScore = Number.POSITIVE_INFINITY;
  let foundInRange = false;

  for (const step of SCALE_STEPS_METERS) {
    const px = Math.round(step / metersPerPx);
    if (px >= 65 && px <= 145) {
      const score = Math.abs(px - 105);
      if (!foundInRange || score < bestInRangeScore) {
        foundInRange = true;
        bestInRangeScore = score;
        bestMeters = step;
      }
    }
  }

  if (!foundInRange) {
    let bestBoundaryDist = Number.POSITIVE_INFINITY;
    for (const step of SCALE_STEPS_METERS) {
      const px = step / metersPerPx;
      const dist = px < 65 ? 65 - px : px > 145 ? px - 145 : 0;
      if (dist < bestBoundaryDist) {
        bestBoundaryDist = dist;
        bestMeters = step;
      }
    }
  }

  const barWidthPx = Math.max(40, Math.round(bestMeters / metersPerPx));
  const label = bestMeters >= 1000 ? `${bestMeters / 1000} km` : `${bestMeters} m`;

  return {
    metersPerPx,
    snappedMeters: bestMeters,
    barWidthPx,
    label,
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

export interface CartographicOverlayDef {
  id: 'polities' | 'borders' | 'biomes' | 'terrain' | 'rivers' | 'routes' | 'labels';
  label: string;
  inputId: string;
  inputName: string;
  testId: string;
  layerIds: readonly string[];
}

export const CARTOGRAPHIC_OVERLAYS: readonly CartographicOverlayDef[] = [
  {
    id: 'polities',
    label: 'Political Realms',
    inputId: 'overlay-toggle-polities',
    inputName: 'overlayPolities',
    testId: 'layer-toggle-polities',
    layerIds: ['polities'],
  },
  {
    id: 'borders',
    label: 'Realm Borders',
    inputId: 'overlay-toggle-borders',
    inputName: 'overlayBorders',
    testId: 'layer-toggle-borders',
    layerIds: ['borders'],
  },
  {
    id: 'biomes',
    label: 'Biome Regions',
    inputId: 'overlay-toggle-biomes',
    inputName: 'overlayBiomes',
    testId: 'layer-toggle-biomes',
    layerIds: ['biomes'],
  },
  {
    id: 'terrain',
    label: 'Relief Shading',
    inputId: 'overlay-toggle-terrain',
    inputName: 'overlayTerrain',
    testId: 'layer-toggle-terrain',
    layerIds: ['terrain'],
  },
  {
    id: 'rivers',
    label: 'Rivers',
    inputId: 'overlay-toggle-rivers',
    inputName: 'overlayRivers',
    testId: 'layer-toggle-rivers',
    layerIds: ['rivers'],
  },
  {
    id: 'routes',
    label: 'Roads & Sea Lanes',
    inputId: 'overlay-toggle-routes',
    inputName: 'overlayRoutes',
    testId: 'layer-toggle-routes',
    layerIds: ['routes'],
  },
  {
    id: 'labels',
    label: 'Settlements & Labels',
    inputId: 'overlay-toggle-labels',
    inputName: 'overlayLabels',
    testId: 'layer-toggle-labels',
    layerIds: ['settlements', 'labels'],
  },
] as const;

export function isOverlayChecked(style: MapStyleSpec, overlayId: string): boolean {
  const def = CARTOGRAPHIC_OVERLAYS.find((o) => o.id === overlayId);
  if (!def) return false;
  return def.layerIds.some((lid) => {
    const layer = style.layers.find((l) => l.id === lid);
    return layer ? layer.visible !== false : false;
  });
}

export function applyOverlayVisibility(
  style: MapStyleSpec,
  overlayId: string,
  visible: boolean,
): string[] {
  const def = CARTOGRAPHIC_OVERLAYS.find((o) => o.id === overlayId);
  if (!def) return [];
  const mutated: string[] = [];

  for (const lid of def.layerIds) {
    const layer = style.layers.find((l) => l.id === lid);
    if (layer) {
      layer.visible = visible;
      mutated.push(lid);
    }
  }

  if (overlayId === 'terrain' && style.id === 'hypsometric-relief') {
    const landmass = style.layers.find((l) => l.id === 'landmass');
    if (landmass && landmass.visible === false) {
      landmass.visible = true;
      mutated.push('landmass');
    }
  }

  return mutated;
}

export interface ScreenCameraSnapshot {
  centerLon: number;
  centerLat: number;
  zoom: number;
  widthPx: number;
  heightPx: number;
}

export function projectLonLatToScreen(
  lon: number,
  lat: number,
  camera: ScreenCameraSnapshot,
): [number, number] {
  const wp = 512 * 2 ** camera.zoom;
  const [cx, cy] = lonLatToMercatorNormalized(camera.centerLon, camera.centerLat);
  const [nx, ny] = lonLatToMercatorNormalized(lon, lat);
  return [(nx - cx) * wp + camera.widthPx * 0.5, (ny - cy) * wp + camera.heightPx * 0.5];
}

export function pickCanvasInspectableSettlement(
  settlements: readonly Settlement[],
  camera: ScreenCameraSnapshot,
  safeLeftPx: number = 336,
): Settlement | null {
  if (settlements.length === 0) return null;
  const isUnobstructed = (s: Settlement): boolean => {
    const [sx, sy] = projectLonLatToScreen(s.lon, s.lat, camera);
    return (
      sx >= safeLeftPx &&
      sx <= camera.widthPx - 32 &&
      sy >= 24 &&
      sy <= camera.heightPx - 60
    );
  };
  const capitals = settlements.filter((s) => s.administrativeTier === 'capital');
  return (
    capitals.find(isUnobstructed) ??
    capitals[0] ??
    settlements.find(isUnobstructed) ??
    settlements[0] ??
    null
  );
}

const TIME_UNIFORM_RE = /\bu_time\b/;

export function styleUsesTimeUniform(style: MapStyleSpec): boolean {
  for (const layer of style.layers) {
    if (layer.visible === false) continue;
    if (layer.vertexShader && TIME_UNIFORM_RE.test(layer.vertexShader)) return true;
    if (layer.fragmentShader && TIME_UNIFORM_RE.test(layer.fragmentShader)) return true;
  }
  for (const pass of style.postProcess ?? []) {
    if (pass.enabled === false) continue;
    if (TIME_UNIFORM_RE.test(pass.fragmentShader)) return true;
  }
  return false;
}
