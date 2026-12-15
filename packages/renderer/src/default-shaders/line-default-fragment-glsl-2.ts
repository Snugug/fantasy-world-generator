// `LINE_DEFAULT_FRAGMENT_GLSL_2`.
export const LINE_DEFAULT_FRAGMENT_GLSL_2 = `  } else if (isWaterfall) {
    // Full bank-to-bank organic whitewater cascade differentiated across 4 geomorphic waterfall kinds:
    //   cat 1 = cataract (broad twin ledges), cat 2 = plunge (sharp cliff curtain),
    //   cat 3 = cascade (3 stepped chutes), cat 4 = rapids (broken rocky standing-wave chevrons).
    // Clipped strictly inside rendered river water via GPU stencil bit 1 (0x03).
    float uFlow = clamp(v_tunnel.x, 0.0, 1.0);
    float edgeNoise = 0.05 * sin(sPx * 0.38 + v_uv.y * 5.0) + 0.03 * cos(sPx * 0.71 - v_uv.y * 3.0);
    float bankMask = 1.0 - smoothstep(0.90 - aaY + edgeNoise, 1.0 + edgeNoise, absY);
    if (bankMask < 0.02) discard;
    float bow = 0.050 * cos(v_uv.y * 2.8) + 0.020 * sin(v_uv.y * 9.0 + sPx * 0.14);
    float streaks = 0.5 + 0.5 * sin(v_uv.y * 13.0 + sin(sPx * 0.24) * 1.6) * cos(sPx * 0.34 - v_uv.y * 4.0);
    float ripples = 0.5 + 0.5 * sin(sPx * 0.62 + sin(v_uv.y * 7.0) * 1.3);
    float foam = 0.0;
    if (cat < 1.5) {
      // Cataract: heavy broad double ledge + dense aerated boil wake
      float c1 = exp(-pow((uFlow - 0.24 - bow) / 0.085, 2.0));
      float c2 = exp(-pow((uFlow - 0.44 - bow * 0.8) / 0.075, 2.0)) * 0.88;
      float wake = smoothstep(0.12, 0.24, uFlow) * (1.0 - smoothstep(0.35, 0.98, uFlow));
      foam = clamp(max(c1, c2) * 1.0 + wake * (0.24 + 0.72 * streaks * ripples), 0.0, 1.0);
    } else if (cat < 2.5) {
      // Plunge: crisp narrow bright cliff curtain at uFlow = 0.24 + aerated plunge-pool mist
      float c1 = exp(-pow((uFlow - 0.24 - bow * 0.7) / 0.058, 2.0));
      float pool = exp(-pow((uFlow - 0.46) / 0.24, 2.0)) * (0.20 + 0.68 * streaks * ripples);
      foam = clamp(c1 * 1.0 + pool * (1.0 - 0.22 * absY * absY), 0.0, 1.0);
    } else if (cat < 3.5) {
      // Cascade: three distinct stepped ledges tumbling downstream
      float c1 = exp(-pow((uFlow - 0.24 - bow * 0.8) / 0.055, 2.0));
      float c2 = exp(-pow((uFlow - 0.46 - bow * 0.6) / 0.055, 2.0)) * 0.85;
      float c3 = exp(-pow((uFlow - 0.68 - bow * 0.5) / 0.055, 2.0)) * 0.72;
      float chute = smoothstep(0.16, 0.26, uFlow) * (1.0 - smoothstep(0.60, 0.98, uFlow));
      foam = clamp(max(c1, max(c2, c3)) * 0.96 + chute * (0.14 + 0.62 * streaks), 0.0, 1.0);
    } else {
      // Rapids: broken standing-wave chevrons & whitewater chutes (no hard wall)
      float env = smoothstep(0.06, 0.20, uFlow) * (1.0 - smoothstep(0.72, 0.98, uFlow));
      float chev = 0.5 + 0.5 * sin((uFlow * 26.0 - absY * 3.8) + sin(v_uv.y * 8.0) * 1.1);
      float rock = 0.5 + 0.5 * cos(sPx * 0.45 + v_uv.y * 9.5);
      foam = clamp(env * (0.14 + 0.78 * chev * (0.45 + 0.55 * rock) * (0.55 + 0.45 * streaks)), 0.0, 1.0);
    }
    vec3 foamCol = u_accentColor.a > 0.01 ? u_accentColor.rgb : vec3(0.95, 0.98, 1.0);
    stroke.rgb = foamCol;
    stroke.a = 1.0;
    aa = bankMask * smoothstep(0.14, 0.68, foam) * 0.94;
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
    bool isBridge = cat <= 3.5 && v_tunnel.x > 2.5 && v_tunnel.x < 3.5;
    bool isFerry = cat <= 3.5 && v_tunnel.x > 3.5;
    if (cat > 3.5) {
      if (passDeck) discard;
      // Delicate dashed maritime sea lanes (12px screen-pixel period)
      stroke = u_seaStrokeColor.a > 0.001 ? u_seaStrokeColor : vec4(0.88, 0.94, 1.0, 0.62);
      if (fract(sPx / 12.0) > 0.48) discard;
    } else if (isFerry) {
      if (passDeck) discard;
      // Crisp ferry-crossing dashes across wide waterways (scalarB == 4)
      vec3 ferryCol = u_seaStrokeColor.a > 0.001 ? mix(u_seaStrokeColor.rgb, vec3(0.96, 0.98, 1.0), 0.35) : vec3(0.92, 0.96, 1.0);
      if (fract(sPx / 9.5) > 0.54) discard;
      stroke = vec4(ferryCol, 0.88);
    } else if (isBridge) {
      // Unmistakable cartographic rural stone/timber bridge deck (scalarB == 3):
      // deep dark outer parapets + bright pale stone coping rails + warm bridged roadway deck
      // + subtle transverse deck joints & stone abutment/buttress piers!
      float deckEdge = 0.54;
      float copingEdge = 0.72;
      float casingMask = 1.0 - smoothstep(0.92 - aaY, 1.0, absY);
      float copingMask = 1.0 - smoothstep(copingEdge - aaY, copingEdge + aaY, absY);
      float deckMask = 1.0 - smoothstep(deckEdge - aaY, deckEdge + aaY, absY);
      vec3 parapet = vec3(0.14, 0.08, 0.05);
      vec3 coping = cat > 2.5 ? vec3(0.92, 0.88, 0.80) : vec3(0.84, 0.78, 0.68);
      vec3 deckCol = cat > 2.5 ? vec3(0.88, 0.62, 0.30) : vec3(0.78, 0.65, 0.46);
      float plankPeriod = max(9.0, halfW * 0.85);
      float plankHalf = max(0.75, plankPeriod * 0.085);
      float plank = (1.0 - smoothstep(plankHalf, plankHalf + 0.70, abs(mod(sPx, plankPeriod) - plankPeriod * 0.5))) * smoothstep(2.0, 3.6, halfW);
      deckCol = mix(deckCol, parapet, plank * 0.24);
      // Stone abutment end-tick at span start + subtle buttress piers along outer parapet wall
      float abutmentTick = (1.0 - smoothstep(2.4, 3.8, sPx)) * (1.0 - deckMask);
      float pierPeriod = plankPeriod * 2.0;
      float pierHalf = max(0.9, pierPeriod * 0.055);
      float pierNotch = (1.0 - smoothstep(pierHalf, pierHalf + 0.70, abs(mod(sPx, pierPeriod) - pierPeriod * 0.5))) * (1.0 - copingMask);
      vec3 wallCol = mix(parapet, coping, clamp(copingMask * (1.0 - abutmentTick * 0.85), 0.0, 1.0));
      wallCol = mix(wallCol, parapet * 0.75, pierNotch * 0.5);
      stroke.a = 1.0;
      if (passCasing) {
        if (casingMask < 0.02) discard;
        stroke.rgb = wallCol;
        aa = casingMask;
      } else if (passDeck) {
        if (deckMask < 0.02) discard;
        stroke.rgb = deckCol;
        aa = deckMask;
      } else {
        if (casingMask < 0.02) discard;
        stroke.rgb = mix(wallCol, deckCol, clamp(deckMask, 0.0, 1.0));
        aa = casingMask;
      }
    } else if (cat > 2.5) {
      // Major paved highways: dark umber outer kerbs framing warm amber-terracotta roadway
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
    // Hydrological river channels: analytical pixel-space SDF AA (from v_aaBand), smooth mouth blend
    // supporting ocean, freshwater lakes, and saltwater lakes, plus subtle wide-channel ripple shimmer.
    float pxHalfW = max(v_aaBand.y > 0.001 ? v_aaBand.x : v_lineMetrics.y, 0.70);
    if (v_aaBand.y <= 0.001) {
      float edgeAa = clamp(1.05 / pxHalfW, 0.0025, 0.36);
      aa = 1.0 - smoothstep(1.0 - edgeAa, 1.0, absY);
    }

    float mouthBlend = smoothstep(0.0, 1.0, clamp(v_tunnel.x, 0.0, 1.0));
    bool isSaltLakeMouth = cat > 4.5;
    bool isFreshLakeMouth = cat > 2.5 && cat < 4.5;
    if (mouthBlend > 0.005) {
      vec3 targetRgb = isSaltLakeMouth
        ? (u_saltLakeColor.a > 0.01 ? u_saltLakeColor.rgb : (u_lakeColor.a > 0.01 ? u_lakeColor.rgb : stroke.rgb))
        : (isFreshLakeMouth
          ? (u_lakeColor.a > 0.01 ? u_lakeColor.rgb : stroke.rgb)
          : (u_oceanColor.a > 0.01 ? u_oceanColor.rgb : stroke.rgb));
      stroke.rgb = mix(stroke.rgb, targetRgb, mouthBlend);
    }

    float flowVis = smoothstep(7.5, 16.0, pxHalfW) * (1.0 - mouthBlend * 0.85);
    if (flowVis > 0.01) {
      float yNorm = clamp((absY * v_lineMetrics.y) / max(pxHalfW, 0.5), 0.0, 1.0);
      float w1 = sin(sPx * 0.085 + sin(v_uv.y * 5.5) * 1.6) * sin(v_uv.y * 12.0 + sPx * 0.02);
      float w2 = sin(sPx * 0.19 - v_uv.y * 17.0) * 0.5;
      float ripple = clamp((w1 * 0.65 + w2 * 0.35) * (1.0 - smoothstep(0.75, 0.96, yNorm)), -1.0, 1.0);
      stroke.rgb *= 1.0 + ripple * 0.042 * flowVis;
    }
  } else {
    if (u_protectCoastAux > 0.5 && cat > 2.5 && u_saltCoastColor.a > 0.01) {
      // Saltwater lake alkaline-mineral shoreline rim (distinct from ocean/freshwater dark slate).
      stroke = u_saltCoastColor;
    }
    if (u_dashPeriod > 0.5 && fract(sPx / (u_dashPeriod * 0.5)) > 0.58) {
      discard;
    }
  }

  float alpha = stroke.a * u_layerOpacity * aa * v_meta.w;
  if (alpha < 0.01) discard;
  outColor = vec4(stroke.rgb, alpha);

  // Semantic 4-channel MRT u_sceneAuxTex contract:
  // - Rivers (everywhere alpha >= 0.5): clear BOTH oceanMask (r=0) and dryLandMask (g=0)!
  // - Coastlines (u_protectCoastAux > 0.5): clear oceanMask (r=0) & mark shoreline (g=1) so shelf never erodes strokes.
  // - Water overlays (sea lanes, ferries, bridges): clear oceanMask (r=0) so coastal shelf never tints them blue.
  bool isRiverLine = u_taperByScalarA > 0.5 && !isBorder && u_routeMode < 0.5 && !isWaterfall;
  bool isWaterRouteOverlay = u_routeMode > 0.5 && !isWaterfall && (cat > 3.5 || (cat <= 3.5 && v_tunnel.x > 2.5));
  if (isRiverLine) {
    outAux = alpha >= 0.5 ? vec4(0.0, 0.0, 0.0, 1.0) : vec4(0.0);
  } else if (u_protectCoastAux > 0.5) {
    outAux = vec4(0.0, 1.0, 0.0, alpha);
  } else if (isWaterRouteOverlay) {
    outAux = vec4(0.0, 0.0, 0.0, alpha);
  } else {
    outAux = vec4(0.0);
  }
}
`;
