import type { StyleLayerSpec } from './style-spec.js';

export const CITY_POLYGON_VERTEX_GLSL = `#version 300 es
layout(location = 0) in vec2 a_pos;
layout(location = 1) in vec4 a_meta;
out vec4 v_meta;
out vec2 v_tilePos;
void main() {
  v_meta = a_meta;
  v_tilePos = a_pos;
  gl_Position = u_tileMatrix * vec4(a_pos, 0.0, 1.0);
}
`;

/**
 * Whether open-line rails and train services are in street-level multi-track geometry (0 or 1,
 * never faded): matches tiles city-tile.ts STATION_TRACK_SPACING_M and STATION_TRACKS_APART_PX
 * (z ~11 at 40°N). Station tracks and platforms themselves are always drawn at full opacity.
 */
export const STATION_TRACKS_SHOWN_GLSL = `
float stationTracksShown(float pxPerMeter) {
  return step(0.125, 3.4 * pxPerMeter);
}
`;

const CITY_PALETTE_FN_GLSL = `
void getStylePalette(
  int s,
  out vec3 ground,
  out vec3 blockCol,
  out vec3 plaza,
  out vec3 flora,
  out vec3 roofA,
  out vec3 roofB,
  out vec3 accent,
  out vec3 waterCol
) {
  switch (s) {
    case 0: // greco-roman
      ground = vec3(0.92, 0.89, 0.83); blockCol = vec3(0.87, 0.83, 0.76); plaza = vec3(0.94, 0.91, 0.85);
      flora = vec3(0.50, 0.64, 0.42); roofA = vec3(0.76, 0.44, 0.31); roofB = vec3(0.88, 0.81, 0.70);
      accent = vec3(0.85, 0.68, 0.40); waterCol = vec3(0.27, 0.53, 0.73); break;
    case 1: // medieval-european
      ground = vec3(0.87, 0.83, 0.75); blockCol = vec3(0.82, 0.78, 0.70); plaza = vec3(0.85, 0.82, 0.77);
      flora = vec3(0.47, 0.63, 0.40); roofA = vec3(0.70, 0.37, 0.28); roofB = vec3(0.42, 0.45, 0.51);
      accent = vec3(0.60, 0.50, 0.37); waterCol = vec3(0.26, 0.48, 0.67); break;
    case 2: // norse-scandinavian
      ground = vec3(0.85, 0.83, 0.77); blockCol = vec3(0.77, 0.74, 0.68); plaza = vec3(0.81, 0.77, 0.70);
      flora = vec3(0.43, 0.57, 0.41); roofA = vec3(0.54, 0.40, 0.29); roofB = vec3(0.66, 0.31, 0.25);
      accent = vec3(0.51, 0.57, 0.44); waterCol = vec3(0.22, 0.44, 0.63); break;
    case 3: // eastern-slavic
      ground = vec3(0.84, 0.80, 0.72); blockCol = vec3(0.78, 0.74, 0.65); plaza = vec3(0.86, 0.82, 0.75);
      flora = vec3(0.45, 0.60, 0.38); roofA = vec3(0.58, 0.45, 0.32); roofB = vec3(0.46, 0.39, 0.34);
      accent = vec3(0.28, 0.64, 0.54); waterCol = vec3(0.25, 0.48, 0.66); break;
    case 4: // islamic-persianate
      ground = vec3(0.93, 0.87, 0.73); blockCol = vec3(0.88, 0.81, 0.66); plaza = vec3(0.94, 0.88, 0.76);
      flora = vec3(0.35, 0.62, 0.38); roofA = vec3(0.82, 0.68, 0.48); roofB = vec3(0.87, 0.79, 0.64);
      accent = vec3(0.18, 0.56, 0.71); waterCol = vec3(0.22, 0.55, 0.72); break;
    case 5: // egyptian-mesopotamian
      ground = vec3(0.94, 0.86, 0.69); blockCol = vec3(0.89, 0.80, 0.61); plaza = vec3(0.95, 0.90, 0.78);
      flora = vec3(0.40, 0.60, 0.34); roofA = vec3(0.78, 0.60, 0.40); roofB = vec3(0.84, 0.70, 0.52);
      accent = vec3(0.86, 0.74, 0.44); waterCol = vec3(0.22, 0.52, 0.70); break;
    case 6: // south-asian
      ground = vec3(0.91, 0.84, 0.71); blockCol = vec3(0.86, 0.77, 0.63); plaza = vec3(0.93, 0.86, 0.74);
      flora = vec3(0.42, 0.62, 0.36); roofA = vec3(0.76, 0.45, 0.32); roofB = vec3(0.82, 0.60, 0.38);
      accent = vec3(0.85, 0.53, 0.34); waterCol = vec3(0.24, 0.54, 0.68); break;
    case 7: // southeast-asian
      ground = vec3(0.76, 0.80, 0.64); blockCol = vec3(0.72, 0.76, 0.59); plaza = vec3(0.84, 0.79, 0.67);
      flora = vec3(0.35, 0.58, 0.33); roofA = vec3(0.64, 0.42, 0.27); roofB = vec3(0.75, 0.44, 0.30);
      accent = vec3(0.82, 0.67, 0.42); waterCol = vec3(0.23, 0.52, 0.66); break;
    case 8: // east-asian
      ground = vec3(0.89, 0.88, 0.83); blockCol = vec3(0.84, 0.82, 0.77); plaza = vec3(0.91, 0.89, 0.85);
      flora = vec3(0.44, 0.62, 0.42); roofA = vec3(0.36, 0.42, 0.50); roofB = vec3(0.31, 0.35, 0.41);
      accent = vec3(0.74, 0.24, 0.20); waterCol = vec3(0.26, 0.51, 0.68); break;
    case 9: // nomadic
      ground = vec3(0.84, 0.83, 0.69); blockCol = vec3(0.79, 0.78, 0.63); plaza = vec3(0.86, 0.80, 0.68);
      flora = vec3(0.56, 0.65, 0.43); roofA = vec3(0.95, 0.93, 0.87); roofB = vec3(0.87, 0.83, 0.74);
      accent = vec3(0.66, 0.30, 0.24); waterCol = vec3(0.28, 0.50, 0.66); break;
    case 10: // west-african
      ground = vec3(0.86, 0.72, 0.58); blockCol = vec3(0.80, 0.65, 0.50); plaza = vec3(0.88, 0.76, 0.63);
      flora = vec3(0.42, 0.58, 0.34); roofA = vec3(0.73, 0.42, 0.28); roofB = vec3(0.79, 0.55, 0.36);
      accent = vec3(0.82, 0.63, 0.32); waterCol = vec3(0.26, 0.50, 0.65); break;
    case 11: // east-southern-african
      ground = vec3(0.87, 0.83, 0.75); blockCol = vec3(0.80, 0.76, 0.68); plaza = vec3(0.91, 0.88, 0.81);
      flora = vec3(0.48, 0.60, 0.38); roofA = vec3(0.72, 0.59, 0.38); roofB = vec3(0.86, 0.82, 0.74);
      accent = vec3(0.60, 0.57, 0.51); waterCol = vec3(0.21, 0.54, 0.70); break;
    case 12: // mississippian
      ground = vec3(0.86, 0.79, 0.62); blockCol = vec3(0.81, 0.75, 0.58); plaza = vec3(0.90, 0.83, 0.67);
      flora = vec3(0.49, 0.63, 0.39); roofA = vec3(0.68, 0.51, 0.32); roofB = vec3(0.55, 0.41, 0.27);
      accent = vec3(0.76, 0.56, 0.34); waterCol = vec3(0.25, 0.49, 0.67); break;
    case 13: // puebloan
      ground = vec3(0.88, 0.76, 0.62); blockCol = vec3(0.83, 0.69, 0.54); plaza = vec3(0.91, 0.81, 0.68);
      flora = vec3(0.55, 0.61, 0.45); roofA = vec3(0.79, 0.58, 0.39); roofB = vec3(0.76, 0.48, 0.37);
      accent = vec3(0.23, 0.67, 0.66); waterCol = vec3(0.26, 0.53, 0.67); break;
    case 14: // central-mexican
      ground = vec3(0.88, 0.87, 0.82); blockCol = vec3(0.82, 0.80, 0.75); plaza = vec3(0.93, 0.91, 0.87);
      flora = vec3(0.32, 0.61, 0.36); roofA = vec3(0.89, 0.85, 0.78); roofB = vec3(0.75, 0.38, 0.30);
      accent = vec3(0.27, 0.60, 0.49); waterCol = vec3(0.23, 0.54, 0.70); break;
    case 15: // maya
      ground = vec3(0.65, 0.75, 0.55); blockCol = vec3(0.71, 0.76, 0.60); plaza = vec3(0.93, 0.91, 0.85);
      flora = vec3(0.31, 0.56, 0.31); roofA = vec3(0.90, 0.86, 0.75); roofB = vec3(0.73, 0.61, 0.39);
      accent = vec3(0.73, 0.30, 0.27); waterCol = vec3(0.24, 0.53, 0.65); break;
    case 16: // andean
      ground = vec3(0.77, 0.77, 0.68); blockCol = vec3(0.73, 0.72, 0.65); plaza = vec3(0.85, 0.83, 0.78);
      flora = vec3(0.46, 0.61, 0.37); roofA = vec3(0.75, 0.61, 0.37); roofB = vec3(0.45, 0.47, 0.52);
      accent = vec3(0.84, 0.68, 0.33); waterCol = vec3(0.26, 0.50, 0.68); break;
    case 17: // polynesian
      ground = vec3(0.63, 0.77, 0.54); blockCol = vec3(0.70, 0.78, 0.57); plaza = vec3(0.56, 0.55, 0.53);
      flora = vec3(0.34, 0.63, 0.35); roofA = vec3(0.78, 0.65, 0.42); roofB = vec3(0.63, 0.47, 0.30);
      accent = vec3(0.88, 0.85, 0.79); waterCol = vec3(0.18, 0.60, 0.73); break;
    case 18: // subterranean-hold
      ground = vec3(0.58, 0.60, 0.64); blockCol = vec3(0.52, 0.54, 0.59); plaza = vec3(0.68, 0.69, 0.72);
      flora = vec3(0.38, 0.50, 0.40); roofA = vec3(0.45, 0.47, 0.52); roofB = vec3(0.35, 0.37, 0.42);
      accent = vec3(0.88, 0.56, 0.22); waterCol = vec3(0.21, 0.46, 0.63); break;
    case 19: // hillside-burrow
      ground = vec3(0.66, 0.79, 0.50); blockCol = vec3(0.61, 0.75, 0.46); plaza = vec3(0.79, 0.78, 0.67);
      flora = vec3(0.38, 0.64, 0.33); roofA = vec3(0.45, 0.67, 0.36); roofB = vec3(0.53, 0.71, 0.40);
      accent = vec3(0.76, 0.54, 0.28); waterCol = vec3(0.27, 0.56, 0.72); break;
    case 20: // sylvan-canopy
      ground = vec3(0.33, 0.53, 0.35); blockCol = vec3(0.38, 0.58, 0.38); plaza = vec3(0.55, 0.70, 0.46);
      flora = vec3(0.25, 0.48, 0.30); roofA = vec3(0.78, 0.59, 0.34); roofB = vec3(0.68, 0.49, 0.28);
      accent = vec3(0.88, 0.82, 0.55); waterCol = vec3(0.23, 0.54, 0.64); break;
    case 21: // xianxia-celestial
      ground = vec3(0.80, 0.86, 0.82); blockCol = vec3(0.75, 0.82, 0.78); plaza = vec3(0.91, 0.93, 0.90);
      flora = vec3(0.40, 0.63, 0.48); roofA = vec3(0.32, 0.58, 0.56); roofB = vec3(0.29, 0.48, 0.62);
      accent = vec3(0.88, 0.73, 0.32); waterCol = vec3(0.30, 0.62, 0.72); break;
    case 22: // naga-amphibious
      ground = vec3(0.68, 0.82, 0.77); blockCol = vec3(0.60, 0.77, 0.72); plaza = vec3(0.86, 0.89, 0.84);
      flora = vec3(0.26, 0.58, 0.48); roofA = vec3(0.84, 0.51, 0.52); roofB = vec3(0.26, 0.63, 0.59);
      accent = vec3(0.93, 0.78, 0.68); waterCol = vec3(0.16, 0.52, 0.65); break;
    case 23: // cyclopean-primordial
      ground = vec3(0.38, 0.39, 0.43); blockCol = vec3(0.33, 0.34, 0.38); plaza = vec3(0.26, 0.27, 0.32);
      flora = vec3(0.36, 0.46, 0.38); roofA = vec3(0.58, 0.51, 0.34); roofB = vec3(0.24, 0.25, 0.30);
      accent = vec3(0.82, 0.66, 0.30); waterCol = vec3(0.17, 0.36, 0.50); break;
    case 24: // insectoid-hive
      ground = vec3(0.84, 0.77, 0.57); blockCol = vec3(0.79, 0.71, 0.50); plaza = vec3(0.89, 0.81, 0.58);
      flora = vec3(0.48, 0.57, 0.35); roofA = vec3(0.75, 0.52, 0.23); roofB = vec3(0.56, 0.37, 0.20);
      accent = vec3(0.88, 0.69, 0.26); waterCol = vec3(0.32, 0.52, 0.56); break;
    case 25: // living-flora
      ground = vec3(0.72, 0.82, 0.64); blockCol = vec3(0.66, 0.77, 0.57); plaza = vec3(0.82, 0.86, 0.70);
      flora = vec3(0.34, 0.62, 0.34); roofA = vec3(0.58, 0.75, 0.32); roofB = vec3(0.87, 0.71, 0.34);
      accent = vec3(0.84, 0.48, 0.56); waterCol = vec3(0.26, 0.58, 0.66); break;
    case 26: // clockwork-automaton
    default:
      ground = vec3(0.74, 0.75, 0.76); blockCol = vec3(0.68, 0.70, 0.72); plaza = vec3(0.80, 0.81, 0.82);
      flora = vec3(0.42, 0.56, 0.45); roofA = vec3(0.74, 0.54, 0.30); roofB = vec3(0.34, 0.46, 0.58);
      accent = vec3(0.86, 0.69, 0.32); waterCol = vec3(0.22, 0.47, 0.64); break;
  }
}

vec3 harmonizeCityTheme(vec3 rgb, float themeMode) {
  if (themeMode > 0.5 && themeMode < 1.5) {
    // Fantasy Parchment: warm ink & aged vellum toning preserving cultural hues
    float lum = dot(rgb, vec3(0.299, 0.587, 0.114));
    vec3 sepia = vec3(lum * 1.08, lum * 0.92, lum * 0.65);
    vec3 warm = mix(rgb, sepia, 0.56);
    return mix(warm, vec3(0.93, 0.86, 0.69), 0.22);
  }
  if (themeMode > 1.5 && themeMode < 2.5) {
    // Topographic Relief: crisp architectural contrast with mild mineral cohesion
    float lum = dot(rgb, vec3(0.299, 0.587, 0.114));
    return mix(rgb, vec3(lum), 0.10);
  }
  if (themeMode > 2.5) {
    // Biomes: slightly warmer organic cohesion
    return mix(rgb, rgb * vec3(1.02, 1.0, 0.96), 0.15);
  }
  return rgb;
}
`;

export const CITY_POLYGON_FRAGMENT_GLSL = `#version 300 es
precision highp float;
uniform float u_themeMode;
uniform float u_pxPerMeter;
in vec4 v_meta;
in vec2 v_tilePos;
layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outAux;

${CITY_PALETTE_FN_GLSL}

void main() {
  int styleIdx = clamp(int(floor(v_meta.y + 0.5)), 0, 26);
  int role = int(floor(v_meta.z + 0.5));
  float tone = floor(mod(v_meta.w + 0.01, 10.0));

  vec3 ground, blockCol, plaza, flora, roofA, roofB, accent, waterCol;
  getStylePalette(styleIdx, ground, blockCol, plaza, flora, roofA, roofB, accent, waterCol);

  float fidHash = fract(sin(v_meta.x * 12.9898 + tone * 78.233) * 43758.5453);
  vec3 col = ground;
  float alpha = 1.0;

  if (role == 0) {
    // Subtle urban ground tint so terrain, relief, and political base integrate seamlessly with zero sticker edge
    col = ground;
    alpha = 0.13;
  } else if (role == 1) {
    col = blockCol * (0.97 + fidHash * 0.06);
    alpha = 0.38;
  } else if (role == 2) {
    // Paved plaza flagstone texture (derivative-antialiased so it resolves cleanly without zoom fade)
    float pFreq = max(fwidth(v_tilePos.x * 0.18), fwidth(v_tilePos.y * 0.18));
    float pGrid = smoothstep(0.92, 1.0, max(abs(fract(v_tilePos.x * 0.18) - 0.5), abs(fract(v_tilePos.y * 0.18) - 0.5)) * 2.0);
    col = mix(plaza, plaza * 0.90, pGrid * (1.0 - smoothstep(0.20, 0.55, pFreq)) * 0.45);
    alpha = 0.88;
  } else if (role == 3) {
    if (tone >= 1.5 && tone < 2.5) {
      // Rail right-of-way landscaped greenway embankment (reads clearly even on green polity fills)
      col = mix(flora * 0.84, ground, 0.10) * (0.96 + fidHash * 0.06);
      alpha = 0.66;
    } else {
      col = mix(flora, ground, 0.22) * (0.95 + fidHash * 0.08);
      alpha = 0.52;
    }
  } else if (role == 4) {
    col = mix(flora, accent, 0.14);
    alpha = 0.56;
  } else if (role == 5) {
    // Arable field parcel: tone-varied crop/fallow palette (wheat gold, spring green, ploughed loam, barley straw) + anti-aliased furrows
    float fFreq = fwidth((v_tilePos.x + v_tilePos.y) * 0.45);
    float furrow = 0.5 + 0.5 * sin((v_tilePos.x + v_tilePos.y) * 0.45);
    vec3 cropCol = vec3(0.79, 0.72, 0.44);
    if (tone >= 0.5 && tone < 1.5) cropCol = mix(flora, vec3(0.62, 0.75, 0.42), 0.55);
    else if (tone >= 1.5 && tone < 2.5) cropCol = mix(ground, vec3(0.66, 0.55, 0.38), 0.52);
    else if (tone >= 2.5) cropCol = vec3(0.84, 0.77, 0.52);
    col = mix(cropCol, ground, 0.12) * (0.92 + fidHash * 0.11) * (0.94 + furrow * 0.09 * (1.0 - smoothstep(0.35, 0.90, fFreq)));
    alpha = 0.66;
  } else if (role == 6) {
    col = mix(plaza, blockCol, 0.30 + clamp(tone, 0.0, 3.0) * 0.12);
    alpha = 0.62;
  } else if (role == 7) {
    if (tone >= 2.5) {
      col = flora * 0.68;
      alpha = 0.72;
    } else {
      col = mix(ground, flora, 0.48 + clamp(tone, 0.0, 2.0) * 0.07) * (0.97 + fidHash * 0.05);
      alpha = 0.36;
    }
  } else if (role == 8) {
    // Station platform (tone 0 side/island, 1 concourse, 2 loading bank or dock, 3 turntable pit): pale dressed
    // stone, lighter and cooler than any plaza, with a dark coping edge (city-streets lineKind 24).
    // Always drawn at full opacity so fine rail detail scales seamlessly as you approach.
    vec3 stone = tone > 1.5 ? vec3(0.78, 0.74, 0.67) : (tone > 0.5 ? vec3(0.91, 0.89, 0.84) : vec3(0.88, 0.88, 0.86));
    col = mix(stone, plaza, 0.10);
    // Tone 3: an engine turntable's pit (station-layout.ts, rule 14 of core rail-stations.ts): a
    // sunken ring of dark ash and ballast inside its coping, the bridge's track across it.
    if (tone > 2.5) col = vec3(0.42, 0.39, 0.35);
    alpha = 0.97;
  } else if (role >= 10 && role <= 17) {
    if (role == 15) {
      // Quay / pier / breakwater: crisp warm cut-stone masonry wharf
      col = mix(plaza, vec3(0.68, 0.63, 0.55), 0.52);
      alpha = 0.98;
    } else if (role == 11) {
      col = waterCol * 0.84;
      alpha = 0.92;
    } else if (role == 14) {
      col = mix(waterCol, accent, 0.16);
      alpha = 0.86;
    } else if (role == 16) {
      col = mix(waterCol, plaza, 0.18);
      alpha = 0.92;
    } else if (role == 17) {
      col = mix(waterCol * 0.85, accent, 0.18);
      alpha = 0.92;
    } else {
      col = waterCol;
      alpha = 0.92;
    }
  } else if (role == 20) {
    // Drop shadow underneath elevated roofs (tone carries heightClass 1..4)
    col = (u_themeMode > 0.5 && u_themeMode < 1.5) ? vec3(0.19, 0.13, 0.09) : vec3(0.09, 0.09, 0.12);
    alpha = clamp(0.18 + clamp(tone, 1.0, 4.0) * 0.035, 0.18, 0.32);
  } else if (role == 21) {
    float tMix = clamp(tone / 3.0, 0.0, 1.0);
    col = mix(roofA, roofB, tMix) * (0.93 + fidHash * 0.12);
    alpha = 0.97;
  } else if (role == 22) {
    float tMix = clamp(tone / 3.0, 0.0, 1.0);
    col = mix(roofB, accent, 0.32 + tMix * 0.22);
    alpha = 0.97;
  } else if (role == 23) {
    float tMix = clamp(tone / 3.0, 0.0, 1.0);
    col = mix(roofA, accent, 0.44 + tMix * 0.22);
    alpha = 0.98;
  } else if (role == 30) {
    col = mix(plaza, accent, 0.20);
    alpha = 0.97;
  } else if (role == 31) {
    col = mix(roofA, accent, 0.42 + (tone / 3.0) * 0.16);
    alpha = 0.98;
  } else if (role == 32) {
    col = mix(accent, vec3(1.0, 0.96, 0.84), 0.20);
    alpha = 0.99;
  } else if (role == 33) {
    col = mix(plaza, flora, 0.28);
    alpha = 0.94;
  } else if (role == 34) {
    col = mix(waterCol, accent, 0.22);
    alpha = 0.94;
  } else if (role == 35) {
    col = mix(accent, roofA, 0.52);
    alpha = 0.68;
  } else if (role == 40) {
    col = mix(plaza, vec3(0.42, 0.39, 0.35), 0.46);
    alpha = 0.98;
  } else if (role == 41) {
    col = mix(plaza, vec3(0.36, 0.34, 0.31), 0.52);
    alpha = 0.98;
  } else if (role == 42) {
    col = mix(accent, vec3(0.42, 0.36, 0.31), 0.42);
    alpha = 0.98;
  } else if (role == 43) {
    // Ancient bleached precursor ruin masonry: high-contrast pale weathered limestone with subtle moss flecks
    float moss = smoothstep(0.62, 0.96, fract(sin(dot(floor(v_tilePos * 0.22), vec2(12.9898, 78.233))) * 43758.5453));
    vec3 limestone = vec3(0.84, 0.81, 0.74);
    vec3 rubble = vec3(0.71, 0.68, 0.61);
    if (tone < 0.5) {
      col = mix(rubble, flora * 0.82, 0.12 + moss * 0.16);
      alpha = 0.90;
    } else if (tone < 1.5) {
      col = mix(rubble * 0.92, flora * 0.76, 0.25 + moss * 0.14);
      alpha = 0.88;
    } else if (tone < 2.5) {
      col = mix(limestone, flora * 0.70, moss * 0.14);
      alpha = 0.98;
    } else {
      col = mix(limestone * 1.04, vec3(0.92, 0.89, 0.82), 0.35);
      alpha = 0.99;
    }
  } else if (role == 44) {
    // Grazing pasture / meadow: lush soft pasture green with delicate organic grass mottling
    float grassMottle = fract(sin(dot(floor(v_tilePos * 0.14), vec2(12.9898, 78.233))) * 43758.5453);
    vec3 meadow = mix(flora, vec3(0.64, 0.79, 0.46), 0.52);
    col = meadow * (0.94 + (fidHash * 0.06 + grassMottle * 0.05));
    alpha = 0.58;
  } else if (role == 45) {
    // Orchard / vineyard / tea grove: cultivated warm ground with crisp derivative-antialiased canopy/vine dots
    vec2 gPos = v_tilePos * 0.24;
    float gFreq = max(fwidth(gPos.x), fwidth(gPos.y));
    vec2 cellUv = fract(gPos) - 0.5;
    float dotMask = (1.0 - smoothstep(0.20, 0.34, length(cellUv))) * (1.0 - smoothstep(0.28, 0.65, gFreq));
    vec3 soil = mix(flora, vec3(0.68, 0.56, 0.38), 0.36);
    vec3 foliage = mix(flora * 0.74, vec3(0.42, 0.54, 0.30), 0.35);
    col = mix(soil, foliage, dotMask * 0.65) * (0.96 + fidHash * 0.06);
    alpha = 0.64;
  } else if (role == 46) {
    // Flooded rice paddy / chinampa bed: glistening shallow water tinted with emerald-jade shoots
    float pFreq = fwidth(v_tilePos.y * 0.35);
    float sheen = 0.5 + 0.5 * sin(v_tilePos.y * 0.35 + v_tilePos.x * 0.08);
    vec3 paddyBase = mix(waterCol, flora, 0.42 + clamp(tone, 0.0, 3.0) * 0.06);
    col = mix(paddyBase, vec3(0.76, 0.88, 0.82), sheen * 0.14 * (1.0 - smoothstep(0.30, 0.85, pFreq)));
    alpha = 0.74;
  } else if (role == 47) {
    // Quarry pit / mine bench excavation: stepped cut-rock mineral strata
    float qFreq = fwidth(v_tilePos.y * 0.42);
    float strata = 0.5 + 0.5 * sin(v_tilePos.y * 0.42 + tone * 1.4);
    vec3 rockLight = vec3(0.66, 0.62, 0.55);
    vec3 rockDark = vec3(0.46, 0.43, 0.39);
    col = mix(rockLight, rockDark, clamp(tone / 3.0, 0.0, 1.0)) * (0.93 + strata * 0.09 * (1.0 - smoothstep(0.35, 0.90, qFreq)));
    alpha = 0.86;
  } else if (role == 48) {
    // Evaporation salt pan: crystalline saline brine basin with bright crust tint
    vec3 brineA = vec3(0.82, 0.90, 0.91);
    vec3 brineB = vec3(0.95, 0.96, 0.92);
    col = mix(brineA, brineB, clamp(tone / 3.0, 0.0, 1.0)) * (0.97 + fidHash * 0.04);
    alpha = 0.88;
  } else if (role == 49) {
    // Compacted farmstead / smelter / kiln / tannery working yard
    col = mix(ground, vec3(0.56, 0.50, 0.43), 0.42 + clamp(tone, 0.0, 3.0) * 0.07) * (0.96 + fidHash * 0.06);
    alpha = 0.68;
  }

  col = harmonizeCityTheme(col, u_themeMode);
  float finalAlpha = alpha * u_layerOpacity;
  if (finalAlpha < 0.01) discard;
  outColor = vec4(col, finalAlpha);
  outAux = vec4(0.0, 0.0, 0.0, 0.0);
}
`;

export const CITY_LINE_VERTEX_GLSL = `#version 300 es
layout(location = 0) in vec2 a_pos;
layout(location = 1) in vec2 a_extrude;
layout(location = 2) in vec2 a_uv;
layout(location = 3) in vec4 a_meta;
uniform float u_pxPerMeter;
out vec2 v_uv;
out vec2 v_lineMetrics;
out vec4 v_meta;
void main() {
  v_uv = a_uv;
  // Exact pixel scale per tile unit even when displaying a parent ancestor fallback tile
  float pxPerTileUnit = (512.0 * exp2(u_zoom - u_tileCoord.x)) / 4096.0;
  float physWidthPx = max(0.05, a_meta.z * pxPerTileUnit);
  int lineKind = int(floor(a_meta.w + 0.5));

  // Keep street hierarchy, bridges, rail spurs, and walls legible from z7.2..z15 while scaling 1:1 physically above.
  // Floor curves match regional paved/unpaved/trail roads in default-shaders.ts for seamless gate handoffs.
  float desiredWidthPx = physWidthPx;
  if (lineKind == 0 || lineKind == 6) {
    desiredWidthPx = max(physWidthPx, mix(2.75, 4.4, smoothstep(7.2, 13.5, u_zoom)));
  } else if (lineKind == 1) {
    desiredWidthPx = max(physWidthPx, mix(1.20, 2.6, smoothstep(7.2, 14.0, u_zoom)));
  } else if (lineKind == 2) {
    desiredWidthPx = max(physWidthPx, mix(0.75, 1.8, smoothstep(7.2, 15.0, u_zoom)));
  } else if (lineKind == 3) {
    desiredWidthPx = max(physWidthPx, mix(3.1, 5.4, smoothstep(7.2, 13.5, u_zoom)));
  } else if (lineKind == 4) {
    desiredWidthPx = max(physWidthPx, mix(1.20, 2.6, smoothstep(7.2, 14.0, u_zoom)));
  } else if (lineKind == 7) {
    // One station track: true physical width, crisp 1.4 px floor matching freight & open-line tracks
    desiredWidthPx = max(physWidthPx, 1.4);
  } else if (lineKind == 25) {
    // A freight branch or depot track (tiles FREIGHT_TRACK_LINE_KIND)
    desiredWidthPx = max(physWidthPx, 1.4);
  } else if (lineKind == 24) {
    // Platform edge (coping): true physical width with subpixel AA
    desiredWidthPx = physWidthPx;
  } else if (lineKind >= 10 && lineKind <= 19) {
    desiredWidthPx = max(physWidthPx, mix(1.5, 3.8, smoothstep(7.8, 13.5, u_zoom)));
  } else if (lineKind >= 26 && lineKind <= 33) {
    // A street's crossing of a railway (tiles RAIL_BRIDGE_LINE_KIND, LEVEL_CROSSING_LINE_KIND): never
    // narrower than the street it carries is drawn (kinds 0, 1, 2, 4 above); a bridge (its deck,
    // parapets and shadow) wider by the parapets and shadow
    int t = (lineKind - 26) - 4 * ((lineKind - 26) / 4);
    float streetPx = t == 0 ? mix(2.75, 4.4, smoothstep(7.2, 13.5, u_zoom)) : t == 1 ? mix(1.20, 2.6, smoothstep(7.2, 14.0, u_zoom)) : t == 2 ? mix(0.75, 1.8, smoothstep(7.2, 15.0, u_zoom)) : mix(1.20, 2.6, smoothstep(7.2, 14.0, u_zoom));
    desiredWidthPx = max(physWidthPx, lineKind <= 29 ? streetPx * 1.25 + 3.0 : streetPx);
  } else if (lineKind == 34) {
    // The rails through a level crossing: physical width with crisp 1 px floor
    desiredWidthPx = max(physWidthPx, 1.0);
  } else if (lineKind == 35) {
    // A railway bridge's deck (tiles RAIL_BRIDGE_DECK_LINE_KIND): wider than the track it carries
    desiredWidthPx = max(physWidthPx, 3.6);
  } else if (lineKind >= 36 && lineKind <= 38) {
    // Field hedgerows, dry-stone field walls & timber fences: pure true physical width + smooth subpixel AA
    // so field boundaries scale continuously from z7..z20 with zero abrupt pop-in!
    desiredWidthPx = physWidthPx;
  } else if (lineKind == 39) {
    // Unpaved rural dirt track / cart lane through countryside sites (matches incoming trail/cart road)
    desiredWidthPx = max(physWidthPx, mix(0.65, 1.5, smoothstep(8.5, 15.0, u_zoom)));
  }

  float minRasterPx = 1.15 / max(u_pixelRatio, 1.0);
  float geomWidthPx = max(desiredWidthPx, minRasterPx);
  float subpixelAlpha = clamp(desiredWidthPx / max(geomWidthPx, 0.001), 0.0, 1.0);

  v_meta = vec4(a_meta.x, a_meta.y, a_meta.w, subpixelAlpha);
  v_lineMetrics = vec2(a_uv.x * pxPerTileUnit, geomWidthPx * 0.5);

  float tilePerPx = 1.0 / max(pxPerTileUnit, 1e-6);
  vec2 offsetPos = a_pos + a_extrude * (geomWidthPx * 0.5 * tilePerPx);
  // Below ~z16, pixel-width service stripes can be slightly wider than the track's ground metres;
  // extend street railway bridge ends outward by a small pixel cushion that vanishes at true physical scale.
  if (lineKind >= 26 && lineKind <= 29 && u_pxPerMeter > 0.0) {
    float bridgeEndPadPx = mix(5.5, 0.0, smoothstep(0.45, 1.35, u_pxPerMeter));
    if (bridgeEndPadPx > 0.01) {
      vec2 normal = a_extrude * a_uv.y;
      vec2 tangent = vec2(normal.y, -normal.x);
      float endSign = a_uv.x < 0.001 ? -1.0 : 1.0;
      offsetPos += tangent * (endSign * bridgeEndPadPx * tilePerPx);
    }
  }
  gl_Position = u_tileMatrix * vec4(offsetPos, 0.0, 1.0);
}
`;

export const CITY_LINE_FRAGMENT_GLSL = `#version 300 es
precision highp float;
uniform float u_themeMode;
uniform float u_roadPass;
in vec2 v_uv;
in vec2 v_lineMetrics;
in vec4 v_meta;
layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outAux;

${CITY_PALETTE_FN_GLSL}

void main() {
  if (v_meta.w < 0.01) discard;
  int styleIdx = clamp(int(floor(v_meta.y + 0.5)), 0, 26);
  int lineKind = int(floor(v_meta.z + 0.5));

  // Multi-pass road compositing for city-streets:
  //   u_roadPass == 1.0 -> casing pass (all road kerbs/borders beneath decks)
  //   u_roadPass == 2.0 -> deck pass (all road inner pavements fused cleanly across intersections)
  //   u_roadPass == 3.0 -> bridges & rail spurs cleanly on top
  //   u_roadPass == 0.0 -> single-pass default (walls, details, or fallback callers)
  bool passCasing = u_roadPass > 0.5 && u_roadPass < 1.5;
  bool passDeck = u_roadPass > 1.5 && u_roadPass < 2.5;
  bool passOver = u_roadPass > 2.5;
  if (passCasing && (lineKind == 3 || lineKind == 7 || lineKind == 25)) discard;
  if (passDeck && (lineKind == 3 || lineKind == 5 || lineKind == 7 || lineKind == 25 || lineKind == 8)) discard;
  if (passOver && (lineKind != 3 && lineKind != 7)) discard;

  vec3 ground, blockCol, plaza, flora, roofA, roofB, accent, waterCol;
  getStylePalette(styleIdx, ground, blockCol, plaza, flora, roofA, roofB, accent, waterCol);

  float absY = abs(v_uv.y);
  float sPx = v_lineMetrics.x;
  float halfW = max(v_lineMetrics.y, 1.0);
  float aaY = clamp(0.65 / halfW, 0.015, 0.22);

  vec3 col = plaza;
  float mask = 1.0 - smoothstep(1.0 - aaY * 1.35, 1.0, absY);
  float alpha = 1.0;

  if (lineKind == 0) {
    // Primary arterial boulevard: matches overworld paved highway amber-terracotta deck & dark umber kerbs
    alpha = 1.0;
    float core = 1.0 - smoothstep(0.56 - aaY, 0.56 + aaY, absY);
    vec3 kerb = vec3(0.26, 0.13, 0.06);
    vec3 road = vec3(0.85, 0.53, 0.20);
    float centerDash = (1.0 - smoothstep(0.08, 0.15, absY)) * step(0.45, fract(sPx / 16.0)) * smoothstep(3.5, 5.0, halfW);
    road = mix(road, kerb, centerDash * 0.22);
    if (passCasing) {
      col = kerb;
    } else if (passDeck) {
      col = road;
      mask = core;
    } else {
      col = mix(kerb, road, core);
    }
  } else if (lineKind == 1) {
    // Secondary street: lighter warm amber-ochre deck in the same overworld road family
    alpha = 1.0;
    float core = 1.0 - smoothstep(0.62 - aaY, 0.62 + aaY, absY);
    vec3 kerb = vec3(0.36, 0.21, 0.11);
    vec3 road = vec3(0.91, 0.72, 0.44);
    if (passCasing) {
      col = kerb;
    } else if (passDeck) {
      col = road;
      mask = core;
    } else {
      col = mix(kerb, road, core);
    }
  } else if (lineKind == 2) {
    // Alleyway / neighborhood lane
    alpha = 0.90;
    float core = 1.0 - smoothstep(0.62 - aaY, 0.62 + aaY, absY);
    vec3 kerb = vec3(0.46, 0.31, 0.19);
    vec3 road = vec3(0.90, 0.79, 0.59);
    if (passCasing) {
      col = kerb;
    } else if (passDeck) {
      col = road;
      mask = core;
    } else {
      col = mix(kerb, road, core);
    }
  } else if (lineKind == 3) {
    // River/canal bridge: overworld-matched roadway deck framed by bold dark parapets
    alpha = 1.0;
    float deck = 1.0 - smoothstep(0.56 - aaY, 0.56 + aaY, absY);
    vec3 parapet = vec3(0.20, 0.11, 0.06);
    vec3 deckCol = vec3(0.86, 0.56, 0.23);
    float joint = (1.0 - smoothstep(0.8, 1.6, abs(mod(sPx, 14.0) - 7.0))) * smoothstep(3.0, 4.5, halfW);
    deckCol = mix(deckCol, parapet, joint * 0.18);
    col = mix(parapet, deckCol, deck);
  } else if (lineKind == 4) {
    // Sylvan canopy walk / living root bridge
    alpha = 0.95;
    float core = 1.0 - smoothstep(0.64 - aaY, 0.64 + aaY, absY);
    if (passCasing) {
      col = roofB * 0.55;
    } else if (passDeck) {
      col = roofA;
      mask = core;
    } else {
      col = mix(roofB * 0.55, roofA, core);
    }
  } else if (lineKind == 5) {
    // Dashed subterranean corridor / kiva gallery / mainspring conduit
    alpha = 0.88;
    float period = max(10.0, halfW * 3.2);
    float phase = fract(sPx / period);
    if (phase > 0.56) discard;
    float core = 1.0 - smoothstep(0.60 - aaY, 0.60 + aaY, absY);
    col = mix(vec3(0.18, 0.14, 0.12), accent, core);
  } else if (lineKind == 6) {
    // Raised causeway (sacbe / amphibious boulevard) harmonized with overworld roads
    alpha = 1.0;
    float core = 1.0 - smoothstep(0.58 - aaY, 0.58 + aaY, absY);
    vec3 kerb = vec3(0.26, 0.13, 0.06);
    vec3 deck = vec3(0.87, 0.58, 0.26);
    if (passCasing) {
      col = kerb;
    } else if (passDeck) {
      col = deck;
      mask = core;
    } else {
      col = mix(kerb, deck, core);
    }
  } else if (lineKind == 7 || lineKind == 25) {
    // One station track in the overworld rail's language (default-shaders.ts isRail): a light bed,
    // two dark rails at gauge (about half the sleeper length apart) and dark sleepers across it.
    // Always drawn at full opacity; resolves smoothly from a crisp dark rail core to twin rails as pixel width grows.
    vec3 railDark = vec3(0.07, 0.09, 0.12);
    vec3 railLight = vec3(0.98, 0.99, 1.0);
    float pxHalfW = v_lineMetrics.y;
    float detail = smoothstep(1.1, 1.8, pxHalfW);
    float aaR = clamp(0.6 / max(pxHalfW, 0.5), 0.02, 0.4);
    // Each rail at least 1.2 px thick so it reads on a light ground
    float railHalf = max(0.13, 0.6 / max(pxHalfW, 0.5));
    float twinRail = 1.0 - smoothstep(railHalf - aaR, railHalf + aaR, abs(absY - 0.53));
    float core = 1.0 - smoothstep(0.7 - aaR, 0.7 + aaR, absY);
    float rails = mix(core, twinRail, detail);
    float tiePeriod = clamp(2.8 * pxHalfW, 4.5, 10.5);
    float tieHalf = min(1.1, tiePeriod * 0.2);
    float tieDist = abs(mod(sPx, tiePeriod) - tiePeriod * 0.5);
    float tie = (1.0 - smoothstep(tieHalf - 0.4, tieHalf + 0.4, tieDist)) * (1.0 - smoothstep(0.86 - aaR, 0.86 + aaR, absY));
    float dark = clamp(max(rails, tie), 0.0, 1.0);
    outColor = vec4(mix(railLight, railDark, dark), 0.98 * mask * v_meta.w * u_layerOpacity);
    if (outColor.a < 0.01) discard;
    outAux = vec4(0.0, 0.0, 0.0, 0.0);
    return;
  } else if (lineKind == 24) {
    // Platform edge: dark coping stone
    col = mix(vec3(0.33, 0.31, 0.29), plaza, 0.15);
    alpha = 0.92;
  } else if (lineKind >= 26 && lineKind <= 33) {
    // A street over a railway, drawn above the rail layers. Matches the carried street's surface and kerbs
    // at full opacity; a bridge (26..29) adds a pale stone deck edge, dark parapets and a shadow on the tracks below.
    int t = (lineKind - 26) - 4 * ((lineKind - 26) / 4);
    bool bridge = lineKind <= 29;
    vec3 kerb = t == 0 ? vec3(0.26, 0.13, 0.06) : t == 1 ? vec3(0.36, 0.21, 0.11) : t == 2 ? vec3(0.46, 0.31, 0.19) : roofB * 0.55;
    vec3 road = t == 0 ? vec3(0.85, 0.53, 0.20) : t == 1 ? vec3(0.91, 0.72, 0.44) : t == 2 ? vec3(0.90, 0.79, 0.59) : roofA;
    alpha = t == 2 ? 0.90 : t == 3 ? 0.95 : 1.0;
    if (bridge) {
      // uv.y in [-1, 1] over deck and shadow: the deck to 0.8 (1 / RAIL_BRIDGE_SHADOW_SCALE), its
      // dark parapets from 0.52 with a pale stone coping inside them, the shadow beyond on the +y
      // side only.
      float y = v_uv.y;
      float aaB = clamp(0.8 / halfW, 0.02, 0.2);
      if (y < -0.8 - aaB) discard;
      if (y > 0.8) {
        col = vec3(0.05, 0.05, 0.07);
        alpha *= 0.38 * (1.0 - smoothstep(0.97 - aaB, 1.0, y));
      } else {
        vec3 parapet = vec3(0.14, 0.10, 0.07);
        vec3 coping = vec3(0.88, 0.85, 0.78);
        float roadIn = 1.0 - smoothstep(0.42 - aaB, 0.42 + aaB, absY);
        float copingIn = 1.0 - smoothstep(0.52 - aaB, 0.52 + aaB, absY);
        col = mix(parapet, mix(coping, road, roadIn), copingIn);
        mask = 1.0 - smoothstep(0.8 - aaB, 0.8, absY);
      }
    } else {
      float core = 1.0 - smoothstep(0.62 - aaY, 0.62 + aaY, absY);
      col = mix(kerb, road, core);
    }
  } else if (lineKind == 34) {
    // The rails through a level crossing: two dark rails at gauge (as a station track's), no bed or
    // sleepers, so the road reads continuous with the rails let into it
    float pxHalfW = v_lineMetrics.y;
    float aaR = clamp(0.6 / max(pxHalfW, 0.5), 0.02, 0.4);
    float railHalf = max(0.13, 0.6 / max(pxHalfW, 0.5));
    float rail = 1.0 - smoothstep(railHalf - aaR, railHalf + aaR, abs(absY - 0.53));
    if (rail < 0.01) discard;
    col = vec3(0.07, 0.09, 0.12);
    alpha = rail * 0.95;
    mask = 1.0;
  } else if (lineKind == 35) {
    // A railway bridge's deck beneath the freight track it carries: dark parapets along both edges
    // with a pale stone coping inside them and the deck's stone between, so the track reads carried
    // over the water (as a river bridge's deck, kind 3, reads for a street)
    float aaB = clamp(0.8 / halfW, 0.02, 0.2);
    vec3 parapet = vec3(0.14, 0.10, 0.07);
    vec3 coping = vec3(0.88, 0.85, 0.78);
    vec3 deckCol = vec3(0.62, 0.58, 0.52);
    float deckIn = 1.0 - smoothstep(0.62 - aaB, 0.62 + aaB, absY);
    float copingIn = 1.0 - smoothstep(0.74 - aaB, 0.74 + aaB, absY);
    col = mix(parapet, mix(coping, deckCol, deckIn), copingIn);
    alpha = 1.0;
  } else if (lineKind >= 36 && lineKind <= 38) {
    // Continuous physical-scale field boundaries: 36 hedgerow, 37 dry-stone field wall, 38 timber/earthen fence
    if (lineKind == 36) {
      col = mix(flora * 0.72, vec3(0.24, 0.36, 0.20), 0.52);
      alpha = 0.80;
    } else if (lineKind == 37) {
      col = vec3(0.54, 0.51, 0.46);
      alpha = 0.76;
    } else {
      col = vec3(0.48, 0.38, 0.27);
      alpha = 0.74;
    }
  } else if (lineKind == 39) {
    // Unpaved rural dirt track / cart lane (warm earthy brown, no heavy urban kerb or yellow paved deck!)
    if (passCasing) discard;
    float edgeFade = 1.0 - smoothstep(0.62 - aaY, 0.96, absY);
    float rut = 0.08 * smoothstep(0.18, 0.44, absY) * (1.0 - smoothstep(0.44, 0.68, absY));
    col = mix(vec3(0.56, 0.45, 0.34), vec3(0.44, 0.33, 0.23), rut * 3.5);
    alpha = 0.72 * edgeFade;
  } else if (lineKind == 8) {
    // Water conduit / urban canal line
    alpha = 0.94;
    float core = 1.0 - smoothstep(0.70 - aaY, 0.70 + aaY, absY);
    col = mix(plaza * 0.62, waterCol, core);
  } else if (lineKind >= 10 && lineKind <= 19) {
    // Fortification walls (10..18) & weathered ruined precursor walls (19)
    alpha = 1.0;
    float core = 1.0 - smoothstep(0.68 - aaY, 0.68 + aaY, absY);
    vec3 edgeInk = vec3(0.16, 0.14, 0.12);
    vec3 coreCol = vec3(0.56, 0.52, 0.47);
    if (lineKind == 19) { // ruined-wall: high-contrast weathered limestone blocks with crumbled breaches
      float period = max(14.0, halfW * 3.8);
      float blockIdx = floor(sPx / period);
      float phase = fract(sPx / period);
      float gapRoll = fract(sin(blockIdx * 91.7 + v_meta.x * 13.1) * 43758.5453);
      if (phase > 0.72 || (gapRoll > 0.74 && phase > 0.44)) discard;
      vec3 weathered = vec3(0.82, 0.79, 0.72);
      coreCol = mix(weathered, flora * 0.70, gapRoll * 0.14);
      edgeInk = vec3(0.18, 0.17, 0.15);
      alpha = 0.96;
    } else if (lineKind == 10) { // ashlar-masonry
      float merlon = 1.0 - smoothstep(0.45, 0.65, fract(sPx / max(8.0, halfW * 2.4)));
      coreCol = mix(vec3(0.62, 0.58, 0.53), vec3(0.78, 0.74, 0.68), merlon * 0.35);
    } else if (lineKind == 11) { // dry-stone
      coreCol = vec3(0.55, 0.53, 0.49);
    } else if (lineKind == 12) { // mudbrick
      coreCol = vec3(0.73, 0.57, 0.41);
    } else if (lineKind == 13) { // earthwork
      coreCol = mix(ground * 0.82, vec3(0.52, 0.47, 0.35), 0.55);
    } else if (lineKind == 14) { // palisade
      coreCol = vec3(0.47, 0.33, 0.21);
    } else if (lineKind == 15) { // roomblock-perimeter
      coreCol = mix(roofA, plaza, 0.35);
    } else if (lineKind == 16) { // chitin-resin
      coreCol = vec3(0.54, 0.38, 0.19);
    } else if (lineKind == 17) { // living-thorn
      coreCol = vec3(0.28, 0.44, 0.24);
    } else { // 18 brass-lattice
      coreCol = vec3(0.76, 0.58, 0.28);
    }
    col = mix(edgeInk, coreCol, core);
  } else if (lineKind == 20) {
    // Crisp building outline
    alpha = 0.78;
    col = (u_themeMode > 0.5 && u_themeMode < 1.5) ? vec3(0.20, 0.14, 0.09) : vec3(0.16, 0.16, 0.20);
  } else if (lineKind == 21) {
    // Crisp landmark outline
    alpha = 0.86;
    col = (u_themeMode > 0.5 && u_themeMode < 1.5) ? vec3(0.18, 0.12, 0.08) : vec3(0.13, 0.13, 0.17);
  } else if (lineKind == 22) {
    // Courtyard rim stroke
    alpha = 0.65;
    col = (u_themeMode > 0.5 && u_themeMode < 1.5) ? vec3(0.26, 0.19, 0.13) : vec3(0.24, 0.23, 0.25);
  } else {
    // 23: Subterranean outline (dashed)
    alpha = 0.82;
    if (fract(sPx / 8.0) > 0.55) discard;
    col = mix(accent, vec3(0.22, 0.18, 0.15), 0.45);
  }

  col = harmonizeCityTheme(col, u_themeMode);
  float finalAlpha = alpha * mask * v_meta.w * u_layerOpacity;
  if (finalAlpha < 0.01) discard;
  outColor = vec4(col, finalAlpha);
  outAux = vec4(0.0, 0.0, 0.0, 0.0);
}
`;

export function createCityGroundLayer(themeMode: 0 | 1 | 2 | 3): StyleLayerSpec {
  return {
    id: 'city-ground',
    source: 'city-ground',
    primitive: 'polygon',
    stencilMode: 'test-mask',
    minZoom: 7,
    visible: true,
    opacity: 1.0,
    uniforms: { u_themeMode: themeMode },
    vertexShader: CITY_POLYGON_VERTEX_GLSL,
    fragmentShader: CITY_POLYGON_FRAGMENT_GLSL,
  };
}

export function createCityWaterLayer(themeMode: 0 | 1 | 2 | 3): StyleLayerSpec {
  return {
    id: 'city-water',
    source: 'city-water',
    primitive: 'polygon',
    minZoom: 7,
    visible: true,
    opacity: 1.0,
    uniforms: { u_themeMode: themeMode },
    vertexShader: CITY_POLYGON_VERTEX_GLSL,
    fragmentShader: CITY_POLYGON_FRAGMENT_GLSL,
  };
}

export function createCityStreetsLayer(themeMode: 0 | 1 | 2 | 3): StyleLayerSpec {
  return {
    id: 'city-streets',
    source: 'city-streets',
    primitive: 'line',
    minZoom: 7,
    visible: true,
    opacity: 1.0,
    uniforms: { u_themeMode: themeMode },
    vertexShader: CITY_LINE_VERTEX_GLSL,
    fragmentShader: CITY_LINE_FRAGMENT_GLSL,
  };
}

export function createCityStructureLayers(themeMode: 0 | 1 | 2 | 3): StyleLayerSpec[] {
  return [
    {
      id: 'city-walls',
      source: 'city-walls',
      primitive: 'line',
      minZoom: 7,
      visible: true,
      opacity: 1.0,
      uniforms: { u_themeMode: themeMode },
      vertexShader: CITY_LINE_VERTEX_GLSL,
      fragmentShader: CITY_LINE_FRAGMENT_GLSL,
    },
    {
      id: 'city-buildings',
      source: 'city-buildings',
      primitive: 'polygon',
      minZoom: 9,
      visible: true,
      opacity: 1.0,
      uniforms: { u_themeMode: themeMode },
      vertexShader: CITY_POLYGON_VERTEX_GLSL,
      fragmentShader: CITY_POLYGON_FRAGMENT_GLSL,
    },
    {
      id: 'city-details',
      source: 'city-details',
      primitive: 'line',
      minZoom: 7,
      visible: true,
      opacity: 1.0,
      uniforms: { u_themeMode: themeMode },
      vertexShader: CITY_LINE_VERTEX_GLSL,
      fragmentShader: CITY_LINE_FRAGMENT_GLSL,
    },
  ];
}

/**
 * Builds the 6 street-level city WebGL2 layers (`z10..z20`) parameterized by theme mode:
 * `0` = Clean Atlas, `1` = Fantasy Parchment, `2` = Hypsometric Relief, `3` = Biomes Climate.
 */
export function createCityLayers(themeMode: 0 | 1 | 2 | 3): StyleLayerSpec[] {
  return [
    createCityGroundLayer(themeMode),
    createCityWaterLayer(themeMode),
    createCityStreetsLayer(themeMode),
    ...createCityStructureLayers(themeMode),
  ];
}
