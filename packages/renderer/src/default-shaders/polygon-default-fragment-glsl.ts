// `POLYGON_DEFAULT_FRAGMENT_GLSL`, `SERVICE_BAND_M`, `SERVICE_BAND_MIN_PX`, `OPEN_TRACK_CENTRE_M`, `OPEN_TRACK_HALF_M`.
import {
  CULTURE_COLOR_GLSL,
  LAND_USE_COLOR_GLSL,
  LANGUAGE_COLOR_GLSL,
  POLITY_COLOR_GLSL,
  RELIGION_COLOR_GLSL,
  SUBDIVISION_SHIFT_GLSL,
} from './relief-hillshade-frag.js';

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
uniform float u_useLakeSalinity;
uniform vec4 u_saltLakeColor;
uniform float u_writeOceanAux;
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
  } else if (u_useLakeSalinity > 0.5 && v_meta.y > 2.5 && u_saltLakeColor.a > 0.01) {
    rgb = u_saltLakeColor.rgb;
  } else {
    rgb = u_fillColor.rgb;
  }
  outColor = vec4(rgb, u_fillColor.a * u_layerOpacity);
  // Semantic 4-channel MRT u_sceneAuxTex contract:
  //   r = oceanMask (1.0 ONLY on map-ocean; 0.0 on landmass, lakes, rivers, river-water)
  //   g = dryLandMask (1.0 ONLY on dry landmass; 0.0 on ocean, lakes, and all rivers/river-water)
  //   b = lakeSalinityMask (0.0 non-lake, 0.5 freshwater lake, 1.0 saltwater lake)
  //   a = mapSheetMask (1.0 for base mask writers, 0.0 for overlays preserving aux)
  if (u_writeOceanAux > 0.5) {
    outAux = vec4(1.0, 0.0, 0.0, 1.0);
  } else if (u_writeLandAux > 0.5) {
    outAux = vec4(0.0, 1.0, 0.0, 1.0);
  } else if (u_useLakeSalinity > 0.5) {
    float salinity = v_meta.y > 2.5 ? 1.0 : 0.5;
    outAux = vec4(0.0, 0.0, salinity, 1.0);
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
