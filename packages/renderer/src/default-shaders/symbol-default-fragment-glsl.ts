// `LINE_DEFAULT_FRAGMENT_GLSL`, `SYMBOL_VERTEX_GLSL`, `SYMBOL_DEFAULT_FRAGMENT_GLSL`, `POSTPROCESS_VERTEX_GLSL`.
import { LINE_DEFAULT_FRAGMENT_GLSL_1 } from './line-default-fragment-glsl-1.js';
import { LINE_DEFAULT_FRAGMENT_GLSL_2 } from './line-default-fragment-glsl-2.js';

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
uniform float u_clearOceanAux;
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
    else if (nc == 73) inkRgb = vec3(0.08, 0.36, 0.62); // waterfall cascade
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
  outAux = u_clearOceanAux > 0.5 ? vec4(0.0, 0.0, 0.0, a) : vec4(0.0, 0.0, 0.0, 0.0);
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
