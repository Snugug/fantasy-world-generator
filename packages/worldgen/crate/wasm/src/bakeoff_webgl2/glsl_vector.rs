//! GLSL 300 es vector polygon and river water/gravel-bar shaders (`map-ocean`, `landmass`,
//! `polities`, `lakes`, `river-water`, `river-bars`).

pub const POLYGON_VS: &str = r#"
layout(location = 0) in vec2 a_pos;
layout(location = 1) in vec4 a_meta;
flat out vec4 v_fmeta;

void main() {
  v_fmeta = a_meta;
  gl_Position = tile.tile_matrix * vec4(a_pos, 0.0, 1.0);
}
"#;

pub const POLYGON_FS: &str = r#"
flat in vec4 v_fmeta;
layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outAux;

vec3 polity_color(float raw_idx) {
  int idx = int(mod(floor(raw_idx + 0.5), 12.0));
  switch (idx) {
    case 0:  return vec3(0.8950, 0.6200, 0.5950);
    case 1:  return vec3(0.5850, 0.7100, 0.8750);
    case 2:  return vec3(0.6400, 0.7950, 0.6050);
    case 3:  return vec3(0.9050, 0.8050, 0.5650);
    case 4:  return vec3(0.7450, 0.6550, 0.8450);
    case 5:  return vec3(0.5650, 0.8000, 0.7650);
    case 6:  return vec3(0.9200, 0.7050, 0.5400);
    case 7:  return vec3(0.6250, 0.6650, 0.8750);
    case 8:  return vec3(0.7650, 0.8350, 0.5650);
    case 9:  return vec3(0.8850, 0.6300, 0.7200);
    case 10: return vec3(0.5750, 0.7750, 0.8750);
    default: return vec3(0.8650, 0.8100, 0.6150);
  }
}

vec3 subdivision_color(float polity_idx, float raw_tint_idx, float amp) {
  vec3 base = polity_color(polity_idx);
  int t = int(mod(max(0.0, floor(raw_tint_idx + 0.5)), 6.0));
  vec3 shift = vec3(0.0);
  switch (t) {
    case 0: shift = vec3(0.0000, 0.0000, 0.0000); break;
    case 1: shift = vec3(0.1400, 0.1100, 0.0400); break;
    case 2: shift = vec3(-0.1500, -0.1200, -0.0500); break;
    case 3: shift = vec3(0.0400, 0.1100, 0.1500); break;
    case 4: shift = vec3(-0.0800, -0.1300, -0.1500); break;
    default: shift = vec3(0.1600, 0.1600, 0.1200); break;
  }
  return clamp(base + shift * amp, vec3(0.04), vec3(0.98));
}

vec3 biome_color(float raw_idx) {
  int b = int(floor(raw_idx + 0.5));
  switch (b) {
    case 0:  return vec3(0.285, 0.445, 0.645);
    case 1:  return vec3(0.355, 0.535, 0.735);
    case 2:  return vec3(0.910, 0.945, 0.965);
    case 3:  return vec3(0.735, 0.755, 0.675);
    case 4:  return vec3(0.335, 0.505, 0.395);
    case 5:  return vec3(0.265, 0.495, 0.385);
    case 6:  return vec3(0.455, 0.635, 0.420);
    case 7:  return vec3(0.715, 0.795, 0.535);
    case 8:  return vec3(0.765, 0.725, 0.505);
    case 9:  return vec3(0.905, 0.835, 0.635);
    case 10: return vec3(0.820, 0.765, 0.500);
    case 11: return vec3(0.365, 0.595, 0.365);
    case 12: return vec3(0.225, 0.475, 0.310);
    case 13: return vec3(0.365, 0.575, 0.525);
    default: return vec3(0.725, 0.705, 0.678);
  }
}

vec3 seismic_color(float raw_idx) {
  int band = int(floor(raw_idx + 0.5));
  if (band <= 1) return vec3(0.902, 0.659, 0.227);
  if (band == 2) return vec3(0.875, 0.357, 0.149);
  return vec3(0.702, 0.106, 0.173);
}

void main() {
  int palette_mode = int(floor(tile.params0.x + 0.5));
  vec3 rgb = tile.color_a.rgb;

  switch (palette_mode) {
    case 1:
      rgb = polity_color(v_fmeta.y);
      break;
    case 2:
      if (v_fmeta.y > 2.5) {
        vec4 salt = tile.color_b.a > 0.01 ? tile.color_b : frame.salt_lake_color;
        if (salt.a > 0.01) rgb = salt.rgb;
      }
      break;
    case 3:
      rgb = biome_color(v_fmeta.y);
      break;
    case 4:
      rgb = subdivision_color(v_fmeta.y, v_fmeta.z, 1.0);
      break;
    case 5:
      rgb = subdivision_color(v_fmeta.y, v_fmeta.z, 0.75);
      break;
    case 6:
      rgb = seismic_color(v_fmeta.y);
      break;
    default:
      break;
  }

  outColor = vec4(rgb, tile.color_a.a * tile.tile_coord.w);

  int aux_mode = int(floor(tile.params1.z + 0.5));
  switch (aux_mode) {
    case 1: outAux = vec4(1.0, 0.0, 0.0, 1.0); break;
    case 2: outAux = vec4(0.0, 1.0, 0.0, 1.0); break;
    case 3: outAux = vec4(0.0, 0.0, v_fmeta.y > 2.5 ? 1.0 : 0.5, 1.0); break;
    case 4: outAux = vec4(0.0, 0.0, 0.0, 1.0); break;
    default: outAux = vec4(0.0); break;
  }
}
"#;

pub const RIVER_VS: &str = r#"
layout(location = 0) in vec2 a_pos;
layout(location = 1) in vec4 a_meta;

out float v_mouthBlend;
flat out float v_mouthTarget;
flat out float v_cat;
out vec2 v_worldWaterPos;

void main() {
  float tile_z = tile.tile_coord.z;
  float wrap_p = exp2(max(0.0, tile_z - 10.0));
  float inv_scale = exp2(10.0 - tile_z);
  v_cat = a_meta.y;
  v_mouthBlend = a_meta.z;
  v_mouthTarget = a_meta.w;
  v_worldWaterPos = (mod(tile.tile_coord.xy, wrap_p) + a_pos / 4096.0) * inv_scale * 4096.0;
  gl_Position = tile.tile_matrix * vec4(a_pos, 0.0, 1.0);
}
"#;

pub const RIVER_WATER_FS: &str = r#"
in float v_mouthBlend;
flat in float v_mouthTarget;
flat in float v_cat;
in vec2 v_worldWaterPos;
layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outAux;

float water_octave(vec2 p_rad, float harm_a, float harm_b, float phase) {
  float w1 = sin(p_rad.x * harm_a + sin(p_rad.y * harm_b + phase) * 1.35);
  float w2 = sin(p_rad.y * (harm_a + harm_b) * 0.5 - p_rad.x * harm_b * 0.5 + phase * 1.7);
  return w1 * 0.58 + w2 * 0.42;
}

void main() {
  float fw = max(length(fwidth(v_worldWaterPos)), 1e-4);
  vec3 water_rgb = tile.color_a.rgb;
  float mb = smoothstep(0.0, 1.0, clamp(v_mouthBlend, 0.0, 1.0));
  vec3 target_rgb = resolve_water_target_rgb(water_rgb, v_mouthTarget >= 1.5, v_mouthTarget >= 0.5);
  vec3 col = mix(water_rgb, target_rgb, mb);

  float shimmer_vis = smoothstep(9.0, 11.8, frame.zoom) * (1.0 - mb * 0.85);
  if (shimmer_vis > 0.01) {
    vec2 p_rad = v_worldWaterPos * TWO_PI_OVER_4096;
    float p1 = (4096.0 / 40.0) / fw;
    float p2 = (4096.0 / 128.0) / fw;
    float p3 = (4096.0 / 416.0) / fw;
    float p4 = (4096.0 / 1344.0) / fw;
    float k1 = smoothstep(3.5, 9.0, p1) * (1.0 - smoothstep(60.0, 145.0, p1));
    float k2 = smoothstep(3.5, 9.0, p2) * (1.0 - smoothstep(60.0, 145.0, p2));
    float k3 = smoothstep(3.5, 9.0, p3) * (1.0 - smoothstep(60.0, 145.0, p3));
    float k4 = smoothstep(3.5, 9.0, p4);
    float w_sum = k1 + k2 + k3 + k4;
    if (w_sum > 0.001) {
      float wave = 0.0;
      if (k1 > 0.001) wave += k1 * water_octave(p_rad, 40.0, 32.0, 0.4);
      if (k2 > 0.001) wave += k2 * water_octave(p_rad, 128.0, 96.0, 1.3);
      if (k3 > 0.001) wave += k3 * water_octave(p_rad, 416.0, 320.0, 2.5);
      if (k4 > 0.001) wave += k4 * water_octave(p_rad, 1344.0, 1024.0, 3.7);
      col *= 1.0 + (wave / max(w_sum, 1.0)) * 0.045 * shimmer_vis;
    }
  }

  outColor = vec4(col, 1.0);
  outAux = vec4(0.0, 0.0, 0.0, 1.0);
}
"#;

pub const RIVER_BAR_FS: &str = r#"
in float v_mouthBlend;
flat in float v_mouthTarget;
flat in float v_cat;
in vec2 v_worldWaterPos;
layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outAux;

void main() {
  float fw = max(length(fwidth(v_worldWaterPos)), 1e-4);
  vec3 col = tile.color_a.rgb;
  float detail = smoothstep(8.5, 11.5, frame.zoom);
  if (detail > 0.01) {
    vec2 p_rad = v_worldWaterPos * TWO_PI_OVER_4096;
    float p_mid = (4096.0 / 320.0) / fw;
    float p_fine = (4096.0 / 1024.0) / fw;
    float w_mid = smoothstep(3.0, 8.0, p_mid) * (1.0 - smoothstep(50.0, 120.0, p_mid));
    float w_fine = smoothstep(3.0, 8.0, p_fine);
    float g_mid = sin(p_rad.x * 320.0 + p_rad.y * 256.0) * cos(p_rad.y * 384.0 - p_rad.x * 192.0);
    float g_fine = sin(p_rad.x * 1024.0 - p_rad.y * 768.0) * cos(p_rad.y * 1152.0 + p_rad.x * 640.0);
    float grain = (g_mid * w_mid + g_fine * w_fine) / max(w_mid + w_fine, 1.0);
    col *= 1.0 + grain * 0.038 * detail;
  }

  outColor = vec4(col, tile.color_a.a * tile.tile_coord.w);
  outAux = vec4(0.0);
}
"#;
