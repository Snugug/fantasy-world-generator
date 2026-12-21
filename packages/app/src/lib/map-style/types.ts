export type { ViewportInsets } from '../renderer/camera.js';

export type PrimitiveKind = 'terrain-field' | 'polygon' | 'line' | 'symbol';

export type StencilMode =
  | 'none'
  | 'write-mask'
  | 'test-mask'
  | 'clear-mask'
  | 'write-water-mask'
  | 'test-water-mask';

export interface MapLayerSpec {
  id: string;
  source: string;
  primitive: PrimitiveKind;
  stencilMode?: StencilMode;
  minZoom?: number;
  maxZoom?: number;
  visible?: boolean;
  opacity?: number;
  uniforms?: Record<string, number | number[]>;
}

export type StyleLayerSpec = MapLayerSpec;

export interface PostProcessSpec {
  id: string;
  enabled?: boolean;
  uniforms?: Record<string, number | number[]>;
}

export type PostProcessPassSpec = PostProcessSpec;

export interface MapStyleSpec {
  id: string;
  name: string;
  backgroundColor: [number, number, number, number];
  globals?: Record<string, number | number[]>;
  layers: MapLayerSpec[];
  postProcess?: PostProcessSpec[];
  /** True when the style requires continuous per-frame animation (always `false` for built-in styles). */
  animated?: boolean;
}
