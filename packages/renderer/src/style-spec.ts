export type PrimitiveKind = 'terrain-field' | 'polygon' | 'line' | 'symbol';

export type StencilMode =
  | 'none'
  | 'write-mask'
  | 'test-mask'
  | 'clear-mask'
  | 'write-water-mask'
  | 'test-water-mask';

export interface MapStyleSpec {
  id: string;
  name: string;
  backgroundColor: [number, number, number, number];
  globals?: Record<string, number | number[]>;
  layers: StyleLayerSpec[];
  postProcess?: PostProcessPassSpec[];
}

export interface StyleLayerSpec {
  id: string;
  source: string;
  primitive: PrimitiveKind;
  stencilMode?: StencilMode;
  minZoom?: number;
  maxZoom?: number;
  visible?: boolean;
  opacity?: number;
  uniforms?: Record<string, number | number[]>;
  vertexShader?: string;
  fragmentShader?: string;
}

export interface PostProcessPassSpec {
  id: string;
  enabled?: boolean;
  uniforms?: Record<string, number | number[]>;
  fragmentShader: string;
}

export interface ShaderDiagnostic {
  passId: string;
  stage: 'vertex' | 'fragment' | 'link';
  line: number | null;
  message: string;
}
