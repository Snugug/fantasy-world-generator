import type { MapLayerSpec } from './types.js';

export type Rgba4 = [number, number, number, number];

export interface RiverThemePalette {
  riverColor: Rgba4;
  oceanColor: Rgba4;
  lakeColor: Rgba4;
  saltLakeColor: Rgba4;
  shallowTint: Rgba4;
  gravelBarColor: Rgba4;
  waterfallShadowColor: Rgba4;
  waterfallFoamColor: Rgba4;
  riverOpacity?: number;
}

export interface ThemeOverlayConfig {
  themeMode: 0 | 1 | 2 | 3;
  railVisible: boolean;
  oceanFill: Rgba4;
  landFill: Rgba4;
  includeHypsometricTint?: boolean;
  biomesVisible: boolean;
  biomesOpacity: number;
  politiesVisible: boolean;
  politiesOpacity: number;
  provincesOpacity: number;
  municipalitiesOpacity: number;
  thematicOpacity: number;
  landUseOpacity: number;
  seismicOpacity: number;
  terrainOpacity: number;
  riverPalette: RiverThemePalette;
}

function createGroundLayers(cfg: ThemeOverlayConfig): MapLayerSpec[] {
  const layers: MapLayerSpec[] = [
    {
      id: 'map-ocean',
      source: 'map-ocean',
      primitive: 'polygon',
      stencilMode: 'none',
      visible: true,
      opacity: 1.0,
      uniforms: {
        u_useCategoryPalette: 0,
        u_useBiomePalette: 0,
        u_writeOceanAux: 1,
        u_writeLandAux: 0,
        u_clearLandAux: 0,
        u_fillColor: cfg.oceanFill,
      },
    },
    {
      id: 'landmass',
      source: 'landmass',
      primitive: 'polygon',
      stencilMode: 'write-mask',
      visible: true,
      opacity: 1.0,
      uniforms: {
        u_useCategoryPalette: 0,
        u_useBiomePalette: 0,
        u_writeLandAux: 1,
        u_clearLandAux: 0,
        u_fillColor: cfg.landFill,
      },
    },
  ];
  if (cfg.includeHypsometricTint) {
    layers.push({
      id: 'hypsometric-tint',
      source: 'terrain',
      primitive: 'terrain-field',
      stencilMode: 'test-mask',
      visible: true,
      opacity: 1.0,
    });
  }
  return layers;
}

function createSubdivisionLayers(cfg: ThemeOverlayConfig): MapLayerSpec[] {
  return [
    {
      id: 'biomes',
      source: 'biomes',
      primitive: 'polygon',
      stencilMode: 'test-mask',
      visible: cfg.biomesVisible,
      opacity: cfg.biomesOpacity,
      uniforms: { u_useBiomePalette: 1, u_useCategoryPalette: 0, u_fillColor: [1, 1, 1, 1] },
    },
    {
      id: 'polities',
      source: 'polities',
      primitive: 'polygon',
      stencilMode: 'test-mask',
      visible: cfg.politiesVisible,
      opacity: cfg.politiesOpacity,
      uniforms: { u_useCategoryPalette: 1, u_useBiomePalette: 0, u_fillColor: [1, 1, 1, 1] },
    },
    {
      id: 'provinces',
      source: 'provinces',
      primitive: 'polygon',
      stencilMode: 'test-mask',
      visible: false,
      opacity: cfg.provincesOpacity,
      uniforms: {
        u_useSubdivisionTint: 1, u_useCategoryPalette: 0, u_useBiomePalette: 0,
        u_useReligionPalette: 0, u_useLanguagePalette: 0, u_fillColor: [1, 1, 1, 1],
      },
    },
    {
      id: 'municipalities',
      source: 'municipalities',
      primitive: 'polygon',
      stencilMode: 'test-mask',
      visible: false,
      opacity: cfg.municipalitiesOpacity,
      uniforms: {
        u_useSubdivisionTint: 2, u_useCategoryPalette: 0, u_useBiomePalette: 0,
        u_useReligionPalette: 0, u_useLanguagePalette: 0, u_fillColor: [1, 1, 1, 1],
      },
    },
  ];
}

function thematicPolygonLayer(
  id: string,
  opacity: number,
  uniforms: Record<string, number | number[]>,
  extra: Partial<MapLayerSpec> = {},
): MapLayerSpec {
  return {
    id,
    source: id,
    primitive: 'polygon',
    stencilMode: 'test-mask',
    visible: false,
    opacity,
    ...extra,
    uniforms,
  };
}

function createThematicLayers(cfg: ThemeOverlayConfig): MapLayerSpec[] {
  return [
    thematicPolygonLayer('religions', cfg.thematicOpacity, {
      u_useReligionPalette: 1, u_useLanguagePalette: 0, u_useCulturePalette: 0,
      u_useCategoryPalette: 0, u_useBiomePalette: 0, u_fillColor: [1, 1, 1, 1],
    }),
    thematicPolygonLayer('languages', cfg.thematicOpacity, {
      u_useLanguagePalette: 1, u_useReligionPalette: 0, u_useCulturePalette: 0,
      u_useCategoryPalette: 0, u_useBiomePalette: 0, u_fillColor: [1, 1, 1, 1],
    }),
    thematicPolygonLayer('cultures', cfg.thematicOpacity, {
      u_useCulturePalette: 1, u_useLanguagePalette: 0, u_useReligionPalette: 0,
      u_useCategoryPalette: 0, u_useBiomePalette: 0, u_fillColor: [1, 1, 1, 1],
    }),
    thematicPolygonLayer(
      'land-use',
      cfg.landUseOpacity,
      {
        u_useLandUsePalette: 1, u_useCulturePalette: 0, u_useLanguagePalette: 0,
        u_useReligionPalette: 0, u_useCategoryPalette: 0, u_useBiomePalette: 0,
        u_fillColor: [1, 1, 1, 1],
      },
      { maxZoom: 12.5 },
    ),
    thematicPolygonLayer(
      'seismic-zones',
      cfg.seismicOpacity,
      {
        u_useSeismicPalette: 1, u_useReligionPalette: 0, u_useCategoryPalette: 0,
        u_useBiomePalette: 0, u_fillColor: [1, 1, 1, 1],
      },
      { stencilMode: 'none' },
    ),
  ];
}

function createTerrainAndCityBaseLayers(cfg: ThemeOverlayConfig): MapLayerSpec[] {
  return [
    {
      id: 'terrain',
      source: 'terrain',
      primitive: 'terrain-field',
      stencilMode: 'test-mask',
      visible: true,
      opacity: cfg.terrainOpacity,
    },
    {
      id: 'city-ground',
      source: 'city-ground',
      primitive: 'polygon',
      stencilMode: 'test-mask',
      minZoom: 7,
      visible: true,
      opacity: 1.0,
      uniforms: { u_themeMode: cfg.themeMode },
    },
    {
      id: 'city-rail-ground',
      source: 'city-rail-ground',
      primitive: 'polygon',
      stencilMode: 'test-mask',
      minZoom: 7,
      visible: cfg.railVisible,
      opacity: 1.0,
      uniforms: { u_themeMode: cfg.themeMode },
    },
  ];
}

function createHydrologyLayers(themeMode: 0 | 1 | 2 | 3, p: RiverThemePalette): MapLayerSpec[] {
  return [
    {
      id: 'lakes', source: 'lakes', primitive: 'polygon', stencilMode: 'clear-mask',
      visible: true, opacity: 1.0,
      uniforms: {
        u_useCategoryPalette: 0, u_useBiomePalette: 0, u_useLakeSalinity: 1,
        u_clearLandAux: 1, u_fillColor: p.lakeColor, u_saltLakeColor: p.saltLakeColor,
      },
    },
    {
      id: 'rivers', source: 'rivers', primitive: 'line', stencilMode: 'write-water-mask',
      visible: true, opacity: p.riverOpacity ?? 0.94,
      uniforms: {
        u_lineWidthPx: 1.15, u_taperByScalarA: 1, u_routeMode: 0,
        u_strokeColor: p.riverColor, u_oceanColor: p.oceanColor,
        u_lakeColor: p.lakeColor, u_saltLakeColor: p.saltLakeColor, u_dashPeriod: 0,
      },
    },
    {
      id: 'river-water', source: 'river-water', primitive: 'polygon', stencilMode: 'write-water-mask',
      visible: true, opacity: 1.0,
      uniforms: {
        u_waterColor: p.riverColor, u_oceanColor: p.oceanColor,
        u_lakeColor: p.lakeColor, u_saltLakeColor: p.saltLakeColor, u_shallowTint: p.shallowTint,
      },
    },
    {
      id: 'river-bars', source: 'river-bars', primitive: 'polygon', stencilMode: 'test-mask',
      visible: true, minZoom: 6.2, opacity: 0.94,
      uniforms: { u_fillColor: p.gravelBarColor },
    },
    {
      id: 'city-water', source: 'city-water', primitive: 'polygon',
      minZoom: 7, visible: true, opacity: 1.0,
      uniforms: { u_themeMode: themeMode },
    },
    {
      id: 'waterfalls', source: 'waterfalls', primitive: 'line', stencilMode: 'test-water-mask',
      visible: true, minZoom: 5.0, opacity: 0.96,
      uniforms: {
        u_lineWidthPx: 1.4, u_taperByScalarA: 1, u_routeMode: 6,
        u_strokeColor: p.waterfallShadowColor, u_accentColor: p.waterfallFoamColor, u_dashPeriod: 0,
      },
    },
  ];
}

export function createBaseAndHydrologyLayers(cfg: ThemeOverlayConfig): MapLayerSpec[] {
  return [
    ...createGroundLayers(cfg),
    ...createSubdivisionLayers(cfg),
    ...createThematicLayers(cfg),
    ...createTerrainAndCityBaseLayers(cfg),
    ...createHydrologyLayers(cfg.themeMode, cfg.riverPalette),
  ];
}
