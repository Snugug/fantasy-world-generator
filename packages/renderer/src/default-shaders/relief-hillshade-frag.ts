// `POLITY_COLOR_GLSL`, `SUBDIVISION_SHIFT_GLSL`, `RELIGION_COLOR_GLSL`, `LANGUAGE_COLOR_GLSL`, `CULTURE_COLOR_GLSL`, `LAND_USE_COLOR_GLSL` and what goes with them.
import {
  CULTURE_PALETTE_RGB,
  LANGUAGE_PALETTE_RGB,
  POLITY_FILL_PALETTE_RGB,
  RELIGION_PALETTE_RGB,
  RURAL_LAND_USE_PALETTE_RGB,
  SUBDIVISION_TINT_SHIFTS_RGB,
} from '@fantasy-maps/core';

export const POLITY_COLOR_GLSL = POLITY_FILL_PALETTE_RGB.map(
  ([r, g, b], idx) =>
    idx < POLITY_FILL_PALETTE_RGB.length - 1
      ? `  if (idx == ${idx}) return vec3(${r.toFixed(4)}, ${g.toFixed(4)}, ${b.toFixed(4)});`
      : `  return vec3(${r.toFixed(4)}, ${g.toFixed(4)}, ${b.toFixed(4)});`,
).join('\n');

export const SUBDIVISION_SHIFT_GLSL = SUBDIVISION_TINT_SHIFTS_RGB.map(
  ([r, g, b], idx) =>
    idx < SUBDIVISION_TINT_SHIFTS_RGB.length - 1
      ? `  if (t == ${idx}) shift = vec3(${r.toFixed(4)}, ${g.toFixed(4)}, ${b.toFixed(4)});`
      : `  else shift = vec3(${r.toFixed(4)}, ${g.toFixed(4)}, ${b.toFixed(4)});`,
).join('\n');

export const RELIGION_COLOR_GLSL = RELIGION_PALETTE_RGB.map(
  ([r, g, b], idx) =>
    idx < RELIGION_PALETTE_RGB.length - 1
      ? `  if (idx == ${idx}) return vec3(${r.toFixed(4)}, ${g.toFixed(4)}, ${b.toFixed(4)});`
      : `  return vec3(${r.toFixed(4)}, ${g.toFixed(4)}, ${b.toFixed(4)});`,
).join('\n');

export const LANGUAGE_COLOR_GLSL = LANGUAGE_PALETTE_RGB.map(
  ([r, g, b], idx) =>
    idx < LANGUAGE_PALETTE_RGB.length - 1
      ? `  if (idx == ${idx}) return vec3(${r.toFixed(4)}, ${g.toFixed(4)}, ${b.toFixed(4)});`
      : `  return vec3(${r.toFixed(4)}, ${g.toFixed(4)}, ${b.toFixed(4)});`,
).join('\n');

export const CULTURE_COLOR_GLSL = CULTURE_PALETTE_RGB.map(
  ([r, g, b], idx) =>
    idx < CULTURE_PALETTE_RGB.length - 1
      ? `  if (idx == ${idx}) return vec3(${r.toFixed(4)}, ${g.toFixed(4)}, ${b.toFixed(4)});`
      : `  return vec3(${r.toFixed(4)}, ${g.toFixed(4)}, ${b.toFixed(4)});`,
).join('\n');

export const LAND_USE_COLOR_GLSL = RURAL_LAND_USE_PALETTE_RGB.map(
  ([r, g, b], idx) =>
    idx < RURAL_LAND_USE_PALETTE_RGB.length - 1
      ? `  if (idx == ${idx}) return vec3(${r.toFixed(4)}, ${g.toFixed(4)}, ${b.toFixed(4)});`
      : `  return vec3(${r.toFixed(4)}, ${g.toFixed(4)}, ${b.toFixed(4)});`,
).join('\n');

export const TERRAIN_VERTEX_GLSL = `#version 300 es
uniform sampler2D u_terrainTex;
layout(location = 0) in vec2 a_unitQuad;
out vec2 v_texUv;
void main() {
  vec2 texDim = vec2(textureSize(u_terrainTex, 0));
  v_texUv = (a_unitQuad * (texDim - 2.0) + 1.0) / max(texDim, vec2(2.0));
  gl_Position = u_tileMatrix * vec4(a_unitQuad * 4096.0, 0.0, 1.0);
}
`;

export const TERRAIN_DEFAULT_FRAGMENT_GLSL = `#version 300 es
precision highp float;
uniform sampler2D u_terrainTex;
uniform vec3 u_landLowColor;
uniform vec3 u_landHighColor;
uniform vec3 u_oceanDeepColor;
uniform vec3 u_oceanShallowColor;
uniform vec2 u_sunDir;
in vec2 v_texUv;
layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outAux;
void main() {
  vec2 texDim = vec2(textureSize(u_terrainTex, 0));
  float interior = max(texDim.x - 2.0, 1.0);
  // Neighbour samples on texel centres inside the texture (its skirt included), the slope divided by
  // their true spacing: at a tile's edge the outer sample would otherwise clamp half a texel short
  // and the slope read a quarter too gentle, drawing a seam along every tile edge.
  vec2 tcPx = v_texUv * texDim;
  float uL = max(tcPx.x - 1.0, 0.5) / texDim.x;
  float uR = min(tcPx.x + 1.0, texDim.x - 0.5) / texDim.x;
  float vT = max(tcPx.y - 1.0, 0.5) / texDim.y;
  float vB = min(tcPx.y + 1.0, texDim.y - 0.5) / texDim.y;
  float spanX = max((uR - uL) * texDim.x, 1e-3);
  float spanY = max((vB - vT) * texDim.y, 1e-3);

  float hTL = texture(u_terrainTex, vec2(uL, vT)).r;
  float hT  = texture(u_terrainTex, vec2(v_texUv.x, vT)).r;
  float hTR = texture(u_terrainTex, vec2(uR, vT)).r;
  float hL  = texture(u_terrainTex, vec2(uL, v_texUv.y)).r;
  float hC  = texture(u_terrainTex, v_texUv).r;
  float hR  = texture(u_terrainTex, vec2(uR, v_texUv.y)).r;
  float hBL = texture(u_terrainTex, vec2(uL, vB)).r;
  float hB  = texture(u_terrainTex, vec2(v_texUv.x, vB)).r;
  float hBR = texture(u_terrainTex, vec2(uR, vB)).r;

  float sobelX = ((hTL + 2.0 * hL + hBL) - (hTR + 2.0 * hR + hBR)) * (0.125 * interior) * (2.0 / spanX);
  float sobelY = ((hTL + 2.0 * hT + hTR) - (hBL + 2.0 * hB + hBR)) * (0.125 * interior) * (2.0 / spanY);

  float tileZ = u_tileCoord.x;
  // Elevation change per texel to slope: texels halve with each zoom, unclamped so the relief is
  // the ground's true steepness at every zoom (owner, 2026-11-20: relief must be accurate).
  float zoomScale = exp2(tileZ - 4.0);

  vec2 demSlope = vec2(sobelX, sobelY) * 0.000011 * zoomScale;

  // Shaded from the elevation alone: relief shows what is there (owner, 2026-11-20: no decorative peaks).
  vec3 normal = normalize(vec3(demSlope, 1.0));
  vec2 sunXY = length(u_sunDir) > 0.001 ? u_sunDir : vec2(-0.62, -0.58);
  vec3 L1 = normalize(vec3(sunXY, 0.58));
  vec3 L2 = normalize(vec3(-sunXY.y, sunXY.x, 0.72));
  float shade = clamp((dot(normal, L1) * 0.75 + dot(normal, L2) * 0.25) * 0.72 + 0.56, 0.42, 1.22);
  float slope = clamp(1.0 - normal.z, 0.0, 1.0);

  vec3 col;
  if (hC < 0.0) {
    float depthT = clamp(-hC / 3200.0, 0.0, 1.0);
    col = mix(u_oceanShallowColor, u_oceanDeepColor, depthT);
  } else {
    float elevT = clamp(hC / 2800.0, 0.0, 1.0);
    col = mix(u_landLowColor, u_landHighColor, elevT) * shade;
  }

  outColor = vec4(col, u_layerOpacity);
  outAux = vec4(clamp((hC + 4000.0) / 9000.0, 0.0, 1.0), hC >= 0.0 ? 1.0 : 0.0, slope, 1.0);
}
`;

export const RELIEF_HILLSHADE_FRAG = `#version 300 es
precision highp float;
uniform sampler2D u_terrainTex;
uniform vec2 u_sunDir;
in vec2 v_texUv;
layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outAux;
void main() {
  vec2 texDim = vec2(textureSize(u_terrainTex, 0));
  float interior = max(texDim.x - 2.0, 1.0);
  // Neighbour samples on texel centres inside the texture (its skirt included), the slope divided by
  // their true spacing: at a tile's edge the outer sample would otherwise clamp half a texel short
  // and the slope read a quarter too gentle, drawing a seam along every tile edge.
  vec2 tcPx = v_texUv * texDim;
  float uL = max(tcPx.x - 1.0, 0.5) / texDim.x;
  float uR = min(tcPx.x + 1.0, texDim.x - 0.5) / texDim.x;
  float vT = max(tcPx.y - 1.0, 0.5) / texDim.y;
  float vB = min(tcPx.y + 1.0, texDim.y - 0.5) / texDim.y;
  float spanX = max((uR - uL) * texDim.x, 1e-3);
  float spanY = max((vB - vT) * texDim.y, 1e-3);

  float hTL = max(0.0, texture(u_terrainTex, vec2(uL, vT)).r);
  float hT  = max(0.0, texture(u_terrainTex, vec2(v_texUv.x, vT)).r);
  float hTR = max(0.0, texture(u_terrainTex, vec2(uR, vT)).r);
  float hL  = max(0.0, texture(u_terrainTex, vec2(uL, v_texUv.y)).r);
  float h   = max(0.0, texture(u_terrainTex, v_texUv).r);
  float hR  = max(0.0, texture(u_terrainTex, vec2(uR, v_texUv.y)).r);
  float hBL = max(0.0, texture(u_terrainTex, vec2(uL, vB)).r);
  float hB  = max(0.0, texture(u_terrainTex, vec2(v_texUv.x, vB)).r);
  float hBR = max(0.0, texture(u_terrainTex, vec2(uR, vB)).r);

  float sobelX = ((hTL + 2.0 * hL + hBL) - (hTR + 2.0 * hR + hBR)) * (0.125 * interior) * (2.0 / spanX);
  float sobelY = ((hTL + 2.0 * hT + hTR) - (hBL + 2.0 * hB + hBR)) * (0.125 * interior) * (2.0 / spanY);

  float tileZ = u_tileCoord.x;
  // Elevation change per texel to slope: texels halve with each zoom, unclamped so the relief is
  // the ground's true steepness at every zoom (owner, 2026-11-20: relief must be accurate).
  float zoomScale = exp2(tileZ - 4.0);

  vec2 demSlope = vec2(sobelX, sobelY) * 0.0000115 * zoomScale;

  // Shaded from the elevation alone: relief shows what is there (owner, 2026-11-20: no decorative peaks).
  vec3 normal = normalize(vec3(demSlope, 1.0));
  vec2 sunXY = length(u_sunDir) > 0.001 ? u_sunDir : vec2(-0.62, -0.58);
  vec3 L1 = normalize(vec3(sunXY, 0.58));
  vec3 L2 = normalize(vec3(-sunXY.y, sunXY.x, 0.72));

  float slope = clamp(1.0 - normal.z, 0.0, 1.0);
  float flatRef = L1.z * 0.75 + L2.z * 0.25;
  float illum = dot(normal, L1) * 0.75 + dot(normal, L2) * 0.25 - flatRef;

  float shadow = clamp(-illum * 1.65 + slope * 0.75, 0.0, 1.0) * smoothstep(60.0, 520.0, h);
  float highlight = clamp(illum * 1.45, 0.0, 1.0) * smoothstep(180.0, 950.0, h) * smoothstep(0.03, 0.22, slope);
  float alpine = smoothstep(2450.0, 3250.0, h) * 0.38;

  vec3 shadowCol = vec3(0.055, 0.075, 0.110);
  vec3 sunCol = vec3(1.0, 0.985, 0.930);
  vec3 snowCol = vec3(0.98, 0.99, 1.0);
  vec3 lightCol = mix(sunCol, snowCol, clamp(alpine * 2.4, 0.0, 1.0));

  float shadowA = shadow * 0.68;
  float lightA = clamp(highlight * 0.48 + alpine * (0.45 + 0.55 * clamp(illum + 0.35, 0.0, 1.0)), 0.0, 0.70);

  float totalA = lightA + shadowA * (1.0 - lightA);
  vec3 totalRgb = totalA > 0.0001 ? (lightCol * lightA + shadowCol * shadowA * (1.0 - lightA)) / totalA : shadowCol;

  outColor = vec4(totalRgb, totalA * u_layerOpacity);
  outAux = vec4(0.0, 0.0, 0.0, 0.0);
}
`;

export const COASTAL_SHELF_FRAG = `#version 300 es
precision highp float;
uniform sampler2D u_sceneColorTex;
uniform sampler2D u_sceneAuxTex;
uniform vec3 u_oceanBgColor;
in vec2 v_uv;
out vec4 fragColor;

float sampleLandRingAvg(vec2 uv, vec2 px, float radiusPx, float phaseRad) {
  float sum = 0.0;
  for (int i = 0; i < 8; i++) {
    float ang = phaseRad + float(i) * 0.7853981634;
    vec4 s = texture(u_sceneAuxTex, uv + vec2(cos(ang), sin(ang)) * px * radiusPx);
    sum += s.g * s.a;
  }
  return sum * 0.125;
}

void main() {
  vec4 scene = texture(u_sceneColorTex, v_uv);
  vec4 aux = texture(u_sceneAuxTex, v_uv);
  vec3 col = scene.rgb;

  // Gate bathymetric coastal shelf inside map bounds (aux.a > 0.5) with C1-smooth estuary blend (aux.g < 0.98)
  if (aux.a > 0.5 && aux.g < 0.98) {
    float waterWeight = 1.0 - smoothstep(0.05, 0.95, aux.g);
    float bgMatch = (1.0 - smoothstep(0.05, 0.24, length(col - u_oceanBgColor))) * waterWeight;
    if (bgMatch > 0.01) {
      float dpr = max(u_pixelRatio, 1.0);
      vec2 px = 1.0 / max(u_viewportSize, vec2(1.0));

      float c1 = sampleLandRingAvg(v_uv, px, 2.2 * dpr, 0.0);
      float c2 = sampleLandRingAvg(v_uv, px, 6.0 * dpr, 0.3926990817);
      float c3 = sampleLandRingAvg(v_uv, px, 12.5 * dpr, 0.1963495408);

      float outerBand = smoothstep(0.02, 0.36, c3);
      float midBand = smoothstep(0.03, 0.38, c2);
      float innerBand = smoothstep(0.04, 0.42, c1);
      float field = clamp(c1 * 0.52 + c2 * 0.32 + c3 * 0.16, 0.0, 1.0);

      vec3 outerCol = mix(u_oceanBgColor, vec3(0.46, 0.63, 0.82), 0.38);
      vec3 midCol   = mix(u_oceanBgColor, vec3(0.56, 0.73, 0.89), 0.58);
      vec3 innerCol = mix(u_oceanBgColor, vec3(0.70, 0.84, 0.95), 0.74);

      vec3 shelfCol = col;
      shelfCol = mix(shelfCol, outerCol, outerBand * 0.65);
      shelfCol = mix(shelfCol, midCol, midBand * 0.68);
      shelfCol = mix(shelfCol, innerCol, innerBand * 0.58);
      shelfCol = mix(shelfCol, vec3(0.78, 0.90, 0.97), smoothstep(0.18, 0.55, field) * 0.25);

      col = mix(col, shelfCol, bgMatch);
    }
  }

  fragColor = vec4(col, 1.0);
}
`;

export const POLYGON_VERTEX_GLSL = `#version 300 es
layout(location = 0) in vec2 a_pos;
layout(location = 1) in vec4 a_meta;
flat out vec4 v_meta;
void main() {
  v_meta = a_meta;
  gl_Position = u_tileMatrix * vec4(a_pos, 0.0, 1.0);
}
`;
