import {
  CULTURE_PALETTE_RGB,
  LANGUAGE_PALETTE_RGB,
  POLITY_FILL_PALETTE_RGB,
  RELIGION_PALETTE_RGB,
  RURAL_LAND_USE_PALETTE_RGB,
  SUBDIVISION_TINT_SHIFTS_RGB,
} from '@fantasy-maps/core';
import { STATION_TRACKS_SHOWN_GLSL } from './city-shaders.js';
import type { PrimitiveKind } from './style-spec.js';

const POLITY_COLOR_GLSL = POLITY_FILL_PALETTE_RGB.map(
  ([r, g, b], idx) =>
    idx < POLITY_FILL_PALETTE_RGB.length - 1
      ? `  if (idx == ${idx}) return vec3(${r.toFixed(4)}, ${g.toFixed(4)}, ${b.toFixed(4)});`
      : `  return vec3(${r.toFixed(4)}, ${g.toFixed(4)}, ${b.toFixed(4)});`,
).join('\n');

const SUBDIVISION_SHIFT_GLSL = SUBDIVISION_TINT_SHIFTS_RGB.map(
  ([r, g, b], idx) =>
    idx < SUBDIVISION_TINT_SHIFTS_RGB.length - 1
      ? `  if (t == ${idx}) shift = vec3(${r.toFixed(4)}, ${g.toFixed(4)}, ${b.toFixed(4)});`
      : `  else shift = vec3(${r.toFixed(4)}, ${g.toFixed(4)}, ${b.toFixed(4)});`,
).join('\n');

const RELIGION_COLOR_GLSL = RELIGION_PALETTE_RGB.map(
  ([r, g, b], idx) =>
    idx < RELIGION_PALETTE_RGB.length - 1
      ? `  if (idx == ${idx}) return vec3(${r.toFixed(4)}, ${g.toFixed(4)}, ${b.toFixed(4)});`
      : `  return vec3(${r.toFixed(4)}, ${g.toFixed(4)}, ${b.toFixed(4)});`,
).join('\n');

const LANGUAGE_COLOR_GLSL = LANGUAGE_PALETTE_RGB.map(
  ([r, g, b], idx) =>
    idx < LANGUAGE_PALETTE_RGB.length - 1
      ? `  if (idx == ${idx}) return vec3(${r.toFixed(4)}, ${g.toFixed(4)}, ${b.toFixed(4)});`
      : `  return vec3(${r.toFixed(4)}, ${g.toFixed(4)}, ${b.toFixed(4)});`,
).join('\n');

const CULTURE_COLOR_GLSL = CULTURE_PALETTE_RGB.map(
  ([r, g, b], idx) =>
    idx < CULTURE_PALETTE_RGB.length - 1
      ? `  if (idx == ${idx}) return vec3(${r.toFixed(4)}, ${g.toFixed(4)}, ${b.toFixed(4)});`
      : `  return vec3(${r.toFixed(4)}, ${g.toFixed(4)}, ${b.toFixed(4)});`,
).join('\n');

const LAND_USE_COLOR_GLSL = RURAL_LAND_USE_PALETTE_RGB.map(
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

  // Strictly gate bathymetric coastal shelf inside map bounds (aux.a > 0.5) and water pixels (aux.g < 0.5)
  if (aux.a > 0.5 && aux.g < 0.5) {
    float bgMatch = 1.0 - smoothstep(0.05, 0.22, length(col - u_oceanBgColor));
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

export const POLYGON_DEFAULT_FRAGMENT_GLSL = `#version 300 es
precision highp float;
uniform vec4 u_fillColor;
uniform float u_useCategoryPalette;
uniform float u_useSubdivisionTint;
uniform float u_useBiomePalette;
uniform float u_useReligionPalette;
uniform float u_useSeismicPalette;
uniform float u_useLandUsePalette;
uniform float u_useLanguagePalette;
uniform float u_useCulturePalette;
uniform float u_writeLandAux;
uniform float u_clearLandAux;
flat in vec4 v_meta;
layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outAux;

vec3 seismicColor(float rawIdx) {
  int band = int(floor(rawIdx + 0.5));
  if (band <= 1) return vec3(0.902, 0.659, 0.227); // moderate (amber)
  if (band == 2) return vec3(0.875, 0.357, 0.149); // high (burnt orange)
  return vec3(0.702, 0.106, 0.173);                // severe (crimson)
}

vec3 landUseColor(float rawIdx) {
  int idx = int(clamp(floor(rawIdx + 0.5) - 1.0, 0.0, 7.0));
${LAND_USE_COLOR_GLSL}
}

vec3 religionColor(float rawIdx) {
  int idx = int(mod(max(0.0, floor(rawIdx + 0.5) - 1.0), 16.0));
${RELIGION_COLOR_GLSL}
}

vec3 languageColor(float rawIdx) {
  int idx = int(mod(max(0.0, floor(rawIdx + 0.5) - 1.0), 16.0));
${LANGUAGE_COLOR_GLSL}
}

vec3 cultureColor(float rawIdx) {
  int idx = int(mod(max(0.0, floor(rawIdx + 0.5) - 1.0), 16.0));
${CULTURE_COLOR_GLSL}
}

vec3 shareOverlayColor(float rawIdx, int paletteMode) {
  if (paletteMode == 2) return cultureColor(rawIdx);
  if (paletteMode == 1) return languageColor(rawIdx);
  return religionColor(rawIdx);
}

vec3 polityColor(float rawIdx) {
  int idx = int(mod(floor(rawIdx + 0.5), 12.0));
${POLITY_COLOR_GLSL}
}

vec3 subdivisionColor(float polityIdx, float rawTintIdx, float mode) {
  vec3 base = polityColor(polityIdx);
  int t = int(mod(max(0.0, floor(rawTintIdx + 0.5)), 6.0));
  vec3 shift = vec3(0.0);
${SUBDIVISION_SHIFT_GLSL}
  float amp = mode > 1.5 ? 0.75 : 1.0;
  return clamp(base + shift * amp, vec3(0.04), vec3(0.98));
}

vec3 biomeColor(float rawIdx) {
  int b = int(floor(rawIdx + 0.5));
  if (b == 0) return vec3(0.285, 0.445, 0.645);  // ocean
  if (b == 1) return vec3(0.355, 0.535, 0.735);  // lake
  if (b == 2) return vec3(0.910, 0.945, 0.965);  // ice
  if (b == 3) return vec3(0.735, 0.755, 0.675);  // tundra
  if (b == 4) return vec3(0.335, 0.505, 0.395);  // boreal-forest
  if (b == 5) return vec3(0.265, 0.495, 0.385);  // temperate-rainforest
  if (b == 6) return vec3(0.455, 0.635, 0.420);  // temperate-deciduous-forest
  if (b == 7) return vec3(0.715, 0.795, 0.535);  // temperate-grassland
  if (b == 8) return vec3(0.765, 0.725, 0.505);  // mediterranean-scrub
  if (b == 9) return vec3(0.905, 0.835, 0.635);  // desert
  if (b == 10) return vec3(0.820, 0.765, 0.500); // savanna
  if (b == 11) return vec3(0.365, 0.595, 0.365); // tropical-seasonal-forest
  if (b == 12) return vec3(0.225, 0.475, 0.310); // tropical-rainforest
  if (b == 13) return vec3(0.365, 0.575, 0.525); // wetland
  return vec3(0.725, 0.705, 0.678);              // alpine
}

void main() {
  vec3 rgb;
  if (u_useReligionPalette > 0.5 || u_useLanguagePalette > 0.5 || u_useCulturePalette > 0.5) {
    int paletteMode = u_useCulturePalette > 0.5 ? 2 : (u_useLanguagePalette > 0.5 ? 1 : 0);
    uint m0 = uint(round(max(0.0, v_meta.y)));
    uint m1 = uint(round(max(0.0, v_meta.z)));
    uint m2 = uint(round(max(0.0, v_meta.w)));

    int activeIdx[16];
    float activeW[16];
    int count = 0;
    float totalW = 0.0;

    for (int i = 0; i < 16; i++) {
      uint nibble;
      if (i < 5) {
        nibble = (m0 >> uint(i * 4)) & 15u;
      } else if (i < 10) {
        nibble = (m1 >> uint((i - 5) * 4)) & 15u;
      } else {
        nibble = (m2 >> uint((i - 10) * 4)) & 15u;
      }
      if (nibble > 0u) {
        activeIdx[count] = i;
        activeW[count] = float(nibble);
        totalW += float(nibble);
        count++;
      }
    }

    if (count == 0) {
      rgb = u_fillColor.rgb;
    } else if (count == 1) {
      rgb = shareOverlayColor(float(activeIdx[0] + 1), paletteMode);
    } else {
      float period = (6.0 + 3.5 * float(count)) * max(u_pixelRatio, 1.0);
      float band = fract((gl_FragCoord.x + gl_FragCoord.y) / period);
      float aa = 1.15 / period;

      // Start from the final band's color so the wrap at band = 0/1 transitions seamlessly into band 0
      vec3 col = shareOverlayColor(float(activeIdx[count - 1] + 1), paletteMode);
      float acc = 0.0;
      for (int k = 0; k < 16; k++) {
        if (k >= count) break;
        vec3 cK = shareOverlayColor(float(activeIdx[k] + 1), paletteMode);
        float edge = k == 0 ? smoothstep(0.0, aa, band) : smoothstep(acc - aa, acc + aa, band);
        col = mix(col, cK, edge);
        acc += activeW[k] / totalW;
      }
      rgb = col;
    }
  } else if (u_useSubdivisionTint > 0.5) {
    rgb = subdivisionColor(v_meta.y, v_meta.z, u_useSubdivisionTint);
  } else if (u_useSeismicPalette > 0.5) {
    rgb = seismicColor(v_meta.y);
  } else if (u_useLandUsePalette > 0.5) {
    rgb = landUseColor(v_meta.y);
  } else if (u_useBiomePalette > 0.5) {
    rgb = biomeColor(v_meta.y);
  } else if (u_useCategoryPalette > 0.5) {
    rgb = polityColor(v_meta.y);
  } else {
    rgb = u_fillColor.rgb;
  }
  outColor = vec4(rgb, u_fillColor.a * u_layerOpacity);
  if (u_writeLandAux > 0.5) {
    outAux = vec4(0.5, 1.0, 0.0, 1.0);
  } else if (u_clearLandAux > 0.5) {
    outAux = vec4(0.0, 0.0, 0.0, 1.0);
  } else {
    outAux = vec4(0.0, 0.0, 0.0, 0.0);
  }
}
`;

/**
 * Train services on the track they run on, from the zoom station tracks are shown (tiles
 * service-stripes.ts has the rule and mirrors these values): the services using a track share
 * `SERVICE_BAND_M` across it, each band never under `SERVICE_BAND_MIN_PX`; the open line's two running
 * tracks lie `OPEN_TRACK_CENTRE_M` either side of its centre line, each `OPEN_TRACK_HALF_M` wide each
 * side (a station track's 2.7 m of sleepers), so the open line is drawn as the station's running
 * lines are (city-shaders.ts lineKind 7) and the tracks meet at the throat ends.
 */
export const SERVICE_BAND_M = 2.7;
export const SERVICE_BAND_MIN_PX = 3.0;
export const OPEN_TRACK_CENTRE_M = 1.7;
export const OPEN_TRACK_HALF_M = 1.35;

export const LINE_VERTEX_GLSL = `#version 300 es
#define SERVICE_BAND_M ${SERVICE_BAND_M.toFixed(2)}
#define SERVICE_BAND_MIN_PX ${SERVICE_BAND_MIN_PX.toFixed(2)}
#define OPEN_TRACK_CENTRE_M ${OPEN_TRACK_CENTRE_M.toFixed(2)}
#define OPEN_TRACK_HALF_M ${OPEN_TRACK_HALF_M.toFixed(2)}
layout(location = 0) in vec2 a_pos;
layout(location = 1) in vec2 a_extrude;
layout(location = 2) in vec2 a_uv;
layout(location = 3) in vec4 a_meta;
uniform float u_lineWidthPx;
uniform float u_taperByScalarA;
uniform float u_routeMode;
uniform float u_borderMode;
uniform float u_pxPerMeter;
out vec2 v_uv;
out vec2 v_lineMetrics;
out vec4 v_meta;
out vec2 v_tunnel;
${STATION_TRACKS_SHOWN_GLSL}
void main() {
  v_uv = a_uv;
  float desiredWidthPx = max(u_lineWidthPx, 0.25);
  float visibility = 1.0;
  float cat = a_meta.y;

  bool isBorder = u_borderMode > 0.5;
  bool isRail = (u_routeMode > 1.5 && u_routeMode < 2.5) || (u_routeMode > 0.5 && cat > 4.5 && cat < 5.5);
  bool isAirship = (u_routeMode > 2.5 && u_routeMode < 3.5) || (u_routeMode > 0.5 && cat > 5.5 && cat < 6.5);
  bool isTeleport = (u_routeMode > 3.5 && u_routeMode < 4.5) || (u_routeMode > 0.5 && u_routeMode < 4.5 && cat > 6.5);
  // Train services (route mode 5): scalarA = service index (its colour), scalarB = its code (tiles
  // service-stripes.ts): an open-line copy (through x 4e6 + copy x 1e6 + band x 1e4 + lanes x 100 +
  // 2 x slot + 50), a point along a station track (-(1e4 + 10 n x 1000 + 10 k)), or a bare slot
  bool isService = u_routeMode > 4.5;
  float svcCode = a_meta.w;
  bool svcOnStation = isService && svcCode < -9999.5;
  bool svcOpen = isService && svcCode > 999999.5;
  float svcThrough = svcOpen && svcCode > 3999999.5 ? 1.0 : 0.0;
  float svcCopy = svcOpen && (svcCode - svcThrough * 4000000.0) > 1999999.5 ? 2.0 : 1.0;
  float svcK = 0.0;
  float svcN = 1.0;
  float svcSlot = svcCode;
  // A point on a goods branch or depot (tiles service-stripes.ts SERVICE_STATION_SHOWN_CODE) is drawn
  // at every city zoom, not faded in with the station's own tracks.
  bool svcShown = svcOnStation && svcCode < -2009999.5;
  if (svcOnStation) {
    float c = -svcCode - 10000.0 - (svcShown ? 2000000.0 : 0.0);
    float nq = floor((c + 0.5) / 1000.0);
    svcN = nq / 10.0;
    svcK = (c - nq * 1000.0) / 10.0;
    svcSlot = 0.0;
  } else if (svcOpen) {
    float c = svcCode - svcThrough * 4000000.0 - svcCopy * 1000000.0;
    svcK = floor((c + 0.5) / 10000.0);
    float r2 = c - svcK * 10000.0;
    svcN = floor((r2 + 0.5) / 100.0);
    svcSlot = (r2 - 100.0 * svcN - 50.0) * 0.5;
  }
  float svcFloorPx = min(SERVICE_BAND_MIN_PX, max(2.2, 6.6 / max(svcN, 1.0)));
  float svcBandW = max(SERVICE_BAND_M / max(svcN, 1.0) * u_pxPerMeter, svcFloorPx);

  if (u_taperByScalarA > 0.5) {
    // Hydrological river tapering at macro zooms, transitioning smoothly to true 1:1 physical meter
    // width as cities emerge (z7.2..z9.8) so rivers always scale proportionally with city streets!
    float q = max(a_meta.z, 0.05);
    float baseRiverPx = u_lineWidthPx * clamp(0.22 + 0.30 * pow(q, 0.42), 0.30, 5.6);
    float riverZoom = pow(1.42, clamp(u_zoom - 4.5, -1.5, 4.2));
    desiredWidthPx = baseRiverPx * riverZoom;
    if (u_pxPerMeter > 0.0) {
      float riverMeters = clamp(14.0 + 14.0 * pow(q, 0.42), 16.0, 160.0);
      float physRiverPx = clamp(riverMeters * u_pxPerMeter, 2.0, 480.0);
      desiredWidthPx = mix(desiredWidthPx, physRiverPx, smoothstep(7.2, 9.8, u_zoom));
    }
  } else if (isBorder) {
    if (u_borderMode > 2.5) {
      // Municipal sub-border (dash–double-dot): fades in smoothly from regional zoom
      desiredWidthPx = max(u_lineWidthPx, 2.5) * pow(1.13, clamp(u_zoom - 5.5, -0.6, 4.0));
      visibility = smoothstep(4.2, 5.2, u_zoom);
    } else if (u_borderMode > 1.5) {
      // Provincial sub-border (dash–dot): lighter than national border
      desiredWidthPx = max(u_lineWidthPx, 3.0) * pow(1.15, clamp(u_zoom - 4.5, -0.8, 4.5));
    } else {
      float frontierScale = a_meta.z > 1.5 ? 1.0 : 0.85;
      desiredWidthPx = max(u_lineWidthPx, 3.0) * frontierScale * pow(1.18, clamp(u_zoom - 4.5, -0.8, 5.0));
    }
  } else if (isService) {
    // Continuous width across all zooms: slightly bolder at macro overview (<= z6.5) for distance
    // legibility, smoothly settling into svcFloorPx well before z11, then growing 1:1 with physical track width.
    float macroScale = mix(1.25, 1.0, smoothstep(5.5, 8.5, u_zoom));
    float physBandW = SERVICE_BAND_M / max(svcN, 1.0) * u_pxPerMeter;
    desiredWidthPx = svcOnStation ? svcBandW : max(physBandW, svcFloorPx * macroScale);
    // From the zoom a station's own tracks are shown (stationTracksShown, tiles
    // stationTracksApartZoom), station services replace open-line through pieces seamlessly at the
    // exact same width and slot order. Copy 2 (opposite running track) emerges only as the two
    // physical running tracks actually separate on screen (~z15..z16) so it never mirror-flips
    // or overwrites Copy 1 at mid-zooms.
    float stripe = u_pxPerMeter > 0.0 ? stationTracksShown(u_pxPerMeter) : 0.0;
    float trackSplit = u_pxPerMeter > 0.0 ? smoothstep(0.55, 1.15, u_pxPerMeter) : 0.0;
    if (svcOnStation) visibility = svcShown ? 1.0 : stripe;
    if (svcThrough > 0.5) visibility *= 1.0 - stripe;
    if (svcCopy > 1.5) visibility *= stripe * trackSplit;
  } else if (isRail) {
    bool isPassingLoop = a_meta.w < -1.5;
    if (isPassingLoop) {
      // Open-line passing loop or intermediate refuge siding: single 2.7 m track shown from track-detail zoom.
      float physSinglePx = u_pxPerMeter > 0.0 ? max(2.0 * OPEN_TRACK_HALF_M * u_pxPerMeter, 1.4) : 1.4;
      desiredWidthPx = physSinglePx;
      visibility = u_pxPerMeter > 0.0 ? stationTracksShown(u_pxPerMeter) : 0.0;
    } else {
      // Bold at macro overview (<= z6.5) for distance legibility, smoothly converging into true 1:1 street scale.
      float railLowBoost = mix(1.25, 1.0, smoothstep(5.5, 8.2, u_zoom));
      desiredWidthPx = max(u_lineWidthPx * 0.92, 3.3) * railLowBoost;
      if (u_pxPerMeter > 0.0) {
        float railFloorPx = mix(3.75, 4.0, smoothstep(8.0, 14.5, u_zoom));
        float physDoublePx = max(2.0 * (OPEN_TRACK_CENTRE_M + OPEN_TRACK_HALF_M) * u_pxPerMeter, railFloorPx);
        desiredWidthPx = mix(desiredWidthPx, physDoublePx, smoothstep(7.5, 9.5, u_zoom));
      }
      // Tunnel pieces get a wider quad so the portal ticks stand out past the track on both sides
      if (a_meta.w > 0.5) desiredWidthPx *= 1.8;
      // The running line between a station's throat ends gives way cleanly to the station's own tracks
      if (a_meta.w < -0.5) visibility = 1.0 - stationTracksShown(u_pxPerMeter);
    }
  } else if (isAirship) {
    desiredWidthPx = max(u_lineWidthPx, 3.8) * pow(1.25, clamp(u_zoom - 4.5, -1.0, 5.5));
  } else if (isTeleport) {
    if (cat > 7.5) {
      desiredWidthPx = max(u_lineWidthPx, 3.4) * pow(1.26, clamp(u_zoom - 4.5, -0.8, 5.5));
    } else {
      desiredWidthPx = max(u_lineWidthPx * 0.72, 2.8) * pow(1.22, clamp(u_zoom - 4.5, -0.7, 5.5));
    }
  } else if (u_routeMode > 0.5) {
    // Route category widths: 4 = sea lane, 3 = paved highway, 2 = unpaved road, 1 = trail
    // Land roads get a gentle low-zoom readability boost at <= z6.5 before seamlessly joining city street curves.
    float catWidth = cat > 3.5 ? 0.95 : (cat > 2.5 ? 2.45 : (cat > 1.5 ? 1.12 : 0.70));
    float routeZoom = cat > 3.5
      ? pow(1.14, clamp(u_zoom - 4.8, -1.1, 4.5))
      : mix(1.28, 1.0, smoothstep(5.5, 7.8, u_zoom));
    desiredWidthPx = catWidth * max(u_lineWidthPx, 0.5) * routeZoom;
    if (cat < 1.5) {
      visibility = smoothstep(4.1, 5.5, u_zoom);
    } else if (cat < 2.5) {
      visibility = smoothstep(2.6, 3.6, u_zoom);
    }
    if (cat < 3.5 && u_pxPerMeter > 0.0) {
      // Regional roads share the exact city street width curve from z7.2 upward so gate handoffs are seamless
      // and never shrink or cap out below city arterial scale.
      float roadMeters = cat > 2.5 ? 12.0 : (cat > 1.5 ? 7.5 : 4.0);
      float cityFloorPx = cat > 2.5
        ? mix(2.75, 4.4, smoothstep(7.2, 13.5, u_zoom))
        : (cat > 1.5 ? mix(1.20, 2.6, smoothstep(7.2, 14.0, u_zoom)) : mix(0.75, 1.8, smoothstep(7.2, 15.0, u_zoom)));
      float cityRoadPx = max(roadMeters * u_pxPerMeter, cityFloorPx);
      desiredWidthPx = mix(desiredWidthPx, cityRoadPx, smoothstep(7.0, 8.2, u_zoom));
    }
  }

  // Enforce >= 1.15 physical device pixels so sub-pixel hairlines never drop raster fragments
  float minRasterPx = 1.15 / max(u_pixelRatio, 1.0);
  float geomWidthPx = max(desiredWidthPx, minRasterPx);
  float subpixelAlpha = clamp(desiredWidthPx / max(geomWidthPx, 0.001), 0.0, 1.0) * visibility;
  v_meta = vec4(a_meta.xyz, subpixelAlpha);

  float pxPerTileUnit = (512.0 * exp2(u_zoom - u_tileCoord.x)) / 4096.0;
  v_lineMetrics = vec2(a_uv.x * pxPerTileUnit, geomWidthPx * 0.5);
  // Rail tunnels (tiles line-buffer): scalarB = tunnel code, scalarA = tile units left to the piece end
  v_tunnel = vec2(a_meta.w, a_meta.z * pxPerTileUnit);
  float tilePerPx = 1.0 / pxPerTileUnit;
  vec2 offsetPos = a_pos + a_extrude * (geomWidthPx * 0.5 * tilePerPx);
  if (isRail && a_meta.w < 0.5 && u_pxPerMeter > 0.0) v_tunnel.y = stationTracksShown(u_pxPerMeter);
  if (isService) {
    // Services sharing a stretch are drawn side by side without any sudden snap at z11:
    // - Below z10.5, overview lane spacing & order smoothly converge to exact band order (svcK)
    //   and shoulder-to-shoulder spacing (1.0) so crossing stationTracksShown has zero jump.
    // - Copy 1 glides smoothly from the corridor centre onto the left running track (-1.7 m) as
    //   trackSplit rises (~z15..z16), while Copy 2 emerges cleanly onto the right running track (+1.7 m).
    vec2 normal = a_extrude * a_uv.y;
    float trackSplit = u_pxPerMeter > 0.0 ? smoothstep(0.55, 1.15, u_pxPerMeter) : 0.0;
    float orderBlend = smoothstep(7.8, 10.2, u_zoom);
    float laneSpacing = mix(1.08, 1.0, smoothstep(7.5, 9.8, u_zoom));
    float bandFromLeft = ((svcN - 1.0) * 0.5 - svcK) * geomWidthPx;
    float offsetPx = 0.0;
    if (svcOnStation) {
      offsetPx = -bandFromLeft;
    } else if (svcOpen) {
      float side = svcCopy > 1.5 ? -1.0 : 1.0;
      float overviewOffsetPx = svcSlot * geomWidthPx * laneSpacing;
      float singleCorridorOffsetPx = -bandFromLeft;
      float splitTrackOffsetPx = -side * (OPEN_TRACK_CENTRE_M * u_pxPerMeter * trackSplit + bandFromLeft);
      offsetPx = svcCopy > 1.5
        ? splitTrackOffsetPx
        : mix(mix(overviewOffsetPx, singleCorridorOffsetPx, orderBlend), splitTrackOffsetPx, trackSplit);
    } else {
      offsetPx = svcSlot * geomWidthPx * laneSpacing;
    }
    offsetPos += normal * (offsetPx * tilePerPx);
    // Smoothly morph casing style from overview lanes to track-band styling with zero pop at z11.
    float styleBlend = smoothstep(9.0, 12.5, u_zoom);
    v_tunnel = vec2(styleBlend, 0.0);
  }
  gl_Position = u_tileMatrix * vec4(offsetPos, 0.0, 1.0);
}
`;

export const LINE_DEFAULT_FRAGMENT_GLSL = `#version 300 es
precision highp float;
#define OPEN_TRACK_CENTRE_M ${OPEN_TRACK_CENTRE_M.toFixed(2)}
#define OPEN_TRACK_HALF_M ${OPEN_TRACK_HALF_M.toFixed(2)}
uniform vec4 u_strokeColor;
uniform vec4 u_seaStrokeColor;
uniform vec4 u_accentColor;
uniform float u_dashPeriod;
uniform float u_routeMode;
uniform float u_borderMode;
uniform float u_taperByScalarA;
uniform float u_roadPass;
in vec2 v_uv;
in vec2 v_lineMetrics;
in vec4 v_meta;
in vec2 v_tunnel;
layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outAux;
void main() {
  if (v_meta.w < 0.01) discard;
  vec4 stroke = u_strokeColor;
  float absY = abs(v_uv.y);
  float cat = v_meta.y;
  float sPx = v_lineMetrics.x;
  float halfW = max(v_lineMetrics.y, 1.5);
  float aaY = clamp(0.70 / halfW, 0.003, 0.12);

  bool isBorder = u_borderMode > 0.5;
  bool isRail = (u_routeMode > 1.5 && u_routeMode < 2.5) || (u_routeMode > 0.5 && cat > 4.5 && cat < 5.5);
  bool isAirship = (u_routeMode > 2.5 && u_routeMode < 3.5) || (u_routeMode > 0.5 && cat > 5.5 && cat < 6.5);
  bool isTeleport = (u_routeMode > 3.5 && u_routeMode < 4.5) || (u_routeMode > 0.5 && u_routeMode < 4.5 && cat > 6.5);
  // Train services (route mode 5): scalarA = service index (its colour), scalarB = slot beside the others on a shared stretch
  bool isService = u_routeMode > 4.5;

  float aa = 1.0 - smoothstep(0.55, 1.0, absY);

  if (isBorder) {
    // 3-tier administrative border hierarchy (visually distinct from plain-dashed roads & trails):
    //   mode 1: solid realm ink + wide feathered ivory halo (━━━━━━━━━━)
    //   mode 2: classic cartographic dash–dot provincial border + continuous halo (━━━ • ━━━ •)
    //   mode 3: classic cartographic dash–double-dot municipal border + continuous halo (━━ • • ━━ • •)
    vec3 haloRgb = u_accentColor.a > 0.001 ? u_accentColor.rgb : vec3(0.97, 0.96, 0.93);
    float haloBaseA = u_accentColor.a > 0.001 ? u_accentColor.a : 0.48;
    float coreMask = 0.0;
    float haloFalloff = 0.0;

    if (u_borderMode > 2.5) {
      float halfPx = max(v_lineMetrics.y, 0.75);
      float yPx = absY * halfPx;
      float barHalfY = clamp(halfPx * 0.38, 0.55, 1.05);
      float dotR = clamp(barHalfY * 1.28, 0.85, 1.45);
      float u = mod(sPx + 3.2, 24.0);
      float dashDx = max(abs(u - 3.2) - max(3.2 - barHalfY, 0.0), 0.0);
      float dashCore = 1.0 - smoothstep(barHalfY - 0.42, barHalfY + 0.42, length(vec2(dashDx, yPx)));
      float dot1 = 1.0 - smoothstep(dotR - 0.42, dotR + 0.42, length(vec2(u - 12.2, yPx)));
      float dot2 = 1.0 - smoothstep(dotR - 0.42, dotR + 0.42, length(vec2(u - 18.2, yPx)));
      coreMask = max(dashCore, max(dot1, dot2));
      haloFalloff = pow(1.0 - smoothstep(0.28, 1.0, absY), 1.55) * (0.60 + 0.40 * coreMask);
    } else if (u_borderMode > 1.5) {
      float halfPx = max(v_lineMetrics.y, 0.75);
      float yPx = absY * halfPx;
      float barHalfY = clamp(halfPx * 0.42, 0.65, 1.35);
      float dotR = clamp(barHalfY * 1.25, 0.95, 1.75);
      float u = mod(sPx + 4.5, 20.0);
      float dashDx = max(abs(u - 4.5) - max(4.5 - barHalfY, 0.0), 0.0);
      float dashCore = 1.0 - smoothstep(barHalfY - 0.45, barHalfY + 0.45, length(vec2(dashDx, yPx)));
      float dotCore = 1.0 - smoothstep(dotR - 0.45, dotR + 0.45, length(vec2(u - 14.5, yPx)));
      coreMask = max(dashCore, dotCore);
      haloFalloff = pow(1.0 - smoothstep(0.30, 1.0, absY), 1.45) * (0.65 + 0.35 * coreMask);
    } else {
      coreMask = 1.0 - smoothstep(0.38 - aaY, 0.38 + aaY, absY);
      haloFalloff = pow(1.0 - smoothstep(0.28, 1.0, absY), 1.6);
    }

    float coreA = u_strokeColor.a * coreMask;
    float haloA = haloBaseA * haloFalloff * (1.0 - coreMask);
    float outA = coreA + haloA;
    if (outA < 0.01) discard;

    stroke.rgb = (u_strokeColor.rgb * coreA + haloRgb * haloA) / max(outA, 0.0001);
    stroke.a = outA;
    aa = 1.0;
  } else if (isService) {
    // One colour per service from a fixed palette, with a thin light casing. No blue (it reads as
    // water) and one dark colour only (owner, 2026-11-19: black and dark purple looked alike).
    int k = int(mod(floor(v_meta.z + 0.5), 10.0));
    vec3 palette[10] = vec3[10](
      vec3(0.85, 0.11, 0.11), vec3(0.96, 0.52, 0.04), vec3(0.85, 0.72, 0.00), vec3(0.13, 0.59, 0.20), vec3(0.62, 0.85, 0.10),
      vec3(0.89, 0.13, 0.62), vec3(0.58, 0.29, 0.84), vec3(0.08, 0.08, 0.08), vec3(0.99, 0.60, 0.72), vec3(0.00, 0.80, 0.80));
    float core = 1.0 - smoothstep(0.62 - aaY, 0.62 + aaY, absY);
    // On the track (v_tunnel.x: 0 a lane over the line, 1 a band on its track; vertex shader) the
    // casings drop away: a passenger band is its colour, a goods band its colour in wagon-long dashes
    // with dark couplings, an express band two colour lines either side of a light rule.
    float asStripe = v_tunnel.x;
    float bandHalfPx = max(v_lineMetrics.y, 0.5);
    float stripeAA = 1.0 - smoothstep(0.84, 1.0, absY);
    if (cat > 9.5) {
      // Expresses (category 10): a double line, two bands of the service's colour either side of a
      // light rule, wider in the lane than an all-stations line's, in the same light casing, so a
      // limited-stop train reads apart from the plain lane of the stopping trains and the wagons of goods.
      float wide = 1.0 - smoothstep(0.78 - aaY, 0.78 + aaY, absY);
      float rule = 1.0 - smoothstep(0.2 - aaY, 0.2 + aaY, absY);
      vec3 bands = mix(palette[k], vec3(0.98, 0.98, 0.96), rule);
      stroke.rgb = mix(vec3(0.98, 0.98, 0.96), bands, wide);
      float ruleInner = mix(0.14, 0.22, smoothstep(1.1, 2.2, bandHalfPx));
      float ruleOuter = mix(0.26, 0.38, smoothstep(1.1, 2.2, bandHalfPx));
      float stripeRule = 1.0 - smoothstep(ruleInner, ruleOuter, absY);
      stroke.rgb = mix(stroke.rgb, mix(palette[k], vec3(0.98, 0.98, 0.96), stripeRule), asStripe);
    } else if (cat > 8.5) {
      // Goods services (category 9): the service's colour as a chain of wagons, light couplings
      // between them, inside a dark casing, so a goods line reads as a train line apart from the
      // light-cased passenger lines beside it.
      float wagon = mod(sPx, 6.5);
      float coupling = smoothstep(4.6, 5.0, wagon) * (1.0 - smoothstep(6.1, 6.5, wagon));
      vec3 wagons = mix(palette[k], vec3(0.95, 0.93, 0.88), coupling);
      stroke.rgb = mix(vec3(0.17, 0.14, 0.11), wagons, core);
      float wagonS = mod(sPx, 7.0);
      float gapS = smoothstep(4.6, 5.0, wagonS) * (1.0 - smoothstep(6.6, 7.0, wagonS));
      stroke.rgb = mix(stroke.rgb, mix(palette[k], vec3(0.17, 0.14, 0.11), gapS), asStripe);
    } else {
      stroke.rgb = mix(vec3(0.98, 0.98, 0.96), palette[k], core);
      stroke.rgb = mix(stroke.rgb, palette[k], asStripe);
    }
    // On its track a band has a thin light edge capped to a small fraction of the band width so
    // narrow mid-zoom stripes (z11..z16) stay saturated while dark services (#7) still separate cleanly.
    float edgeWidthY = min(0.24, 0.55 / bandHalfPx);
    float edgeFeatherY = min(0.14, 0.30 / bandHalfPx);
    float bandEdge = smoothstep(1.0 - edgeWidthY - edgeFeatherY, 1.0 - edgeWidthY * 0.25, absY);
    float edgeOpacity = k == 7 ? 0.90 : mix(0.45, 0.85, smoothstep(1.1, 2.4, bandHalfPx));
    stroke.rgb = mix(stroke.rgb, vec3(0.98, 0.98, 0.96), bandEdge * asStripe * edgeOpacity);
    stroke.a = 0.95;
    aa = mix(1.0 - smoothstep(0.86, 1.0, absY), stripeAA, asStripe);
  } else if (isRail && v_tunnel.x > 0.5) {
    // Railway tunnel: the track continues as a lighter dashed line through the hill, with a
    // solid tick across the line at each portal (code = 1 + start portal + 2 * end portal).
    // The vertex shader widens tunnel quads 1.8x, so absY 0.34 is the open track's half width.
    vec3 railDark = stroke.rgb;
    vec3 railLight = u_accentColor.a > 0.001 ? u_accentColor.rgb : vec3(0.98, 0.99, 1.0);
    float code = floor(v_tunnel.x + 0.5) - 1.0;
    float hasStart = mod(code, 2.0);
    float hasEnd = step(1.5, code);
    float tickLenPx = 2.6;
    float startTick = hasStart * (1.0 - smoothstep(tickLenPx - 0.45, tickLenPx + 0.45, sPx));
    float endTick = hasEnd * (1.0 - smoothstep(tickLenPx - 0.45, tickLenPx + 0.45, v_tunnel.y));
    float portalTick = max(startTick, endTick) * (1.0 - smoothstep(0.92 - aaY, 0.92 + aaY, absY));

    float dashPx = 9.0;
    float dashPhase = mod(sPx - tickLenPx - 2.0, dashPx);
    float tunnelDash = (1.0 - smoothstep(dashPx * 0.58 - 0.5, dashPx * 0.58 + 0.5, dashPhase))
      * smoothstep(0.0, 0.5, dashPhase);
    float dashCasing = tunnelDash * (1.0 - smoothstep(0.38 - aaY, 0.38 + aaY, absY));
    float dashCore = tunnelDash * (1.0 - smoothstep(0.25 - aaY, 0.25 + aaY, absY));

    float tunnelMask = max(dashCasing, portalTick);
    if (tunnelMask < 0.02) discard;
    vec3 dashCol = mix(railDark, railLight, 0.38);
    stroke.rgb = mix(railLight, dashCol, clamp(dashCore, 0.0, 1.0));
    stroke.rgb = mix(stroke.rgb, railDark, clamp(portalTick, 0.0, 1.0));
    aa = tunnelMask;
  } else if (isRail) {
    // High-contrast double-track + wide perpendicular sleeper cross-ties (╫—╫—╫)
    vec3 railDark = stroke.rgb;
    vec3 railLight = u_accentColor.a > 0.001 ? u_accentColor.rgb : vec3(0.98, 0.99, 1.0);

    float spineMask = 1.0 - smoothstep(0.62 - aaY, 0.62 + aaY, absY);
    float innerBed = 1.0 - smoothstep(0.22 - aaY, 0.22 + aaY, absY);
    float twinRail = (1.0 - innerBed) * (1.0 - smoothstep(0.48 - aaY, 0.48 + aaY, absY));

    float tieDistPx = abs(mod(sPx, 10.5) - 5.25);
    float tieWidthPx = 2.2;
    float tieCoreHalf = tieWidthPx * 0.5;
    float tieCaseHalf = tieCoreHalf + 0.6;
    float crosstie = (1.0 - smoothstep(tieCoreHalf - 0.40, tieCoreHalf + 0.40, tieDistPx))
      * (1.0 - smoothstep(0.90 - aaY, 0.90 + aaY, absY));
    float tieMask = (1.0 - smoothstep(tieCaseHalf - 0.40, tieCaseHalf + 0.40, tieDistPx))
      * (1.0 - smoothstep(0.96 - aaY, 0.96 + aaY, absY));

    float railMask = max(spineMask, tieMask);
    float darkFactor = clamp(max(twinRail * spineMask, crosstie), 0.0, 1.0);
    stroke.rgb = mix(railLight, railDark, darkFactor);
    aa = railMask;
    // From city approach zoom (v_tunnel.y = 1.0) the line is its two running tracks at true physical
    // spacing, resolving seamlessly from a tight double-track line to individual rails & sleepers as you zoom in.
    float twoTracks = v_tunnel.y;
    // Single-track passing loops & intermediate refuges (v_tunnel.x < -1.5) render as one physical track
    // with twin rails & sleepers matching station tracks (city-shaders.ts lineKind 7).
    if (v_tunnel.x < -1.5) {
      float t = absY;
      float trHalfPx = v_lineMetrics.y;
      float detail = smoothstep(1.1, 1.8, trHalfPx);
      float aaR = clamp(0.6 / max(trHalfPx, 0.5), 0.02, 0.4);
      float railHalf = max(0.13, 0.6 / max(trHalfPx, 0.5));
      float twin = 1.0 - smoothstep(railHalf - aaR, railHalf + aaR, abs(t - 0.53));
      float coreT = 1.0 - smoothstep(0.7 - aaR, 0.7 + aaR, t);
      float rails1 = mix(coreT, twin, detail);
      float tiePeriod = clamp(2.8 * trHalfPx, 4.5, 10.5);
      float tieHalf = min(1.1, tiePeriod * 0.2);
      float tieD = abs(mod(sPx, tiePeriod) - tiePeriod * 0.5);
      float tie1 = (1.0 - smoothstep(tieHalf - 0.4, tieHalf + 0.4, tieD)) * (1.0 - smoothstep(0.86 - aaR, 0.86 + aaR, t));
      float dark1 = clamp(max(rails1, tie1), 0.0, 1.0);
      float bed1 = 1.0 - smoothstep(1.0 - aaR, 1.0 + aaR, t);
      stroke.rgb = mix(railLight, railDark, dark1);
      aa = bed1;
    } else {
      // Smoothly morph from the overview ladder symbol into two individual physical running tracks
      // only as the physical half-width (v_lineMetrics.y) widens past 2.15 px (~z15.2..z16.0),
      // eliminating the abrupt visual snap at z11 while preserving true 1:1 twin tracks at street zoom.
      float splitBlend = smoothstep(2.15, 3.6, v_lineMetrics.y) * step(0.5, twoTracks);
      if (splitBlend > 0.001) {
        float halfM = OPEN_TRACK_CENTRE_M + OPEN_TRACK_HALF_M;
        float t = abs(absY * halfM - OPEN_TRACK_CENTRE_M) / OPEN_TRACK_HALF_M;
        float trHalfPx = v_lineMetrics.y * (OPEN_TRACK_HALF_M / halfM);
        float detail = smoothstep(1.1, 1.8, trHalfPx);
        float aaR = clamp(0.6 / max(trHalfPx, 0.5), 0.02, 0.4);
        float railHalf = max(0.13, 0.6 / max(trHalfPx, 0.5));
        float twin = 1.0 - smoothstep(railHalf - aaR, railHalf + aaR, abs(t - 0.53));
        float coreT = 1.0 - smoothstep(0.7 - aaR, 0.7 + aaR, t);
        float rails2 = mix(coreT, twin, detail);
        float tiePeriod = clamp(2.8 * trHalfPx, 4.5, 10.5);
        float tieHalf = min(1.1, tiePeriod * 0.2);
        float tieD = abs(mod(sPx, tiePeriod) - tiePeriod * 0.5);
        float tie2 = (1.0 - smoothstep(tieHalf - 0.4, tieHalf + 0.4, tieD)) * (1.0 - smoothstep(0.86 - aaR, 0.86 + aaR, t));
        float dark2 = clamp(max(rails2, tie2), 0.0, 1.0);
        float bed2 = 1.0 - smoothstep(1.0 - aaR, 1.0 + aaR, t);
        vec3 col2 = mix(railLight, railDark, dark2);
        stroke.rgb = mix(stroke.rgb, col2, splitBlend);
        aa = mix(aa, bed2, splitBlend);
      }
    }
    if (aa < 0.02) discard;
  } else if (isAirship) {
    // High-contrast white-cased royal cobalt corridor bar + navigator diamond (━━ ◆ ━━)
    float localX = mod(sPx, 24.0);
    float barDistX = abs(localX - 7.75);
    float barCore = (1.0 - smoothstep(5.75 - 0.42, 5.75 + 0.42, barDistX))
      * (1.0 - smoothstep(0.34 - aaY, 0.34 + aaY, absY));
    float barMask = (1.0 - smoothstep(6.35 - 0.42, 6.35 + 0.42, barDistX))
      * (1.0 - smoothstep(0.62 - aaY, 0.62 + aaY, absY));

    float manhattan = abs(localX - 19.0) / 3.4 + absY / 0.92;
    float diaCore = 1.0 - smoothstep(0.68 - 0.08, 0.68 + 0.08, manhattan);
    float diaMask = 1.0 - smoothstep(1.0 - 0.08, 1.0 + 0.08, manhattan);

    float airMask = max(barMask, diaMask);
    if (airMask < 0.02) discard;
    vec3 airCasing = u_accentColor.a > 0.001 ? u_accentColor.rgb : vec3(0.97, 0.99, 1.0);
    vec3 diaTint = mix(stroke.rgb, vec3(0.05, 0.52, 0.92), 0.25);
    vec3 coreCol = mix(stroke.rgb, diaTint, clamp(diaCore, 0.0, 1.0));
    stroke.rgb = mix(airCasing, coreCol, clamp(max(barCore, diaCore), 0.0, 1.0));
    aa = airMask;
  } else if (isTeleport) {
    // High-contrast royal magenta + luminous pale-gold/ivory ring-and-bead ley chain (◯ · ◯) & hub sigil circles
    vec3 teleAccent = u_accentColor.a > 0.001 ? u_accentColor.rgb : vec3(1.0, 0.96, 0.76);
    if (cat > 7.5) {
      float hubMask = 1.0 - smoothstep(0.74 - aaY, 0.74 + aaY, absY);
      float hubCore = 1.0 - smoothstep(0.36 - aaY, 0.36 + aaY, absY);
      float runeDist = abs(mod(sPx, 9.0) - 4.5);
      float runeNotch = (1.0 - smoothstep(0.75, 1.45, runeDist))
        * (1.0 - smoothstep(0.86 - aaY, 0.96, absY));
      float sigilMask = max(hubMask, runeNotch);
      if (sigilMask < 0.02) discard;
      stroke.rgb = mix(teleAccent, stroke.rgb, clamp(hubCore * (1.0 - runeNotch * 0.55), 0.0, 1.0));
      aa = sigilMask;
    } else {
      // Continuous luminous arcane ley filament + pale-gold-cased royal-magenta pulse bars & sigil stars (━━✦━━)
      float localX = mod(sPx, 20.0);
      float filament = (1.0 - smoothstep(0.24 - aaY, 0.24 + aaY, absY)) * 0.46;

      float barDistX = abs(localX - 6.6);
      float barCore = (1.0 - smoothstep(4.6 - 0.40, 4.6 + 0.40, barDistX))
        * (1.0 - smoothstep(0.32 - aaY, 0.32 + aaY, absY));
      float barMask = (1.0 - smoothstep(5.15 - 0.40, 5.15 + 0.40, barDistX))
        * (1.0 - smoothstep(0.58 - aaY, 0.58 + aaY, absY));

      float sigilManhattan = abs(localX - 15.6) / 2.7 + absY / 0.84;
      float sigilCore = 1.0 - smoothstep(0.64 - 0.08, 0.64 + 0.08, sigilManhattan);
      float sigilMask = 1.0 - smoothstep(0.98 - 0.08, 0.98 + 0.08, sigilManhattan);

      float teleMask = max(filament, max(barMask, sigilMask));
      if (teleMask < 0.02) discard;
      float coreWeight = clamp(max(filament * 0.85, max(barCore, sigilCore)), 0.0, 1.0);
      vec3 runeTint = mix(stroke.rgb, vec3(0.88, 0.14, 0.62), clamp(sigilCore, 0.0, 1.0) * 0.35);
      stroke.rgb = mix(teleAccent, runeTint, coreWeight);
      aa = teleMask * 0.88;
    }
  } else if (u_routeMode > 0.5) {
    bool passCasing = u_roadPass > 0.5 && u_roadPass < 1.5;
    bool passDeck = u_roadPass > 1.5;
    if (cat > 3.5) {
      if (passDeck) discard;
      // Delicate dashed maritime sea lanes (12px screen-pixel period)
      stroke = u_seaStrokeColor.a > 0.001 ? u_seaStrokeColor : vec4(0.88, 0.94, 1.0, 0.62);
      if (fract(sPx / 12.0) > 0.48) discard;
    } else if (cat > 2.5) {
      // Major paved highways: dark umber outer kerbs framing warm amber-terracotta roadway
      // Harmonized with city arterial kerb/deck ratio at street zooms so gate handoffs weld invisibly!
      if (u_dashPeriod > 0.5 && fract(sPx / (u_dashPeriod * 1.8)) > 0.78) discard;
      float coreEdge = mix(0.48, 0.56, smoothstep(8.0, 12.0, u_zoom));
      float casingMask = 1.0 - smoothstep(0.88 - aaY, 1.0, absY);
      float coreMask = 1.0 - smoothstep(coreEdge - aaY, coreEdge + aaY, absY);
      vec3 kerbCol = vec3(0.26, 0.13, 0.06);
      vec3 roadFill = mix(stroke.rgb, vec3(0.85, 0.53, 0.20), mix(0.72, 1.0, smoothstep(8.0, 12.0, u_zoom)));
      stroke.a = max(stroke.a, 0.96);
      if (passCasing) {
        if (casingMask < 0.02) discard;
        stroke.rgb = kerbCol;
        aa = casingMask;
      } else if (passDeck) {
        if (coreMask < 0.02) discard;
        stroke.rgb = roadFill;
        aa = coreMask;
      } else {
        if (casingMask < 0.02) discard;
        stroke.rgb = mix(kerbCol, roadFill, clamp(coreMask, 0.0, 1.0));
        aa = casingMask;
      }
    } else if (cat > 1.5) {
      if (passDeck) discard;
      // Secondary unpaved roads: 11px screen-pixel period
      float p = u_dashPeriod > 0.5 ? u_dashPeriod : 11.0;
      if (fract(sPx / p) > 0.60) discard;
      stroke.a *= 0.85;
    } else {
      if (passDeck) discard;
      // Minor trails: 6.5px screen-pixel period
      float p = u_dashPeriod > 0.5 ? u_dashPeriod * 0.75 : 6.5;
      if (fract(sPx / p) > 0.45) discard;
      stroke.a *= 0.66;
    }
  } else if (u_taperByScalarA > 0.5 && !isBorder && u_routeMode < 0.5) {
    // Hydrological river channels: pixel-accurate crisp bank AA at all zooms + street-level bank & current detail
    float pxHalfW = max(v_lineMetrics.y, 0.75);
    float edgeAa = clamp(1.05 / pxHalfW, 0.0025, 0.36);
    aa = 1.0 - smoothstep(1.0 - edgeAa, 1.0, absY);

    float detail = smoothstep(2.0, 5.5, pxHalfW);
    if (detail > 0.01) {
      float distFromBankPx = max(0.0, (1.0 - absY) * pxHalfW);
      // Shallow sunlit shelf near banks transitioning to richer deeper thalweg center
      float shallow = smoothstep(0.66, 0.94, absY);
      float thalweg = 1.0 - smoothstep(0.0, 0.54, absY);
      vec3 deepCol = stroke.rgb * 0.84;
      vec3 shallowCol = mix(stroke.rgb * 1.12, vec3(0.46, 0.72, 0.80), 0.18);
      vec3 riverCol = mix(stroke.rgb, deepCol, thalweg * 0.78);
      riverCol = mix(riverCol, shallowCol, shallow * 0.65);

      // Subtle flowing current striations & shoreline water-line shimmer once river width resolves cleanly
      float flowVis = detail * smoothstep(4.5, 9.0, pxHalfW);
      if (flowVis > 0.01) {
        float w1 = sin(sPx * 0.085 + sin(v_uv.y * 5.5) * 1.6) * sin(v_uv.y * 12.0 + sPx * 0.02);
        float w2 = sin(sPx * 0.19 - v_uv.y * 17.0) * 0.5;
        float ripple = clamp((w1 * 0.65 + w2 * 0.35) * (1.0 - smoothstep(0.75, 0.96, absY)), -1.0, 1.0);
        riverCol *= 1.0 + ripple * 0.055 * flowVis;
        float bankGlint = exp(-pow((distFromBankPx - 4.0) / 1.8, 2.0)) * (0.55 + 0.45 * sin(sPx * 0.14));
        riverCol = mix(riverCol, vec3(0.86, 0.94, 0.98), bankGlint * 0.24 * flowVis);
      }

      // Crisp 2.2 px riverbank rim so water meets city embankments and bridge abutments cleanly
      float bankRim = 1.0 - smoothstep(0.9, 2.5, distFromBankPx);
      vec3 rimCol = mix(stroke.rgb * 0.52, vec3(0.28, 0.25, 0.20), 0.42);
      riverCol = mix(riverCol, rimCol, bankRim * 0.78);

      stroke.rgb = mix(stroke.rgb, riverCol, detail);
    }
  } else if (u_dashPeriod > 0.5 && fract(sPx / (u_dashPeriod * 0.5)) > 0.58) {
    discard;
  }

  float alpha = stroke.a * u_layerOpacity * aa * v_meta.w;
  if (alpha < 0.01) discard;
  outColor = vec4(stroke.rgb, alpha);
  outAux = vec4(0.0);
}
`;

export const SYMBOL_VERTEX_GLSL = `#version 300 es
layout(location = 0) in vec2 a_anchor;
layout(location = 1) in vec2 a_offset;
layout(location = 2) in vec2 a_uv;
layout(location = 3) in vec4 a_sdfParams;
out vec2 v_uv;
out vec4 v_sdfParams;
void main() {
  v_uv = a_uv;
  v_sdfParams = a_sdfParams;
  vec4 anchorClip = u_tileMatrix * vec4(a_anchor, 0.0, 1.0);
  float cat = a_sdfParams.w;
  float isRealm = step(4.5, cat) * (1.0 - step(5.5, cat));
  float isProvince = step(5.5, cat) * (1.0 - step(6.5, cat));
  float isMunicipality = step(6.5, cat) * (1.0 - step(7.5, cat));
  float isMicro = step(19.5, cat) * (1.0 - step(29.5, cat));
  float isRegionalFeature = step(29.5, cat);
  // Labels and regional markers stay comfortably legible at every zoom and grow smoothly as you zoom in.
  float settlementScale = mix(1.0, 1.48, smoothstep(4.0, 12.0, u_zoom));
  float realmScale = mix(1.0, 1.38, smoothstep(3.5, 8.0, u_zoom));
  float provinceScale = mix(1.0, 1.34, smoothstep(4.0, 10.0, u_zoom));
  float municipalityScale = mix(1.0, 1.34, smoothstep(5.5, 12.0, u_zoom));
  float microScale = mix(1.0, 1.38, smoothstep(13.5, 18.0, u_zoom));
  float featureScale = settlementScale;
  float zoomScale = mix(
    mix(
      mix(
        mix(mix(settlementScale, realmScale, isRealm), provinceScale, isProvince),
        municipalityScale,
        isMunicipality
      ),
      microScale,
      isMicro
    ),
    featureScale,
    isRegionalFeature
  );
  vec2 scaledOffset = a_offset * zoomScale;
  vec2 ndcOffset = vec2(scaledOffset.x * 2.0 / u_viewportSize.x, -scaledOffset.y * 2.0 / u_viewportSize.y);
  gl_Position = vec4(anchorClip.xy + ndcOffset * anchorClip.w, 0.0, anchorClip.w);
}
`;

export const SYMBOL_DEFAULT_FRAGMENT_GLSL = `#version 300 es
precision highp float;
uniform sampler2D u_glyphAtlasTex;
uniform vec4 u_textColor;
uniform vec4 u_haloColor;
in vec2 v_uv;
in vec4 v_sdfParams;
layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outAux;
void main() {
  float cat = v_sdfParams.w;
  float isMacroText = 1.0 - step(4.5, cat);
  float isRealm = step(4.5, cat) * (1.0 - step(5.5, cat));
  float isProvince = step(5.5, cat) * (1.0 - step(6.5, cat));
  float isMunicipality = step(6.5, cat) * (1.0 - step(7.5, cat));
  float isBurgIcon = step(10.5, cat) * (1.0 - step(14.5, cat));
  float isWard = step(19.5, cat) * (1.0 - step(20.5, cat));
  float isLandmark = step(20.5, cat) * (1.0 - step(29.5, cat));
  float isVolcText = step(29.5, cat) * (1.0 - step(31.5, cat));
  float isVolcDormantIcon = step(31.5, cat) * (1.0 - step(32.5, cat));
  float isVolcActiveIcon = step(32.5, cat) * (1.0 - step(39.5, cat));
  float isRuralText = step(39.5, cat) * (1.0 - step(45.5, cat));
  float isRuralIcon = step(49.5, cat) * (1.0 - step(59.5, cat));
  float isNaturalText = step(59.5, cat) * (1.0 - step(63.5, cat));
  float isNaturalIcon = step(69.5, cat) * (1.0 - step(73.5, cat));

  // Crisp zoom cutoffs (no semi-transparent fading text that blurs into the map).
  float macroShown = 1.0 - step(14.5, u_zoom);
  float provinceShown = step(4.8, u_zoom) * (1.0 - step(12.5, u_zoom));
  float municipalityShown = step(5.8, u_zoom) * (1.0 - step(13.5, u_zoom));
  float iconShown = 1.0 - step(11.0, u_zoom);
  float wardShown = step(14.0, u_zoom);
  float landmarkShown = step(15.0, u_zoom);
  float ruralIconShown = 1.0 - step(14.0, u_zoom);
  float ruralTextShown = step(6.5, u_zoom) * (1.0 - step(14.0, u_zoom));
  float naturalIconShown = 1.0;
  float naturalTextShown = step(4.0, u_zoom);

  float visible =
    isMacroText * macroShown +
    isRealm * 1.0 +
    isProvince * provinceShown +
    isMunicipality * municipalityShown +
    isBurgIcon * iconShown +
    isWard * wardShown +
    isLandmark * landmarkShown +
    isVolcText * 1.0 +
    (isVolcDormantIcon + isVolcActiveIcon) * 1.0 +
    isRuralText * ruralTextShown +
    isRuralIcon * ruralIconShown +
    isNaturalText * naturalTextShown +
    isNaturalIcon * naturalIconShown;
  if (visible < 0.5) discard;

  float dist = texture(u_glyphAtlasTex, v_uv).r;
  float edgeW = clamp(fwidth(dist) * 0.72, 0.015, 0.048);
  // Text glyphs use a 12-px SDF buffer so a strong, solid halo wraps every stroke without clipping;
  // analytical 28x28 rank/volcano/rural/natural markers keep their calibrated 0.75/0.50 SDF thresholds.
  float isAnalyticalIcon = max(
    max(isBurgIcon, isVolcDormantIcon + isVolcActiveIcon),
    max(isRuralIcon, isNaturalIcon)
  );
  float fillEdge = mix(0.735, 0.75, isAnalyticalIcon);
  float textHaloEdge = clamp(0.75 - clamp(v_sdfParams.y * 0.165, 0.18, 0.54), 0.20, 0.58);
  float haloEdge = mix(textHaloEdge, 0.50, isAnalyticalIcon);
  float fillAlpha = smoothstep(fillEdge - edgeW, fillEdge + edgeW, dist);
  float haloAlpha = smoothstep(haloEdge - edgeW * 1.5, haloEdge + edgeW * 1.3, dist);

  vec3 inkRgb = u_textColor.rgb;
  if (isVolcActiveIcon > 0.5) {
    inkRgb = vec3(0.78, 0.18, 0.12);
  } else if (isVolcDormantIcon > 0.5) {
    inkRgb = vec3(0.32, 0.27, 0.25);
  } else if (isRuralIcon > 0.5) {
    int rc = int(floor(cat + 0.5));
    if (rc == 50) inkRgb = vec3(0.62, 0.44, 0.12);      // agriculture
    else if (rc == 51) inkRgb = vec3(0.58, 0.22, 0.34); // orchard
    else if (rc == 52) inkRgb = vec3(0.24, 0.46, 0.20); // livestock
    else if (rc == 53) inkRgb = vec3(0.28, 0.24, 0.22); // mining/quarry/saltworks
    else inkRgb = vec3(0.62, 0.27, 0.14);               // rural industry
  } else if (isNaturalIcon > 0.5) {
    int nc = int(floor(cat + 0.5));
    if (nc == 70) inkRgb = vec3(0.36, 0.30, 0.26);      // mountain peak
    else if (nc == 71) inkRgb = vec3(0.18, 0.42, 0.22); // forest
    else inkRgb = vec3(0.16, 0.42, 0.62);               // lake
  } else if (isNaturalText > 0.5) {
    int nt = int(floor(cat + 0.5));
    if (nt == 60) inkRgb = vec3(0.30, 0.25, 0.22);      // peak label
    else if (nt == 61) inkRgb = vec3(0.15, 0.34, 0.18); // forest label
    else inkRgb = vec3(0.14, 0.36, 0.54);               // lake label
  }
  vec3 col = mix(u_haloColor.rgb, inkRgb, fillAlpha);
  float a = max(haloAlpha * u_haloColor.a, fillAlpha * u_textColor.a) * u_layerOpacity;
  if (a < 0.02) discard;
  outColor = vec4(col, a);
  outAux = vec4(0.0, 0.0, 0.0, 0.0);
}
`;

export const POSTPROCESS_VERTEX_GLSL = `#version 300 es
layout(location = 0) in vec2 a_unitQuad;
out vec2 v_uv;
void main() {
  v_uv = a_unitQuad;
  gl_Position = vec4(a_unitQuad * 2.0 - 1.0, 0.0, 1.0);
}
`;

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
