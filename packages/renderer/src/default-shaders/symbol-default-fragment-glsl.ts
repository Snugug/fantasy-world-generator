// `LINE_DEFAULT_FRAGMENT_GLSL_2`, `LINE_DEFAULT_FRAGMENT_GLSL`, `SYMBOL_VERTEX_GLSL`, `SYMBOL_DEFAULT_FRAGMENT_GLSL`, `POSTPROCESS_VERTEX_GLSL`.
import { LINE_DEFAULT_FRAGMENT_GLSL_1 } from './line-default-fragment-glsl-1.js';

const LINE_DEFAULT_FRAGMENT_GLSL_2 = `  } else if (isWaterfall) {
    // Full bank-to-bank organic whitewater crest & aerated plunge wake (ZERO parallel dark-blue
    // inset side borders!). Edge turbulence breaks up the sides organically against the riverbanks.
    float uFlow = clamp(v_tunnel.x, 0.0, 1.0);
    float edgeNoise = 0.06 * sin(sPx * 0.38 + v_uv.y * 5.0) + 0.04 * cos(sPx * 0.71 - v_uv.y * 3.0);
    float bankMask = 1.0 - smoothstep(0.92 - aaY + edgeNoise, 1.0 + edgeNoise, absY);
    if (bankMask < 0.02) discard;
    // Bowed rocky cascade ledge near uFlow ~ 0.24 + stepped secondary ledge + turbulent downstream boil.
    float bow = 0.055 * cos(v_uv.y * 2.8) + 0.022 * sin(v_uv.y * 9.0 + sPx * 0.14);
    float crest1 = exp(-pow((uFlow - 0.24 - bow) / 0.075, 2.0));
    float crest2 = exp(-pow((uFlow - 0.42 - bow * 0.75) / 0.065, 2.0)) * (cat > 2.5 ? 0.78 : 0.48);
    float wakeEnv = smoothstep(0.14, 0.26, uFlow) * (1.0 - smoothstep(0.32, 0.98, uFlow));
    float streaks = 0.5 + 0.5 * sin(v_uv.y * 13.0 + sin(sPx * 0.24) * 1.6) * cos(sPx * 0.34 - v_uv.y * 4.0);
    float ripples = 0.5 + 0.5 * sin(sPx * 0.62 + sin(v_uv.y * 7.0) * 1.3);
    float boil = wakeEnv * (0.18 + 0.74 * streaks * ripples) * (1.0 - 0.18 * absY * absY);
    float foam = clamp(max(crest1, crest2) * 0.98 + boil, 0.0, 1.0);
    vec3 foamCol = u_accentColor.a > 0.01 ? u_accentColor.rgb : vec3(0.95, 0.98, 1.0);
    stroke.rgb = foamCol;
    stroke.a = 1.0;
    aa = bankMask * smoothstep(0.14, 0.70, foam) * 0.94;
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
    // Hydrological river channels: pixel-accurate crisp bank AA, smooth mouth color blend,
    // and street-level current detail (with riverbank rims disabled on polygon-backed reaches & mouths).
    float pxHalfW = max(v_lineMetrics.y, 0.75);
    float edgeAa = clamp(1.05 / pxHalfW, 0.0025, 0.36);
    aa = 1.0 - smoothstep(1.0 - edgeAa, 1.0, absY);

    float mouthBlend = smoothstep(0.0, 1.0, clamp(v_tunnel.x, 0.0, 1.0));
    bool isLakeMouth = cat > 2.5;
    if (mouthBlend > 0.005) {
      vec3 targetRgb = isLakeMouth
        ? (u_lakeColor.a > 0.01 ? u_lakeColor.rgb : stroke.rgb)
        : (u_oceanColor.a > 0.01 ? u_oceanColor.rgb : stroke.rgb);
      stroke.rgb = mix(stroke.rgb, targetRgb, mouthBlend);
    }

    // Keep regional river strokes a clean, cohesive atlas water tone matching river-water polygons;
    // add only subtle flowing shimmer once physical pixel half-width exceeds 7.5 px (zero zoom fade).
    float flowVis = smoothstep(7.5, 16.0, pxHalfW) * (1.0 - mouthBlend * 0.85);
    if (flowVis > 0.01) {
      float w1 = sin(sPx * 0.085 + sin(v_uv.y * 5.5) * 1.6) * sin(v_uv.y * 12.0 + sPx * 0.02);
      float w2 = sin(sPx * 0.19 - v_uv.y * 17.0) * 0.5;
      float ripple = clamp((w1 * 0.65 + w2 * 0.35) * (1.0 - smoothstep(0.75, 0.96, absY)), -1.0, 1.0);
      stroke.rgb *= 1.0 + ripple * 0.035 * flowVis;
    }
  } else if (u_dashPeriod > 0.5 && fract(sPx / (u_dashPeriod * 0.5)) > 0.58) {
    discard;
  }

  float alpha = stroke.a * u_layerOpacity * aa * v_meta.w;
  if (alpha < 0.01) discard;
  outColor = vec4(stroke.rgb, alpha);
  // Smoothly clear landMask (aux.g) across ocean-draining river mouths so COASTAL_SHELF_FRAG
  // sees open water instead of drawing a white surf seam across river entrances!
  float riverMouthClear = (u_taperByScalarA > 0.5 && !isBorder && u_routeMode < 0.5 && cat < 2.5)
    ? smoothstep(0.86, 0.99, clamp(v_tunnel.x, 0.0, 1.0)) * step(0.5, alpha)
    : 0.0;
  outAux = riverMouthClear > 0.01 ? vec4(0.0, 1.0 - riverMouthClear, 0.0, 1.0) : vec4(0.0);
}
`;

export const LINE_DEFAULT_FRAGMENT_GLSL = LINE_DEFAULT_FRAGMENT_GLSL_1 + LINE_DEFAULT_FRAGMENT_GLSL_2;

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
    else if (nt == 63) inkRgb = vec3(0.11, 0.34, 0.55); // waterfall label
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
