import { degToRad, EARTH_RADIUS_METERS } from '@fantasy-maps/core';
import {
  BUILT_IN_STYLES,
  CLEAN_ATLAS_STYLE,
  type MapStyleSpec,
} from '@fantasy-maps/renderer';

export const SCALE_STEPS_METERS = [
  5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10_000, 20_000, 50_000, 100_000, 200_000,
  500_000, 1_000_000, 2_000_000, 5_000_000, 10_000_000,
] as const;

export interface ScaleBarMetrics {
  metersPerPx: number;
  snappedMeters: number;
  barWidthPx: number;
  label: string;
}

export function computeScaleBar(
  centerLat: number,
  zoom: number,
  planetRadiusMeters: number = EARTH_RADIUS_METERS,
): ScaleBarMetrics {
  const safeLat = Math.max(-85, Math.min(85, centerLat));
  const metersPerPx =
    (Math.cos(degToRad(safeLat)) * 2 * Math.PI * planetRadiusMeters) / (512 * 2 ** zoom);

  let bestMeters: number = SCALE_STEPS_METERS[0];
  let bestInRangeScore = Number.POSITIVE_INFINITY;
  let foundInRange = false;

  for (const step of SCALE_STEPS_METERS) {
    const px = Math.round(step / metersPerPx);
    if (px >= 65 && px <= 145) {
      const score = Math.abs(px - 105);
      if (!foundInRange || score < bestInRangeScore) {
        foundInRange = true;
        bestInRangeScore = score;
        bestMeters = step;
      }
    }
  }

  if (!foundInRange) {
    let bestBoundaryDist = Number.POSITIVE_INFINITY;
    for (const step of SCALE_STEPS_METERS) {
      const px = step / metersPerPx;
      const dist = px < 65 ? 65 - px : px > 145 ? px - 145 : 0;
      if (dist < bestBoundaryDist) {
        bestBoundaryDist = dist;
        bestMeters = step;
      }
    }
  }

  const barWidthPx = Math.max(40, Math.round(bestMeters / metersPerPx));
  const label = bestMeters >= 1000 ? `${bestMeters / 1000} km` : `${bestMeters} m`;

  return {
    metersPerPx,
    snappedMeters: bestMeters,
    barWidthPx,
    label,
  };
}

export function pickNextWorldSeed(currentSeed: number, rng: () => number = Math.random): number {
  let candidate = Math.floor(rng() * 899999) + 100000;
  if (candidate === currentSeed) {
    candidate = ((candidate - 100000 + 1) % 899999) + 100000;
  }
  return candidate;
}

export interface CartographicOverlayDef {
  id: 'polities' | 'borders' | 'biomes' | 'terrain' | 'rivers' | 'routes' | 'labels';
  label: string;
  inputId: string;
  inputName: string;
  testId: string;
  layerIds: readonly string[];
}

export const CARTOGRAPHIC_OVERLAYS: readonly CartographicOverlayDef[] = [
  {
    id: 'polities',
    label: 'Political Realms',
    inputId: 'overlay-toggle-polities',
    inputName: 'overlayPolities',
    testId: 'layer-toggle-polities',
    layerIds: ['polities'],
  },
  {
    id: 'borders',
    label: 'Realm Borders',
    inputId: 'overlay-toggle-borders',
    inputName: 'overlayBorders',
    testId: 'layer-toggle-borders',
    layerIds: ['borders'],
  },
  {
    id: 'biomes',
    label: 'Biome Regions',
    inputId: 'overlay-toggle-biomes',
    inputName: 'overlayBiomes',
    testId: 'layer-toggle-biomes',
    layerIds: ['biomes'],
  },
  {
    id: 'terrain',
    label: 'Relief Shading',
    inputId: 'overlay-toggle-terrain',
    inputName: 'overlayTerrain',
    testId: 'layer-toggle-terrain',
    layerIds: ['terrain'],
  },
  {
    id: 'rivers',
    label: 'Rivers',
    inputId: 'overlay-toggle-rivers',
    inputName: 'overlayRivers',
    testId: 'layer-toggle-rivers',
    layerIds: ['rivers'],
  },
  {
    id: 'routes',
    label: 'Roads & Sea Lanes',
    inputId: 'overlay-toggle-routes',
    inputName: 'overlayRoutes',
    testId: 'layer-toggle-routes',
    layerIds: ['routes'],
  },
  {
    id: 'labels',
    label: 'Settlements & Labels',
    inputId: 'overlay-toggle-labels',
    inputName: 'overlayLabels',
    testId: 'layer-toggle-labels',
    layerIds: ['settlements', 'labels'],
  },
] as const;

export function isOverlayChecked(style: MapStyleSpec, overlayId: string): boolean {
  const def = CARTOGRAPHIC_OVERLAYS.find((o) => o.id === overlayId);
  if (!def) return false;
  return def.layerIds.some((lid) => {
    const layer = style.layers.find((l) => l.id === lid);
    return layer ? layer.visible !== false : false;
  });
}

export function applyOverlayVisibility(
  style: MapStyleSpec,
  overlayId: string,
  visible: boolean,
): string[] {
  const def = CARTOGRAPHIC_OVERLAYS.find((o) => o.id === overlayId);
  if (!def) return [];
  const mutated: string[] = [];

  for (const lid of def.layerIds) {
    const layer = style.layers.find((l) => l.id === lid);
    if (layer) {
      layer.visible = visible;
      mutated.push(lid);
    }
  }

  if (overlayId === 'terrain' && style.id === 'fmg-heightmap') {
    const landmass = style.layers.find((l) => l.id === 'landmass');
    if (landmass && landmass.visible === false) {
      landmass.visible = true;
      mutated.push('landmass');
    }
  }

  return mutated;
}

export const ELEVATION_CONTOURS_GLSL = `#version 300 es
precision highp float;
uniform sampler2D u_terrainTex;
uniform vec2 u_sunDir;
in vec2 v_texUv;
layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outAux;

float contourLine(float elev, float interval, float widthPx) {
  float scaled = elev / interval;
  float dist = abs(fract(scaled - 0.5) - 0.5);
  float fw = max(fwidth(scaled), 1e-4);
  return 1.0 - smoothstep(fw * (widthPx * 0.45), fw * (widthPx * 1.35), dist);
}

void main() {
  vec2 texDim = vec2(textureSize(u_terrainTex, 0));
  float stepUv = 1.0 / max(texDim.x, 2.0);
  float h = max(0.0, texture(u_terrainTex, v_texUv).r);
  float hL = max(0.0, texture(u_terrainTex, v_texUv - vec2(stepUv, 0.0)).r);
  float hR = max(0.0, texture(u_terrainTex, v_texUv + vec2(stepUv, 0.0)).r);
  float hD = max(0.0, texture(u_terrainTex, v_texUv - vec2(0.0, stepUv)).r);
  float hU = max(0.0, texture(u_terrainTex, v_texUv + vec2(0.0, stepUv)).r);

  float zoomScale = exp2(max(0.0, u_tileCoord.x - 4.5));
  vec3 normal = normalize(vec3((hL - hR) * 0.0032 * zoomScale, (hD - hU) * 0.0032 * zoomScale, 1.0));
  float lightDot = dot(normal, normalize(vec3(u_sunDir, 0.68)));
  float slope = 1.0 - normal.z;

  vec3 lowTint = vec3(0.84, 0.89, 0.76);
  vec3 midTint = vec3(0.91, 0.85, 0.68);
  vec3 highTint = vec3(0.76, 0.63, 0.50);
  float t1 = clamp(h / 950.0, 0.0, 1.0);
  float t2 = clamp((h - 950.0) / 1600.0, 0.0, 1.0);
  vec3 baseCol = mix(mix(lowTint, midTint, t1), highTint, t2);
  float shade = clamp(lightDot * 0.55 + 0.62, 0.48, 1.15);
  vec3 col = baseCol * shade;

  float landFade = smoothstep(25.0, 90.0, h);
  float minorIso = contourLine(h, 200.0, 0.9) * landFade;
  float indexIso = contourLine(h, 1000.0, 1.5) * landFade;
  vec3 contourInk = vec3(0.32, 0.23, 0.16);
  col = mix(col, contourInk, clamp(minorIso * 0.34 + indexIso * 0.68, 0.0, 0.85));

  float alpha = clamp(0.42 + slope * 1.1 + minorIso * 0.35 + indexIso * 0.55, 0.0, 0.94) * u_layerOpacity;
  outColor = vec4(col, alpha);
  outAux = vec4(clamp((h + 4000.0) / 9000.0, 0.0, 1.0), 1.0, slope, 1.0);
}
`;

export const ANIMATED_SEA_SHIMMER_GLSL = `#version 300 es
precision highp float;
uniform sampler2D u_sceneColorTex;
uniform sampler2D u_sceneAuxTex;
in vec2 v_uv;
out vec4 fragColor;

float sampleLandRing(vec2 uv, vec2 px, float radiusPx) {
  float hit = 0.0;
  for (int i = 0; i < 12; i++) {
    float ang = float(i) * 0.5235987756;
    hit = max(hit, texture(u_sceneAuxTex, uv + vec2(cos(ang), sin(ang)) * px * radiusPx).g);
  }
  return hit;
}

void main() {
  vec4 scene = texture(u_sceneColorTex, v_uv);
  vec4 aux = texture(u_sceneAuxTex, v_uv);
  vec3 col = scene.rgb;

  if (aux.g < 0.5) {
    float dpr = max(u_pixelRatio, 1.0);
    vec2 px = 1.0 / max(u_viewportSize, vec2(1.0));
    float rNear = sampleLandRing(v_uv, px, 4.0 * dpr);
    float rMid = sampleLandRing(v_uv, px, 11.0 * dpr);
    float rFar = sampleLandRing(v_uv, px, 21.0 * dpr);

    vec2 waveCoord = v_uv * max(u_viewportSize, vec2(1.0)) / dpr;
    float w1 = sin(waveCoord.x * 0.075 + waveCoord.y * 0.045 - u_time * 1.85);
    float w2 = sin(waveCoord.x * -0.052 + waveCoord.y * 0.088 + u_time * 1.35);
    float glint = smoothstep(0.55, 0.98, 0.5 + 0.25 * (w1 + w2));

    float coastPulse = 0.5 + 0.5 * sin(u_time * 2.1 - (1.0 - rMid) * 4.5);
    float shelf = clamp(rNear * 0.36 + rMid * 0.24 * coastPulse + rFar * 0.14, 0.0, 0.72);
    float waterLumaMask = smoothstep(0.16, 0.36, dot(col, vec3(0.299, 0.587, 0.114)));

    vec3 sunlitShelf = vec3(0.62, 0.80, 0.94);
    vec3 specularGlint = vec3(0.86, 0.94, 1.0);
    col = mix(col, sunlitShelf, shelf * waterLumaMask);
    col = mix(col, specularGlint, glint * 0.12 * waterLumaMask);
  }

  fragColor = vec4(col, 1.0);
}
`;

export const ENGRAVED_COPPERPLATE_GLSL = `#version 300 es
precision highp float;
uniform sampler2D u_sceneColorTex;
uniform sampler2D u_sceneAuxTex;
in vec2 v_uv;
out vec4 fragColor;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float sampleLandRing(vec2 uv, vec2 px, float radiusPx) {
  float hit = 0.0;
  for (int i = 0; i < 12; i++) {
    float ang = float(i) * 0.5235987756;
    hit = max(hit, texture(u_sceneAuxTex, uv + vec2(cos(ang), sin(ang)) * px * radiusPx).g);
  }
  return hit;
}

void main() {
  vec4 scene = texture(u_sceneColorTex, v_uv);
  vec4 aux = texture(u_sceneAuxTex, v_uv);
  vec3 src = scene.rgb;

  float luma = dot(src, vec3(0.299, 0.587, 0.114));
  float contrasted = smoothstep(0.06, 0.94, luma);
  vec3 deepInk = vec3(0.165, 0.114, 0.075);
  vec3 midSepia = vec3(0.620, 0.502, 0.357);
  vec3 antiquePaper = vec3(0.945, 0.898, 0.796);
  vec3 col = mix(
    deepInk,
    mix(midSepia, antiquePaper, smoothstep(0.32, 0.92, contrasted)),
    smoothstep(0.0, 0.58, contrasted)
  );
  col = mix(col, src * vec3(1.06, 0.96, 0.80), 0.24);

  if (aux.g < 0.5) {
    float dpr = max(u_pixelRatio, 1.0);
    vec2 px = 1.0 / max(u_viewportSize, vec2(1.0));
    float r1 = sampleLandRing(v_uv, px, 3.0 * dpr);
    float r2 = sampleLandRing(v_uv, px, 7.5 * dpr);
    float r3 = sampleLandRing(v_uv, px, 13.5 * dpr);
    float ripple = clamp((r1 - r2) * 0.65 + (r2 - r3) * 0.45, 0.0, 1.0);
    float hachure = 0.5 + 0.5 * sin((v_uv.y * u_viewportSize.y / dpr) * 1.65);
    col = mix(col, deepInk, ripple * 0.34 + r3 * hachure * 0.08);
  }

  float grain = (hash12(floor(v_uv * u_viewportSize)) - 0.5) * 0.032;
  vec2 centered = v_uv - 0.5;
  float vignette = 1.0 - dot(centered, centered) * 0.34;
  col = clamp((col + grain) * vignette, 0.0, 1.0);
  fragColor = vec4(col, 1.0);
}
`;

export interface ShaderPresetDef {
  id: 'contours' | 'shimmer' | 'sepia';
  label: string;
  testId: string;
  targetKind: 'layer' | 'postProcess';
  fixedTargetId?: string;
  fragmentShader: string;
}

export const SHADER_PRESETS: Record<'contours' | 'shimmer' | 'sepia', ShaderPresetDef> = {
  contours: {
    id: 'contours',
    label: 'Elevation Contours',
    testId: 'shader-preset-contours',
    targetKind: 'layer',
    fixedTargetId: 'terrain',
    fragmentShader: ELEVATION_CONTOURS_GLSL,
  },
  shimmer: {
    id: 'shimmer',
    label: 'Animated Sea Shimmer',
    testId: 'shader-preset-shimmer',
    targetKind: 'postProcess',
    fragmentShader: ANIMATED_SEA_SHIMMER_GLSL,
  },
  sepia: {
    id: 'sepia',
    label: 'Engraved Copperplate',
    testId: 'shader-preset-sepia',
    targetKind: 'postProcess',
    fragmentShader: ENGRAVED_COPPERPLATE_GLSL,
  },
};

export function resolvePostProcessTargetId(style: MapStyleSpec): string {
  return style.postProcess?.[0]?.id ?? 'custom-post';
}

export function applyCustomShaderToStyle(
  style: MapStyleSpec,
  targetId: string,
  glsl: string,
): MapStyleSpec {
  const next = structuredClone(style);
  const layer = next.layers.find((l) => l.id === targetId);
  if (layer) {
    layer.fragmentShader = glsl;
    layer.visible = true;
    return next;
  }

  next.postProcess ??= [];
  const existingPass = next.postProcess.find((p) => p.id === targetId);
  if (existingPass) {
    existingPass.fragmentShader = glsl;
    existingPass.enabled = true;
  } else {
    next.postProcess.push({
      id: targetId,
      enabled: true,
      fragmentShader: glsl,
    });
  }
  return next;
}

export function resetShaderTargetInStyle(style: MapStyleSpec, targetId: string): MapStyleSpec {
  const preset = BUILT_IN_STYLES.find((s) => s.id === style.id) ?? CLEAN_ATLAS_STYLE;
  const next = structuredClone(style);

  const presetLayer = preset.layers.find((l) => l.id === targetId);
  const targetLayer = next.layers.find((l) => l.id === targetId);
  if (targetLayer && presetLayer) {
    if (presetLayer.fragmentShader !== undefined) {
      targetLayer.fragmentShader = presetLayer.fragmentShader;
    } else {
      delete targetLayer.fragmentShader;
    }
    if (presetLayer.vertexShader !== undefined) {
      targetLayer.vertexShader = presetLayer.vertexShader;
    } else {
      delete targetLayer.vertexShader;
    }
    targetLayer.opacity = presetLayer.opacity;
    return next;
  }

  const presetPass = (preset.postProcess ?? []).find((p) => p.id === targetId);
  if (next.postProcess) {
    const idx = next.postProcess.findIndex((p) => p.id === targetId);
    if (idx !== -1) {
      if (presetPass) {
        next.postProcess[idx] = structuredClone(presetPass);
      } else {
        next.postProcess.splice(idx, 1);
      }
    }
  }
  return next;
}

const TIME_UNIFORM_RE = /\bu_time\b/;

export function styleUsesTimeUniform(style: MapStyleSpec): boolean {
  for (const layer of style.layers) {
    if (layer.visible === false) continue;
    if (layer.vertexShader && TIME_UNIFORM_RE.test(layer.vertexShader)) return true;
    if (layer.fragmentShader && TIME_UNIFORM_RE.test(layer.fragmentShader)) return true;
  }
  for (const pass of style.postProcess ?? []) {
    if (pass.enabled === false) continue;
    if (TIME_UNIFORM_RE.test(pass.fragmentShader)) return true;
  }
  return false;
}
