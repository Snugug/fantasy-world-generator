// `CITY_POLYGON_FRAGMENT_GLSL`.
import { CITY_PALETTE_FN_GLSL } from './city-palette-fn-glsl.js';

export const CITY_POLYGON_FRAGMENT_GLSL = `#version 300 es
precision highp float;
uniform float u_themeMode;
uniform float u_pxPerMeter;
in vec4 v_meta;
in vec2 v_worldPos;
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
    // Paved plaza flagstone texture (zoom-invariant world-space grid, integer-periodic on 4096 z14 units)
    vec2 pGridPos = v_worldPos * 0.1875;
    float pFreq = max(fwidth(pGridPos.x), fwidth(pGridPos.y));
    float pGrid = smoothstep(0.92, 1.0, max(abs(fract(pGridPos.x) - 0.5), abs(fract(pGridPos.y) - 0.5)) * 2.0);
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
    // Arable field parcel: tone-varied crop/fallow palette + zoom-invariant periodic furrows
    float furrowPhase = (v_worldPos.x + v_worldPos.y) * (288.0 * 6.28318530718 / 4096.0);
    float fFreq = fwidth(furrowPhase);
    float furrow = 0.5 + 0.5 * sin(furrowPhase);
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
    float moss = smoothstep(0.62, 0.96, fract(sin(dot(floor(v_worldPos * 0.25), vec2(12.9898, 78.233))) * 43758.5453));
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
    float grassMottle = fract(sin(dot(floor(v_worldPos * 0.125), vec2(12.9898, 78.233))) * 43758.5453);
    vec3 meadow = mix(flora, vec3(0.64, 0.79, 0.46), 0.52);
    col = meadow * (0.94 + (fidHash * 0.06 + grassMottle * 0.05));
    alpha = 0.58;
  } else if (role == 45) {
    // Orchard / vineyard / tea grove: cultivated warm ground with crisp derivative-antialiased canopy/vine dots
    vec2 gPos = v_worldPos * 0.25;
    float gFreq = max(fwidth(gPos.x), fwidth(gPos.y));
    vec2 cellUv = fract(gPos) - 0.5;
    float dotMask = (1.0 - smoothstep(0.20, 0.34, length(cellUv))) * (1.0 - smoothstep(0.28, 0.65, gFreq));
    vec3 soil = mix(flora, vec3(0.68, 0.56, 0.38), 0.36);
    vec3 foliage = mix(flora * 0.74, vec3(0.42, 0.54, 0.30), 0.35);
    col = mix(soil, foliage, dotMask * 0.65) * (0.96 + fidHash * 0.06);
    alpha = 0.64;
  } else if (role == 46) {
    // Flooded rice paddy / chinampa bed: glistening shallow water tinted with emerald-jade shoots
    float paddyPhase = (v_worldPos.y * 224.0 + v_worldPos.x * 48.0) * (6.28318530718 / 4096.0);
    float pFreq = fwidth(paddyPhase);
    float sheen = 0.5 + 0.5 * sin(paddyPhase);
    vec3 paddyBase = mix(waterCol, flora, 0.42 + clamp(tone, 0.0, 3.0) * 0.06);
    col = mix(paddyBase, vec3(0.76, 0.88, 0.82), sheen * 0.14 * (1.0 - smoothstep(0.30, 0.85, pFreq)));
    alpha = 0.74;
  } else if (role == 47) {
    // Quarry pit / mine bench excavation: stepped cut-rock mineral strata
    float strataPhase = v_worldPos.y * (272.0 * 6.28318530718 / 4096.0) + tone * 1.4;
    float qFreq = fwidth(strataPhase);
    float strata = 0.5 + 0.5 * sin(strataPhase);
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
  // Protect stone quays/piers (role 15) & solid urban structures (buildings/landmarks/forts) from coastal-shelf wash.
  if (role == 15 || (role >= 21 && role <= 43)) {
    outAux = vec4(0.0, 1.0, 0.0, finalAlpha);
  } else if (role >= 10 && role <= 17) {
    outAux = vec4(0.0, 0.0, 0.0, finalAlpha);
  } else {
    outAux = vec4(0.0, 0.0, 0.0, 0.0);
  }
}
`;
