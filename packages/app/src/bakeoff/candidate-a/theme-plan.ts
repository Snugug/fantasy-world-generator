import type { BakeoffStyleId, SliceLayerId } from '../types.js';

export type Vec2 = readonly [number, number];
export type Vec4 = readonly [number, number, number, number];

export type StencilMode =
  | 'none'
  | 'write-mask'
  | 'clear-mask'
  | 'test-mask'
  | 'write-water-mask'
  | 'test-water-mask';

export type ShaderFamily =
  | 'terrain-hillshade'
  | 'terrain-parchment'
  | 'polygon'
  | 'river-water'
  | 'river-bar'
  | 'line'
  | 'city-polygon'
  | 'city-line'
  | 'symbol';

export type PostProcessKind = 'coastal-shelf' | 'parchment-grain';

export interface ThemeGlobals {
  readonly backgroundColor: Vec4;
  readonly sunDir: Vec2;
  readonly grainStrength: number;
  readonly vignetteStrength: number;
  readonly oceanBgColor: Vec4;
  readonly oceanColor: Vec4;
  readonly lakeColor: Vec4;
  readonly saltLakeColor: Vec4;
  readonly shallowTint: Vec4;
}

export interface LayerPassSpec {
  readonly id: SliceLayerId;
  readonly isTerrain: boolean;
  readonly shader: ShaderFamily;
  readonly stencil: StencilMode;
  readonly minZoom: number;
  readonly maxZoom: number;
  readonly opacity: number;
  readonly roadPass: number;
  /** `null` for non-symbols; `true` = ocean pass (`stencil == 0`, aux on), `false` = land pass (`stencil == 1`, aux off). */
  readonly symbolOceanPass: boolean | null;
  readonly params0: Vec4;
  readonly params1: Vec4;
  readonly colorA: Vec4;
  readonly colorB: Vec4;
  readonly colorC: Vec4;
  readonly extra: Vec4;
}

interface ThemePalette {
  readonly globals: ThemeGlobals;
  readonly landmass: Vec4;
  readonly politiesOpacity: number;
  readonly terrainOpacity: number;
  readonly riverColor: Vec4;
  readonly riverOpacity: number;
  readonly gravelBar: Vec4;
  readonly borderStroke: Vec4;
  readonly borderAccent: Vec4;
  readonly borderOpacity: number;
  readonly routeStroke: Vec4;
  readonly routeSeaStroke: Vec4;
  readonly routeOpacity: number;
  readonly coastWidth: number;
  readonly coastOpacity: number;
  readonly coastStroke: Vec4;
  readonly coastSaltStroke: Vec4;
  readonly frameStroke: Vec4;
  readonly labelText: Vec4;
  readonly labelHalo: Vec4;
}

const ZERO4: Vec4 = [0, 0, 0, 0];
const ONE4: Vec4 = [1, 1, 1, 1];

const CLEAN_ATLAS_PALETTE: ThemePalette = {
  globals: {
    backgroundColor: [0.082, 0.098, 0.125, 1.0],
    sunDir: [-0.62, -0.58],
    grainStrength: 0.0,
    vignetteStrength: 0.0,
    oceanBgColor: [0.33, 0.47, 0.66, 1.0],
    oceanColor: [0.33, 0.47, 0.66, 1.0],
    lakeColor: [0.36, 0.53, 0.74, 1.0],
    saltLakeColor: [0.50, 0.72, 0.71, 1.0],
    shallowTint: [0.46, 0.68, 0.80, 1.0],
  },
  landmass: [0.965, 0.953, 0.922, 1.0],
  politiesOpacity: 0.44,
  terrainOpacity: 0.92,
  riverColor: [0.24, 0.45, 0.68, 1.0],
  riverOpacity: 0.94,
  gravelBar: [0.77, 0.74, 0.66, 1.0],
  borderStroke: [0.28, 0.16, 0.22, 0.94],
  borderAccent: [0.97, 0.96, 0.93, 0.42],
  borderOpacity: 0.92,
  routeStroke: [0.62, 0.36, 0.16, 0.9],
  routeSeaStroke: [0.88, 0.94, 1.0, 0.62],
  routeOpacity: 0.82,
  coastWidth: 1.25,
  coastOpacity: 0.95,
  coastStroke: [0.18, 0.27, 0.38, 1.0],
  coastSaltStroke: [0.20, 0.35, 0.37, 1.0],
  frameStroke: [0.24, 0.3, 0.38, 1.0],
  labelText: [0.08, 0.1, 0.14, 1.0],
  labelHalo: [0.99, 0.99, 0.97, 0.98],
};

const PARCHMENT_PALETTE: ThemePalette = {
  globals: {
    backgroundColor: [0.133, 0.11, 0.086, 1.0],
    sunDir: [-0.65, -0.55],
    grainStrength: 0.022,
    vignetteStrength: 0.26,
    oceanBgColor: [0.835, 0.78, 0.639, 1.0],
    oceanColor: [0.835, 0.78, 0.639, 1.0],
    lakeColor: [0.604, 0.69, 0.678, 1.0],
    saltLakeColor: [0.735, 0.775, 0.695, 1.0],
    shallowTint: [0.58, 0.66, 0.62, 1.0],
  },
  landmass: [0.945, 0.898, 0.776, 1.0],
  politiesOpacity: 0.30,
  terrainOpacity: 0.94,
  riverColor: [0.36, 0.50, 0.54, 1.0],
  riverOpacity: 0.92,
  gravelBar: [0.84, 0.77, 0.63, 1.0],
  borderStroke: [0.32, 0.16, 0.13, 0.92],
  borderAccent: [0.95, 0.9, 0.78, 0.44],
  borderOpacity: 0.90,
  routeStroke: [0.48, 0.27, 0.14, 0.88],
  routeSeaStroke: [0.34, 0.25, 0.17, 0.56],
  routeOpacity: 0.85,
  coastWidth: 1.45,
  coastOpacity: 0.94,
  coastStroke: [0.227, 0.165, 0.102, 1.0],
  coastSaltStroke: [0.28, 0.24, 0.16, 1.0],
  frameStroke: [0.3, 0.22, 0.14, 1.0],
  labelText: [0.11, 0.07, 0.03, 1.0],
  labelHalo: [0.97, 0.94, 0.85, 0.98],
};

function getPalette(styleId: BakeoffStyleId): ThemePalette {
  return styleId === 'fantasy-parchment' ? PARCHMENT_PALETTE : CLEAN_ATLAS_PALETTE;
}

export function getThemeGlobals(styleId: BakeoffStyleId): ThemeGlobals {
  return getPalette(styleId).globals;
}

export function getThemeModeU32(styleId: BakeoffStyleId): number {
  return styleId === 'fantasy-parchment' ? 1 : 0;
}

export function getPostProcessKind(styleId: BakeoffStyleId): PostProcessKind {
  return styleId === 'fantasy-parchment' ? 'parchment-grain' : 'coastal-shelf';
}

export function isPassVisibleAtZoom(pass: LayerPassSpec, zoom: number): boolean {
  return zoom >= pass.minZoom && zoom <= pass.maxZoom;
}

function makePass(
  id: SliceLayerId,
  shader: ShaderFamily,
  stencil: StencilMode,
  minZoom: number,
  opacity: number,
  overrides: Partial<LayerPassSpec> = {},
): LayerPassSpec {
  return {
    id,
    isTerrain: id === 'terrain',
    shader,
    stencil,
    minZoom,
    maxZoom: 99.0,
    opacity,
    roadPass: 0,
    symbolOceanPass: null,
    params0: ZERO4,
    params1: ZERO4,
    colorA: ONE4,
    colorB: ZERO4,
    colorC: ZERO4,
    extra: ZERO4,
    ...overrides,
  };
}

function pushBaseAndHydrology(out: LayerPassSpec[], styleId: BakeoffStyleId, p: ThemePalette): void {
  const terrainShader: ShaderFamily =
    styleId === 'fantasy-parchment' ? 'terrain-parchment' : 'terrain-hillshade';
  out.push(
    makePass('map-ocean', 'polygon', 'none', 0, 1, { params1: [0, 0, 1, 0], colorA: p.globals.oceanBgColor }),
    makePass('landmass', 'polygon', 'write-mask', 0, 1, { params1: [0, 0, 2, 0], colorA: p.landmass }),
    makePass('polities', 'polygon', 'test-mask', 0, p.politiesOpacity, { params0: [1, 0, 0, 0] }),
    makePass('terrain', terrainShader, 'test-mask', 0, p.terrainOpacity, { extra: [260, 260, 0, 0] }),
    makePass('city-ground', 'city-polygon', 'test-mask', 7, 1),
    makePass('city-rail-ground', 'city-polygon', 'test-mask', 7, 1),
    makePass('lakes', 'polygon', 'clear-mask', 0, 1, {
      params0: [2, 0, 0, 0],
      params1: [0, 0, 3, 0],
      colorA: p.globals.lakeColor,
      colorB: p.globals.saltLakeColor,
    }),
    makePass('rivers', 'line', 'write-water-mask', 0, p.riverOpacity, {
      params0: [1.15, 0, 0, 0],
      params1: [1, 0, 0, 0],
      colorA: p.riverColor,
    }),
    makePass('river-water', 'river-water', 'write-water-mask', 0, 1, { colorA: p.riverColor }),
    makePass('river-bars', 'river-bar', 'test-mask', 6.2, 0.94, { colorA: p.gravelBar }),
    makePass('city-water', 'city-polygon', 'none', 7, 1),
  );
}

function pushBordersAndTransport(out: LayerPassSpec[], p: ThemePalette): void {
  out.push(
    makePass('borders', 'line', 'test-mask', 0, p.borderOpacity, {
      params0: [3.4, 0, 0, 1],
      colorA: p.borderStroke,
      colorC: p.borderAccent,
    }),
  );
  for (const roadPass of [1, 2, 3]) {
    out.push(
      makePass('city-streets', 'city-line', 'none', 7, 1, { roadPass, params0: [0, 0, roadPass, 0] }),
    );
  }
  for (const roadPass of [1, 2]) {
    out.push(
      makePass('routes', 'line', 'none', 0, p.routeOpacity, {
        roadPass,
        params0: [1, 1, roadPass, 0],
        colorA: p.routeStroke,
        colorB: p.routeSeaStroke,
      }),
    );
  }
  for (const roadPass of [4, 5, 6]) {
    out.push(
      makePass('city-rail-tracks', 'city-line', 'none', 7, 1, { roadPass, params0: [0, 0, roadPass, 0] }),
      makePass('rails', 'line', 'none', 0, 0.96, {
        roadPass,
        params0: [3.8, 2, roadPass, 0],
        params1: [0, 10.5, 0, 0],
        colorA: [0.07, 0.09, 0.12, 0.98],
        colorC: [0.98, 0.99, 1.0, 0.98],
      }),
    );
  }
  out.push(
    makePass('coastlines', 'line', 'none', 0, p.coastOpacity, {
      params0: [p.coastWidth, 0, 0, 0],
      params1: [0, 0, 1, 0],
      colorA: p.coastStroke,
      colorB: p.coastSaltStroke,
    }),
    makePass('map-frame', 'line', 'none', 0, 0.95, {
      params0: [2.2, 0, 0, 0],
      colorA: p.frameStroke,
    }),
  );
}

function pushStructuresAndSymbols(out: LayerPassSpec[], p: ThemePalette): void {
  out.push(
    makePass('city-walls', 'city-line', 'none', 7, 1),
    makePass('city-buildings', 'city-polygon', 'none', 9, 1),
  );
  const symbolSpecs: ReadonlyArray<[SliceLayerId, number]> = [
    ['country-labels', 0],
    ['city-labels', 0],
    ['city-micro-labels', 14],
  ];
  for (const [id, minZoom] of symbolSpecs) {
    for (const isOcean of [true, false]) {
      out.push(
        makePass(id, 'symbol', 'none', minZoom, 1, {
          symbolOceanPass: isOcean,
          params1: [0, 0, 0, isOcean ? 1 : 0],
          colorA: p.labelText,
          colorB: p.labelHalo,
        }),
      );
    }
  }
}

/** Builds the exact 33-pass representative-slice draw plan matching `bakeoff_runtime/theme.rs`. */
export function buildSliceDrawPlan(styleId: BakeoffStyleId): LayerPassSpec[] {
  const p = getPalette(styleId);
  const out: LayerPassSpec[] = [];
  pushBaseAndHydrology(out, styleId, p);
  pushBordersAndTransport(out, p);
  pushStructuresAndSymbols(out, p);
  return out;
}
