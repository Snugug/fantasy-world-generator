import type { Rgba4 } from './base-layers.js';
import type { MapLayerSpec } from './types.js';

export interface ThemeLinesConfig {
  themeMode: 0 | 1 | 2 | 3;
  railVisible: boolean;
  muniBorderOpacity: number;
  muniBorderStroke: Rgba4;
  muniBorderAccent: Rgba4;
  provBorderOpacity: number;
  provBorderStroke: Rgba4;
  provBorderAccent: Rgba4;
  bordersVisible: boolean;
  bordersOpacity: number;
  bordersStroke: Rgba4;
  bordersAccent: Rgba4;
  faultOpacity: number;
  faultStroke: Rgba4;
  routesVisible: boolean;
  routesOpacity: number;
  routesStroke: Rgba4;
  routesAccent: Rgba4;
  routesSeaStroke: Rgba4;
  coastOpacity: number;
  coastWidthPx: number;
  coastStroke: Rgba4;
  coastSaltStroke: Rgba4;
  frameStroke: Rgba4;
}

export interface ThemeLabelsConfig {
  muniText: Rgba4;
  muniHalo: Rgba4;
  provText: Rgba4;
  provHalo: Rgba4;
  naturalText: Rgba4;
  naturalHalo: Rgba4;
  volcanoText: Rgba4;
  volcanoHalo: Rgba4;
  waterfallText: Rgba4;
  waterfallHalo: Rgba4;
  countryText: Rgba4;
  countryHalo: Rgba4;
  cityText: Rgba4;
  cityHalo: Rgba4;
  ruralText: Rgba4;
  ruralHalo: Rgba4;
}

function createBorderAndRouteLayers(cfg: ThemeLinesConfig): MapLayerSpec[] {
  return [
    {
      id: 'municipality-borders', source: 'municipality-borders', primitive: 'line',
      stencilMode: 'test-mask', visible: false, minZoom: 4, maxZoom: 13.5, opacity: cfg.muniBorderOpacity,
      uniforms: {
        u_lineWidthPx: 2.6, u_taperByScalarA: 0, u_routeMode: 0, u_borderMode: 3,
        u_strokeColor: cfg.muniBorderStroke, u_accentColor: cfg.muniBorderAccent, u_dashPeriod: 0,
      },
    },
    {
      id: 'province-borders', source: 'province-borders', primitive: 'line',
      stencilMode: 'test-mask', visible: false, maxZoom: 13.5, opacity: cfg.provBorderOpacity,
      uniforms: {
        u_lineWidthPx: 3.2, u_taperByScalarA: 0, u_routeMode: 0, u_borderMode: 2,
        u_strokeColor: cfg.provBorderStroke, u_accentColor: cfg.provBorderAccent, u_dashPeriod: 0,
      },
    },
    {
      id: 'borders', source: 'borders', primitive: 'line',
      stencilMode: 'test-mask', visible: cfg.bordersVisible, opacity: cfg.bordersOpacity,
      uniforms: {
        u_lineWidthPx: 3.4, u_taperByScalarA: 0, u_routeMode: 0, u_borderMode: 1,
        u_strokeColor: cfg.bordersStroke, u_accentColor: cfg.bordersAccent, u_dashPeriod: 0,
      },
    },
    {
      id: 'fault-lines', source: 'fault-lines', primitive: 'line',
      visible: false, opacity: cfg.faultOpacity,
      uniforms: {
        u_lineWidthPx: 1.65, u_taperByScalarA: 0, u_routeMode: 0,
        u_strokeColor: cfg.faultStroke, u_dashPeriod: 12,
      },
    },
    {
      id: 'city-streets', source: 'city-streets', primitive: 'line',
      minZoom: 7, visible: true, opacity: 1.0, uniforms: { u_themeMode: cfg.themeMode },
    },
    {
      id: 'routes', source: 'routes', primitive: 'line',
      visible: cfg.routesVisible, opacity: cfg.routesOpacity,
      uniforms: {
        u_lineWidthPx: 1.0, u_taperByScalarA: 0, u_routeMode: 1,
        u_strokeColor: cfg.routesStroke, u_accentColor: cfg.routesAccent, u_seaStrokeColor: cfg.routesSeaStroke, u_dashPeriod: 0,
      },
    },
  ];
}

function createTransitLineLayers(themeMode: 0 | 1 | 2 | 3, railVisible: boolean): MapLayerSpec[] {
  return [
    {
      id: 'city-rail-tracks', source: 'city-rail-tracks', primitive: 'line',
      minZoom: 7, visible: railVisible, opacity: 1.0, uniforms: { u_themeMode: themeMode },
    },
    {
      id: 'rails', source: 'rails', primitive: 'line',
      visible: railVisible, opacity: 0.96,
      uniforms: {
        u_lineWidthPx: 3.8, u_taperByScalarA: 0, u_routeMode: 2,
        u_strokeColor: [0.07, 0.09, 0.12, 0.98], u_accentColor: [0.98, 0.99, 1.0, 0.98],
        u_dashPeriod: 10.5,
      },
    },
    {
      id: 'rail-services', source: 'rail-services', primitive: 'line',
      visible: false, opacity: 0.95,
      uniforms: {
        u_lineWidthPx: 3.0, u_taperByScalarA: 0, u_routeMode: 5,
        u_strokeColor: [0.1, 0.1, 0.1, 1.0], u_dashPeriod: 0,
      },
    },
    {
      id: 'airships', source: 'airships', primitive: 'line',
      visible: false, opacity: 0.96,
      uniforms: {
        u_lineWidthPx: 3.8, u_taperByScalarA: 0, u_routeMode: 3,
        u_strokeColor: [0.0, 0.35, 0.74, 0.98], u_accentColor: [0.97, 0.99, 1.0, 0.98],
        u_dashPeriod: 24,
      },
    },
    {
      id: 'teleportation', source: 'teleportation', primitive: 'line',
      visible: false, opacity: 0.96,
      uniforms: {
        u_lineWidthPx: 4.2, u_taperByScalarA: 0, u_routeMode: 4,
        u_strokeColor: [0.72, 0.0, 0.45, 0.98], u_accentColor: [1.0, 0.96, 0.76, 0.98],
        u_dashPeriod: 18,
      },
    },
  ];
}

function createCoastAndCityStructureLayers(cfg: ThemeLinesConfig): MapLayerSpec[] {
  return [
    {
      id: 'coastlines', source: 'coastlines', primitive: 'line',
      visible: true, opacity: cfg.coastOpacity,
      uniforms: {
        u_lineWidthPx: cfg.coastWidthPx, u_taperByScalarA: 0, u_routeMode: 0, u_protectCoastAux: 1,
        u_strokeColor: cfg.coastStroke, u_saltCoastColor: cfg.coastSaltStroke, u_dashPeriod: 0,
      },
    },
    {
      id: 'map-frame', source: 'map-frame', primitive: 'line',
      visible: true, opacity: 0.95,
      uniforms: {
        u_lineWidthPx: 2.2, u_taperByScalarA: 0, u_routeMode: 0,
        u_strokeColor: cfg.frameStroke, u_dashPeriod: 0,
      },
    },
    {
      id: 'city-walls', source: 'city-walls', primitive: 'line',
      minZoom: 7, visible: true, opacity: 1.0, uniforms: { u_themeMode: cfg.themeMode },
    },
    {
      id: 'city-buildings', source: 'city-buildings', primitive: 'polygon',
      minZoom: 9, visible: true, opacity: 1.0, uniforms: { u_themeMode: cfg.themeMode },
    },
    {
      id: 'city-details', source: 'city-details', primitive: 'line',
      minZoom: 7, visible: true, opacity: 1.0, uniforms: { u_themeMode: cfg.themeMode },
    },
    {
      id: 'city-rail-details', source: 'city-rail-details', primitive: 'line',
      minZoom: 7, visible: cfg.railVisible, opacity: 1.0, uniforms: { u_themeMode: cfg.themeMode },
    },
  ];
}

export function createBorderAndLineLayers(cfg: ThemeLinesConfig): MapLayerSpec[] {
  return [
    ...createBorderAndRouteLayers(cfg),
    ...createTransitLineLayers(cfg.themeMode, cfg.railVisible),
    ...createCoastAndCityStructureLayers(cfg),
  ];
}

export function createLabelAndCellLayers(cfg: ThemeLabelsConfig): MapLayerSpec[] {
  return [
    {
      id: 'municipality-labels', source: 'municipality-labels', primitive: 'symbol',
      visible: false, minZoom: 6, opacity: 0.92,
      uniforms: { u_textColor: cfg.muniText, u_haloColor: cfg.muniHalo },
    },
    {
      id: 'province-labels', source: 'province-labels', primitive: 'symbol',
      visible: false, minZoom: 4, opacity: 0.95,
      uniforms: { u_textColor: cfg.provText, u_haloColor: cfg.provHalo },
    },
    {
      id: 'natural-landmarks', source: 'natural-landmarks', primitive: 'symbol',
      visible: true, opacity: 1.0,
      uniforms: { u_textColor: cfg.naturalText, u_haloColor: cfg.naturalHalo },
    },
    {
      id: 'volcanoes', source: 'volcanoes', primitive: 'symbol',
      visible: true, opacity: 1.0,
      uniforms: { u_textColor: cfg.volcanoText, u_haloColor: cfg.volcanoHalo },
    },
    {
      id: 'waterfall-labels', source: 'waterfall-labels', primitive: 'symbol',
      visible: true, minZoom: 5.5, opacity: 1.0,
      uniforms: { u_textColor: cfg.waterfallText, u_haloColor: cfg.waterfallHalo },
    },
    {
      id: 'country-labels', source: 'country-labels', primitive: 'symbol',
      visible: true, opacity: 1.0,
      uniforms: { u_textColor: cfg.countryText, u_haloColor: cfg.countryHalo },
    },
    {
      id: 'cells', source: 'cells', primitive: 'line',
      visible: false, minZoom: 6, opacity: 0.85,
      uniforms: {
        u_lineWidthPx: 1.0, u_taperByScalarA: 0, u_routeMode: 0,
        u_strokeColor: [0.55, 0.12, 0.45, 1.0], u_dashPeriod: 0,
      },
    },
    {
      id: 'city-labels', source: 'city-labels', primitive: 'symbol',
      visible: true, opacity: 1.0,
      uniforms: { u_textColor: cfg.cityText, u_haloColor: cfg.cityHalo },
    },
    {
      id: 'city-micro-labels', source: 'city-micro-labels', primitive: 'symbol',
      minZoom: 14, visible: true, opacity: 1.0,
      uniforms: { u_textColor: cfg.cityText, u_haloColor: cfg.cityHalo },
    },
    {
      id: 'mines-quarries', source: 'mines-quarries', primitive: 'symbol',
      visible: true, opacity: 1.0,
      uniforms: { u_textColor: cfg.ruralText, u_haloColor: cfg.ruralHalo },
    },
    {
      id: 'rural-sites', source: 'rural-sites', primitive: 'symbol',
      visible: true, opacity: 1.0,
      uniforms: { u_textColor: cfg.ruralText, u_haloColor: cfg.ruralHalo },
    },
  ];
}
