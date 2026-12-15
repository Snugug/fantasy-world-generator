// `LINE_DEFAULT_FRAGMENT_GLSL_1`.
import { OPEN_TRACK_CENTRE_M, OPEN_TRACK_HALF_M } from './polygon-default-fragment-glsl.js';

export const LINE_DEFAULT_FRAGMENT_GLSL_1 = `#version 300 es
precision highp float;
#define OPEN_TRACK_CENTRE_M ${OPEN_TRACK_CENTRE_M.toFixed(2)}
#define OPEN_TRACK_HALF_M ${OPEN_TRACK_HALF_M.toFixed(2)}
uniform vec4 u_strokeColor;
uniform vec4 u_seaStrokeColor;
uniform vec4 u_accentColor;
uniform vec4 u_oceanColor;
uniform vec4 u_lakeColor;
uniform vec4 u_saltLakeColor;
uniform vec4 u_saltCoastColor;
uniform float u_protectCoastAux;
uniform float u_dashPeriod;
uniform float u_routeMode;
uniform float u_borderMode;
uniform float u_taperByScalarA;
uniform float u_roadPass;
uniform float u_pxPerMeter;
in vec2 v_uv;
in vec2 v_lineMetrics;
in vec4 v_meta;
in vec2 v_tunnel;
in vec2 v_aaBand;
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
  bool isService = u_routeMode > 4.5 && u_routeMode < 5.5;
  bool isWaterfall = u_routeMode > 5.5;

  float aa = 1.0 - smoothstep(0.55, 1.0, absY);
  if (v_aaBand.y > 0.001) {
    float dpr = max(u_pixelRatio, 1.0);
    float distPx = absY * v_lineMetrics.y;
    float aaHalf = 0.65 / dpr;
    aa = 1.0 - smoothstep(max(0.0, v_aaBand.x - aaHalf), v_aaBand.x + aaHalf, distPx);
  }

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
      float wagonPeriod = max(7.0, 6.48 * u_pxPerMeter);
      float wagonS = mod(sPx, wagonPeriod);
      float gapStart = wagonPeriod * 0.66;
      float gapEnd = wagonPeriod * 0.94;
      float gapS = smoothstep(gapStart - 0.4, gapStart + 0.4, wagonS) * (1.0 - smoothstep(gapEnd - 0.4, gapEnd + 0.4, wagonS));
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
  } else if (isRail && v_tunnel.x > 0.5 && v_tunnel.x < 4.5) {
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
      float tiePeriod = max(4.5, 1.20 * trHalfPx);
      float tieHalf = max(0.85, tiePeriod * 0.16);
      float tieD = abs(mod(sPx, tiePeriod) - tiePeriod * 0.5);
      float tie1 = (1.0 - smoothstep(tieHalf - 0.45, tieHalf + 0.45, tieD)) * (1.0 - smoothstep(0.86 - aaR, 0.86 + aaR, t));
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
        float tiePeriod = max(4.5, 1.20 * trHalfPx);
        float tieHalf = max(0.85, tiePeriod * 0.16);
        float tieD = abs(mod(sPx, tiePeriod) - tiePeriod * 0.5);
        float tie2 = (1.0 - smoothstep(tieHalf - 0.45, tieHalf + 0.45, tieD)) * (1.0 - smoothstep(0.86 - aaR, 0.86 + aaR, t));
        float dark2 = clamp(max(rails2, tie2), 0.0, 1.0);
        float bed2 = 1.0 - smoothstep(1.0 - aaR, 1.0 + aaR, t);
        vec3 col2 = mix(railLight, railDark, dark2);
        stroke.rgb = mix(stroke.rgb, col2, splitBlend);
        aa = mix(aa, bed2, splitBlend);
      }
    }
    if (v_tunnel.x > 4.5) {
      // World railway river bridge (scalarB == 5): dark stone parapets + pale coping framing track deck.
      vec3 parapet = vec3(0.14, 0.10, 0.07);
      vec3 coping = vec3(0.86, 0.83, 0.76);
      float trackIn = 1.0 - smoothstep(0.68 - aaY, 0.68 + aaY, absY);
      float copingIn = 1.0 - smoothstep(0.79 - aaY, 0.79 + aaY, absY);
      float deckMask = 1.0 - smoothstep(0.95 - aaY, 1.0, absY);
      vec3 bridgeCol = mix(parapet, coping, copingIn);
      stroke.rgb = mix(bridgeCol, stroke.rgb, trackIn);
      aa = max(aa * trackIn, deckMask);
    }
    if (aa < 0.02) discard;
`;
