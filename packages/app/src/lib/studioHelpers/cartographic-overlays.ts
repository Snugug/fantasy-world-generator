// `getVisibleOverlays`, `TransportTechSwitch`, `effectiveLayerVisibility`, `applyTransportTechToStyle`, `isOverlayChecked`, `applyOverlayVisibility` and what goes with them.
import type { CartographicOverlayDef, CartographicOverlayId } from './compute-scale-bar.js';
import { lonLatToMercatorNormalized, type TransportTechParams } from '@fantasy-maps/core';
import type { MapStyleSpec } from '@fantasy-maps/renderer';

export const CARTOGRAPHIC_OVERLAYS: readonly CartographicOverlayDef[] = [
  {
    id: 'polities',
    label: 'Realms',
    inputId: 'overlay-toggle-polities',
    inputName: 'overlayPolities',
    testId: 'overlay-toggle-polities',
    layerIds: ['polities'],
  },
  {
    id: 'provinces',
    label: 'Provinces',
    inputId: 'overlay-toggle-provinces',
    inputName: 'overlayProvinces',
    testId: 'overlay-toggle-provinces',
    layerIds: ['provinces', 'province-borders', 'province-labels'],
  },
  {
    id: 'municipalities',
    label: 'Municipalities',
    inputId: 'overlay-toggle-municipalities',
    inputName: 'overlayMunicipalities',
    testId: 'overlay-toggle-municipalities',
    layerIds: ['municipalities', 'municipality-borders', 'municipality-labels'],
  },
  {
    id: 'religions',
    label: 'Religions',
    inputId: 'overlay-toggle-religions',
    inputName: 'overlayReligions',
    testId: 'overlay-toggle-religions',
    layerIds: ['religions'],
  },
  {
    id: 'languages',
    label: 'Languages',
    inputId: 'overlay-toggle-languages',
    inputName: 'overlayLanguages',
    testId: 'overlay-toggle-languages',
    layerIds: ['languages'],
  },
  {
    id: 'cultures',
    label: 'Cultures',
    inputId: 'overlay-toggle-cultures',
    inputName: 'overlayCultures',
    testId: 'overlay-toggle-cultures',
    layerIds: ['cultures'],
  },
  {
    id: 'land-use',
    label: 'Land Use',
    inputId: 'overlay-toggle-land-use',
    inputName: 'overlayLandUse',
    testId: 'overlay-toggle-land-use',
    layerIds: ['land-use'],
  },
  {
    id: 'borders',
    label: 'Borders',
    inputId: 'overlay-toggle-borders',
    inputName: 'overlayBorders',
    testId: 'overlay-toggle-borders',
    layerIds: ['borders'],
  },
  {
    id: 'biomes',
    label: 'Biomes',
    inputId: 'overlay-toggle-biomes',
    inputName: 'overlayBiomes',
    testId: 'overlay-toggle-biomes',
    layerIds: ['biomes'],
  },
  {
    id: 'terrain',
    label: 'Relief',
    inputId: 'overlay-toggle-terrain',
    inputName: 'overlayTerrain',
    testId: 'overlay-toggle-terrain',
    layerIds: ['terrain'],
  },
  {
    id: 'volcanoes',
    label: 'Volcanoes',
    inputId: 'overlay-toggle-volcanoes',
    inputName: 'overlayVolcanoes',
    testId: 'overlay-toggle-volcanoes',
    layerIds: ['volcanoes'],
  },
  {
    id: 'seismic-zones',
    label: 'Seismic Zones',
    inputId: 'overlay-toggle-seismic-zones',
    inputName: 'overlaySeismicZones',
    testId: 'overlay-toggle-seismic-zones',
    layerIds: ['seismic-zones', 'fault-lines'],
  },
  {
    id: 'routes',
    label: 'Routes',
    inputId: 'overlay-toggle-routes',
    inputName: 'overlayRoutes',
    testId: 'overlay-toggle-routes',
    layerIds: ['routes'],
  },
  {
    id: 'country-labels',
    label: 'Country Labels',
    inputId: 'overlay-toggle-country-labels',
    inputName: 'overlayCountryLabels',
    testId: 'overlay-toggle-country-labels',
    layerIds: ['country-labels'],
  },
  {
    id: 'city-labels',
    label: 'City Labels',
    inputId: 'overlay-toggle-city-labels',
    inputName: 'overlayCityLabels',
    testId: 'overlay-toggle-city-labels',
    layerIds: ['city-labels', 'city-micro-labels'],
  },
  {
    id: 'trains',
    label: 'Rail',
    inputId: 'overlay-toggle-trains',
    inputName: 'overlayTrains',
    testId: 'overlay-toggle-trains',
    layerIds: ['rails'],
  },
  {
    id: 'train-routes',
    label: 'Train Routes',
    inputId: 'overlay-toggle-train-routes',
    inputName: 'overlayTrainRoutes',
    testId: 'overlay-toggle-train-routes',
    layerIds: ['rail-services'],
  },
  {
    id: 'airships',
    label: 'Airships',
    inputId: 'overlay-toggle-airships',
    inputName: 'overlayAirships',
    testId: 'overlay-toggle-airships',
    layerIds: ['airships'],
  },
  {
    id: 'teleportation',
    label: 'Teleportation',
    inputId: 'overlay-toggle-teleportation',
    inputName: 'overlayTeleportation',
    testId: 'overlay-toggle-teleportation',
    layerIds: ['teleportation'],
  },
  {
    id: 'cells',
    label: 'Cells',
    inputId: 'overlay-toggle-cells',
    inputName: 'overlayCells',
    testId: 'overlay-toggle-cells',
    layerIds: ['cells'],
  },
] as const;

export const OVERLAY_TRANSPORT_TECH_KEY: Partial<
  Record<CartographicOverlayId, keyof TransportTechParams>
> = {
  trains: 'rail',
  'train-routes': 'rail',
  airships: 'airship',
  teleportation: 'teleportation',
};

const TECTONIC_OVERLAY_IDS = new Set<CartographicOverlayId>(['volcanoes', 'seismic-zones']);

export function getVisibleOverlays(
  transportTech: TransportTechParams,
  hasTectonics: boolean = true,
): readonly CartographicOverlayDef[] {
  return CARTOGRAPHIC_OVERLAYS.filter((o) => {
    if (!hasTectonics && TECTONIC_OVERLAY_IDS.has(o.id)) return false;
    const key = OVERLAY_TRANSPORT_TECH_KEY[o.id];
    return key === undefined || transportTech[key];
  });
}

/** The on/off switches of transport tech (rail maturity and tunnels are settings, not switches). */
export type TransportTechSwitch = 'rail' | 'airship' | 'teleportation';

export const LAYER_TRANSPORT_TECH_KEY: Partial<Record<string, TransportTechSwitch>> = {
  rails: 'rail',
  'rail-services': 'rail',
  airships: 'airship',
  teleportation: 'teleportation',
};

export function effectiveLayerVisibility(
  layerId: string,
  styleVisible: boolean,
  transportTech: TransportTechParams,
): boolean {
  const key = LAYER_TRANSPORT_TECH_KEY[layerId];
  return (key === undefined || transportTech[key]) && styleVisible;
}

export function applyTransportTechToStyle(
  style: MapStyleSpec,
  transportTech: TransportTechParams,
): MapStyleSpec {
  const cloned = structuredClone(style);
  for (const layer of cloned.layers) {
    layer.visible = effectiveLayerVisibility(layer.id, layer.visible !== false, transportTech);
  }
  return cloned;
}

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
