// `getDefaultShadersForPrimitive`, `POSTPROCESS_PASSTHROUGH_FRAGMENT_GLSL`.
import type { PrimitiveKind } from '../style-spec.js';
import { LINE_VERTEX_GLSL } from './line-vertex-glsl.js';
import { POLYGON_DEFAULT_FRAGMENT_GLSL } from './polygon-default-fragment-glsl.js';
import { POLYGON_VERTEX_GLSL, TERRAIN_DEFAULT_FRAGMENT_GLSL, TERRAIN_VERTEX_GLSL } from './relief-hillshade-frag.js';
import { LINE_DEFAULT_FRAGMENT_GLSL, SYMBOL_DEFAULT_FRAGMENT_GLSL, SYMBOL_VERTEX_GLSL } from './symbol-default-fragment-glsl.js';

export const POSTPROCESS_PASSTHROUGH_FRAGMENT_GLSL = `#version 300 es
precision highp float;
uniform sampler2D u_sceneColorTex;
uniform sampler2D u_sceneAuxTex;
in vec2 v_uv;
out vec4 fragColor;
void main() {
  fragColor = texture(u_sceneColorTex, v_uv);
}
`;

export function getDefaultShadersForPrimitive(primitive: PrimitiveKind): { vertex: string; fragment: string } {
  switch (primitive) {
    case 'terrain-field':
      return { vertex: TERRAIN_VERTEX_GLSL, fragment: TERRAIN_DEFAULT_FRAGMENT_GLSL };
    case 'polygon':
      return { vertex: POLYGON_VERTEX_GLSL, fragment: POLYGON_DEFAULT_FRAGMENT_GLSL };
    case 'line':
      return { vertex: LINE_VERTEX_GLSL, fragment: LINE_DEFAULT_FRAGMENT_GLSL };
    case 'symbol':
      return { vertex: SYMBOL_VERTEX_GLSL, fragment: SYMBOL_DEFAULT_FRAGMENT_GLSL };
  }
}
