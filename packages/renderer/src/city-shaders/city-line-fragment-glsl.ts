// `CITY_LINE_FRAGMENT_GLSL`.
import { CITY_PALETTE_FN_GLSL } from './city-palette-fn-glsl.js';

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

  // Multi-pass compositing:
  //   u_roadPass == 1.0 -> road casing pass (city-streets)
  //   u_roadPass == 2.0 -> road deck pass (city-streets)
  //   u_roadPass == 3.0 -> road bridge/overpass pass (city-streets)
  //   u_roadPass == 4.0 -> rail substructure pass (bridge decks & fused ballast beds)
  //   u_roadPass == 5.0 -> rail sleeper pass (cross-ties beneath all steel rails)
  //   u_roadPass == 6.0 -> rail steel pass (continuous running rails & dead-end buffer stops)
  //   u_roadPass == 0.0 -> single-pass default (walls, details, or fallback callers)
  bool passCasing = u_roadPass > 0.5 && u_roadPass < 1.5;
  bool passDeck = u_roadPass > 1.5 && u_roadPass < 2.5;
  bool passOver = u_roadPass > 2.5 && u_roadPass < 3.5;
  bool railPassBallast = u_roadPass > 3.5 && u_roadPass < 4.5;
  bool railPassSleepers = u_roadPass > 4.5 && u_roadPass < 5.5;
  bool railPassRails = u_roadPass > 5.5;
  if (passCasing && (lineKind == 3 || lineKind == 7 || lineKind == 25 || lineKind == 35 || lineKind >= 40)) discard;
  if (passDeck && (lineKind == 3 || lineKind == 5 || lineKind == 7 || lineKind == 25 || lineKind == 8 || lineKind == 35 || lineKind >= 40)) discard;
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
    float dashPeriod = max(16.0, halfW * 1.4);
    float centerDash = (1.0 - smoothstep(0.08, 0.15, absY)) * step(0.45, fract(sPx / dashPeriod)) * smoothstep(3.5, 5.0, halfW);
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
    float jointPeriod = max(14.0, halfW * 1.2);
    float jointHalf = max(0.8, jointPeriod * 0.055);
    float joint = (1.0 - smoothstep(jointHalf, jointHalf + 0.8, abs(mod(sPx, jointPeriod) - jointPeriod * 0.5))) * smoothstep(3.0, 4.5, halfW);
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
  } else if (lineKind == 7 || lineKind == 25 || lineKind == 41) {
    // Station/freight track (7, 25) or overlap switch rails (41: zero duplicate sleepers):
    //   Pass 4: fused ballast bed, Pass 5: cross-ties, Pass 6: continuous steel running rails.
    vec3 railDark = vec3(0.07, 0.09, 0.12);
    vec3 railSleeper = mix(railDark, vec3(0.32, 0.29, 0.26), 0.34);
    vec3 railLight = vec3(0.98, 0.99, 1.0);
    float pxHalfW = v_lineMetrics.y;
    float detail = smoothstep(1.1, 1.8, pxHalfW);
    float aaR = clamp(0.6 / max(pxHalfW, 0.5), 0.02, 0.4);
    float railHalf = max(0.13, 0.6 / max(pxHalfW, 0.5));
    float twinRail = 1.0 - smoothstep(railHalf - aaR, railHalf + aaR, abs(absY - 0.53));
    float core = 1.0 - smoothstep(0.7 - aaR, 0.7 + aaR, absY);
    float rails = mix(core, twinRail, detail);
    float tie = 0.0;
    if (lineKind != 41) {
      float tiePeriod = max(4.5, 1.20 * pxHalfW);
      float tieHalf = max(0.85, tiePeriod * 0.16);
      float tieDist = abs(mod(sPx, tiePeriod) - tiePeriod * 0.5);
      tie = (1.0 - smoothstep(tieHalf - 0.45, tieHalf + 0.45, tieDist)) * (1.0 - smoothstep(0.86 - aaR, 0.86 + aaR, absY));
    }
    float baseA = mask * v_meta.w * u_layerOpacity;
    if (railPassBallast) {
      outColor = vec4(railLight, 0.98 * baseA);
    } else if (railPassSleepers) {
      outColor = vec4(railSleeper, 0.92 * tie * baseA);
    } else if (railPassRails) {
      outColor = vec4(railDark, 0.98 * rails * baseA);
    } else {
      vec3 c = mix(mix(railLight, railSleeper, tie), railDark, rails);
      outColor = vec4(c, 0.98 * baseA);
    }
    if (outColor.a < 0.01) discard;
    outAux = vec4(0.0, 0.0, 0.0, 0.0);
    return;
  } else if (lineKind == 42 || lineKind == 43) {
    // 42 = unified perpendicular switch timber (Pass 5), 43 = frog check rail (Pass 6).
    if (lineKind == 42 && (railPassBallast || railPassRails)) discard;
    if (lineKind == 43 && (railPassBallast || railPassSleepers)) discard;
    vec3 railDark = vec3(0.07, 0.09, 0.12);
    vec3 railCol = lineKind == 42 ? mix(railDark, vec3(0.32, 0.29, 0.26), 0.34) : railDark;
    float a = (lineKind == 42 ? 0.92 : 0.96) * mask * v_meta.w * u_layerOpacity;
    if (a < 0.01) discard;
    outColor = vec4(railCol, a);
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
    alpha = bridge ? 1.0 : (t == 2 ? 0.90 : t == 3 ? 0.95 : 1.0);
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
    // A railway bridge's deck beneath the freight track it carries: drawn in Pass 4 (substructure)
    // before sleepers and steel rails so crossing/branch tracks sit cleanly on top of the deck.
    if (railPassSleepers || railPassRails) discard;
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
  } else if (lineKind == 40) {
    // Railway buffer stop beam across dead-end bay/siding/headshunt tracks (drawn in Pass 6 on top of rails)
    if (railPassBallast || railPassSleepers) discard;
    float core = 1.0 - smoothstep(0.48 - aaY, 0.48 + aaY, absY);
    col = mix(vec3(0.08, 0.09, 0.11), vec3(0.44, 0.16, 0.12), core);
    alpha = 0.98;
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
  if (lineKind == 3 || lineKind == 35 || (lineKind >= 26 && lineKind <= 29)) {
    outAux = vec4(0.0, 0.0, 0.0, finalAlpha);
  } else if (lineKind >= 10 && lineKind <= 19) {
    outAux = vec4(0.0, 1.0, 0.0, finalAlpha);
  } else {
    outAux = vec4(0.0, 0.0, 0.0, 0.0);
  }
}
`;
