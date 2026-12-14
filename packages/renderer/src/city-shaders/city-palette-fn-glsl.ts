// `CITY_POLYGON_VERTEX_GLSL`, `STATION_TRACKS_SHOWN_GLSL`, `CITY_PALETTE_FN_GLSL`.
export const CITY_POLYGON_VERTEX_GLSL = `#version 300 es
layout(location = 0) in vec2 a_pos;
layout(location = 1) in vec4 a_meta;
out vec4 v_meta;
out vec2 v_worldPos;
void main() {
  v_meta = a_meta;
  // Continuous z14-referenced world-Mercator coordinates wrapped modulo P = 2^max(0, tileZ - 14)
  // so all 7 procedural city patterns stay 100% zoom-invariant and seamless across tile edges!
  float wrapP = exp2(max(0.0, u_tileCoord.x - 14.0));
  float invScale = exp2(14.0 - u_tileCoord.x);
  v_worldPos = (mod(u_tileCoord.yz, wrapP) + a_pos / 4096.0) * invScale * 4096.0;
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

export const CITY_PALETTE_FN_GLSL = `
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
