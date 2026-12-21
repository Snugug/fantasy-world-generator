//! GLSL 300 es RTC city polygon & GPU shadow-offset shaders (`city-ground`, `city-rail-ground`,
//! `city-water`, `city-buildings`), using `const CITY_PALETTES`, `flat` metadata, `min_zoom`
//! vertex culling, and zero-duplicate-geometry `(sh, sh)` shadow pass.

pub const CITY_POLY_VS: &str = r#"
layout(location = 0) in vec2 a_pos;
layout(location = 1) in vec4 a_meta;

flat out vec4 v_fmeta;
out vec2 v_worldPos;

void main() {
  float min_z = floor((a_meta.w + 0.01) * 0.1);
  if (min_z > floor(frame.zoom) + 1.01) {
    gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
    v_fmeta = vec4(0.0);
    v_worldPos = vec2(0.0);
    return;
  }
  v_fmeta = a_meta;
  if (tile.extra.w > 0.0) {
    v_worldPos = (tile.tile_coord.xy + a_pos * (16384.0 * tile.extra.w)) * 4096.0;
  } else {
    float tile_z = tile.tile_coord.z;
    float wrap_p = exp2(max(0.0, tile_z - 14.0));
    float inv_scale = exp2(14.0 - tile_z);
    v_worldPos = (mod(tile.tile_coord.xy, wrap_p) + a_pos / 4096.0) * inv_scale * 4096.0;
  }
  gl_Position = tile.tile_matrix * vec4(a_pos, 0.0, 1.0);
}
"#;

pub const CITY_POLY_SHADOW_VS: &str = r#"
layout(location = 0) in vec2 a_pos;
layout(location = 1) in vec4 a_meta;

void main() {
  float min_z = floor((a_meta.w + 0.01) * 0.1);
  if (min_z > floor(frame.zoom) + 1.01) {
    gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
    return;
  }
  vec2 pos = a_pos + tile.params0.xy;
  gl_Position = tile.tile_matrix * vec4(pos, 0.0, 1.0);
}
"#;

pub const CITY_POLY_SHADOW_FS: &str = r#"
layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outAux;

void main() {
  float tier = clamp(tile.params0.z, 1.0, 4.0);
  vec3 sh_raw = frame.theme_mode == 1u ? vec3(0.19, 0.13, 0.09) : vec3(0.09, 0.09, 0.12);
  vec3 sh_col = harmonize_city_theme(sh_raw, frame.theme_mode);
  float sh_alpha = clamp(0.18 + tier * 0.035, 0.18, 0.32) * tile.tile_coord.w;
  if (sh_alpha < 0.01) discard;
  outColor = vec4(sh_col, sh_alpha);
  outAux = vec4(0.0);
}
"#;

pub const CITY_POLY_FS: &str = r#"
flat in vec4 v_fmeta;
in vec2 v_worldPos;
layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outAux;

void main() {
  vec2 world_fw = fwidth(v_worldPos);
  float furrow_fw = fwidth(v_worldPos.x + v_worldPos.y);
  float paddy_fw = fwidth(v_worldPos.y * 224.0 + v_worldPos.x * 48.0);

  int idx = clamp(int(floor(v_fmeta.y + 0.5)), 0, 26);
  int role = int(floor(v_fmeta.z + 0.5));
  float tone = floor(mod(v_fmeta.w + 0.01, 10.0));
  CityPalette pal = CITY_PALETTES[idx];

  float fid_hash = fract(sin(v_fmeta.x * 12.9898 + tone * 78.233) * 43758.5453);
  vec3 col = pal.ground;
  float alpha = 1.0;

  if (role == 0) {
    col = pal.ground;
    alpha = 0.13;
  } else if (role == 1) {
    col = pal.block_col * (0.97 + fid_hash * 0.06);
    alpha = 0.38;
  } else if (role == 2) {
    vec2 p_grid_pos = v_worldPos * 0.1875;
    float p_freq = max(world_fw.x, world_fw.y) * 0.1875;
    float p_grid = smoothstep(0.92, 1.0, max(abs(fract(p_grid_pos.x) - 0.5), abs(fract(p_grid_pos.y) - 0.5)) * 2.0);
    col = mix(pal.plaza, pal.plaza * 0.90, p_grid * (1.0 - smoothstep(0.20, 0.55, p_freq)) * 0.45);
    alpha = 0.88;
  } else if (role == 3) {
    if (tone >= 1.5 && tone < 2.5) {
      col = mix(pal.flora * 0.84, pal.ground, 0.10) * (0.96 + fid_hash * 0.06);
      alpha = 0.66;
    } else {
      col = mix(pal.flora, pal.ground, 0.22) * (0.95 + fid_hash * 0.08);
      alpha = 0.52;
    }
  } else if (role == 4) {
    col = mix(pal.flora, pal.accent, 0.14);
    alpha = 0.56;
  } else if (role == 5) {
    float k = 288.0 * TWO_PI_OVER_4096;
    float furrow = 0.5 + 0.5 * sin((v_worldPos.x + v_worldPos.y) * k);
    float f_freq = furrow_fw * k;
    vec3 crop_col = vec3(0.79, 0.72, 0.44);
    if (tone >= 0.5 && tone < 1.5) crop_col = mix(pal.flora, vec3(0.62, 0.75, 0.42), 0.55);
    else if (tone >= 1.5 && tone < 2.5) crop_col = mix(pal.ground, vec3(0.66, 0.55, 0.38), 0.52);
    else if (tone >= 2.5) crop_col = vec3(0.84, 0.77, 0.52);
    col = mix(crop_col, pal.ground, 0.12) * (0.92 + fid_hash * 0.11) * (0.94 + furrow * 0.09 * (1.0 - smoothstep(0.35, 0.90, f_freq)));
    alpha = 0.66;
  } else if (role == 6) {
    col = mix(pal.plaza, pal.block_col, 0.30 + clamp(tone, 0.0, 3.0) * 0.12);
    alpha = 0.62;
  } else if (role == 7) {
    if (tone >= 2.5) {
      col = pal.flora * 0.68;
      alpha = 0.72;
    } else {
      col = mix(pal.ground, pal.flora, 0.48 + clamp(tone, 0.0, 2.0) * 0.07) * (0.97 + fid_hash * 0.05);
      alpha = 0.36;
    }
  } else if (role == 8) {
    vec3 stone_lo = tone > 0.5 ? vec3(0.91, 0.89, 0.84) : vec3(0.88, 0.88, 0.86);
    vec3 stone = tone > 1.5 ? vec3(0.78, 0.74, 0.67) : stone_lo;
    col = mix(stone, pal.plaza, 0.10);
    if (tone > 2.5) col = vec3(0.42, 0.39, 0.35);
    alpha = 0.97;
  } else if (role >= 10 && role <= 17) {
    if (role == 15) { col = mix(pal.plaza, vec3(0.68, 0.63, 0.55), 0.52); alpha = 0.98; }
    else if (role == 11) { col = pal.water_col * 0.84; alpha = 0.92; }
    else if (role == 14) { col = mix(pal.water_col, pal.accent, 0.16); alpha = 0.86; }
    else if (role == 16) { col = mix(pal.water_col, pal.plaza, 0.18); alpha = 0.92; }
    else if (role == 17) { col = mix(pal.water_col * 0.85, pal.accent, 0.18); alpha = 0.92; }
    else { col = pal.water_col; alpha = 0.92; }
  } else if (role == 20) {
    col = frame.theme_mode == 1u ? vec3(0.19, 0.13, 0.09) : vec3(0.09, 0.09, 0.12);
    alpha = clamp(0.18 + clamp(tone, 1.0, 4.0) * 0.035, 0.18, 0.32);
  } else if (role == 21) {
    col = mix(pal.roof_a, pal.roof_b, clamp(tone / 3.0, 0.0, 1.0)) * (0.93 + fid_hash * 0.12);
    alpha = 0.97;
  } else if (role == 22) {
    col = mix(pal.roof_b, pal.accent, 0.32 + clamp(tone / 3.0, 0.0, 1.0) * 0.22);
    alpha = 0.97;
  } else if (role == 23) {
    col = mix(pal.roof_a, pal.accent, 0.44 + clamp(tone / 3.0, 0.0, 1.0) * 0.22);
    alpha = 0.98;
  } else if (role == 30) { col = mix(pal.plaza, pal.accent, 0.20); alpha = 0.97; }
  else if (role == 31) { col = mix(pal.roof_a, pal.accent, 0.42 + (tone / 3.0) * 0.16); alpha = 0.98; }
  else if (role == 32) { col = mix(pal.accent, vec3(1.0, 0.96, 0.84), 0.20); alpha = 0.99; }
  else if (role == 33) { col = mix(pal.plaza, pal.flora, 0.28); alpha = 0.94; }
  else if (role == 34) { col = mix(pal.water_col, pal.accent, 0.22); alpha = 0.94; }
  else if (role == 35) { col = mix(pal.accent, pal.roof_a, 0.52); alpha = 0.68; }
  else if (role == 40) { col = mix(pal.plaza, vec3(0.42, 0.39, 0.35), 0.46); alpha = 0.98; }
  else if (role == 41) { col = mix(pal.plaza, vec3(0.36, 0.34, 0.31), 0.52); alpha = 0.98; }
  else if (role == 42) { col = mix(pal.accent, vec3(0.42, 0.36, 0.31), 0.42); alpha = 0.98; }
  else if (role == 43) {
    float moss = smoothstep(0.62, 0.96, fract(sin(dot(floor(v_worldPos * 0.25), vec2(12.9898, 78.233))) * 43758.5453));
    vec3 limestone = vec3(0.84, 0.81, 0.74);
    vec3 rubble = vec3(0.71, 0.68, 0.61);
    if (tone < 0.5) { col = mix(rubble, pal.flora * 0.82, 0.12 + moss * 0.16); alpha = 0.90; }
    else if (tone < 1.5) { col = mix(rubble * 0.92, pal.flora * 0.76, 0.25 + moss * 0.14); alpha = 0.88; }
    else if (tone < 2.5) { col = mix(limestone, pal.flora * 0.70, moss * 0.14); alpha = 0.98; }
    else { col = mix(limestone * 1.04, vec3(0.92, 0.89, 0.82), 0.35); alpha = 0.99; }
  } else if (role == 44) {
    float mottle = fract(sin(dot(floor(v_worldPos * 0.125), vec2(12.9898, 78.233))) * 43758.5453);
    col = mix(pal.flora, vec3(0.64, 0.79, 0.46), 0.52) * (0.94 + (fid_hash * 0.06 + mottle * 0.05));
    alpha = 0.58;
  } else if (role == 45) {
    vec2 g_pos = v_worldPos * 0.25;
    float g_freq = max(world_fw.x, world_fw.y) * 0.25;
    float dot_mask = (1.0 - smoothstep(0.20, 0.34, length(fract(g_pos) - vec2(0.5)))) * (1.0 - smoothstep(0.28, 0.65, g_freq));
    col = mix(mix(pal.flora, vec3(0.68, 0.56, 0.38), 0.36), mix(pal.flora * 0.74, vec3(0.42, 0.54, 0.30), 0.35), dot_mask * 0.65) * (0.96 + fid_hash * 0.06);
    alpha = 0.64;
  } else if (role == 46) {
    float sheen = 0.5 + 0.5 * sin((v_worldPos.y * 224.0 + v_worldPos.x * 48.0) * TWO_PI_OVER_4096);
    float p_freq = paddy_fw * TWO_PI_OVER_4096;
    vec3 paddy_base = mix(pal.water_col, pal.flora, 0.42 + clamp(tone, 0.0, 3.0) * 0.06);
    col = mix(paddy_base, vec3(0.76, 0.88, 0.82), sheen * 0.14 * (1.0 - smoothstep(0.30, 0.85, p_freq)));
    alpha = 0.74;
  } else if (role == 47) {
    float k = 272.0 * TWO_PI_OVER_4096;
    float strata = 0.5 + 0.5 * sin(v_worldPos.y * k + tone * 1.4);
    float q_freq = world_fw.y * k;
    col = mix(vec3(0.66, 0.62, 0.55), vec3(0.46, 0.43, 0.39), clamp(tone / 3.0, 0.0, 1.0)) * (0.93 + strata * 0.09 * (1.0 - smoothstep(0.35, 0.90, q_freq)));
    alpha = 0.86;
  } else if (role == 48) {
    col = mix(vec3(0.82, 0.90, 0.91), vec3(0.95, 0.96, 0.92), clamp(tone / 3.0, 0.0, 1.0)) * (0.97 + fid_hash * 0.04);
    alpha = 0.88;
  } else if (role == 49) {
    col = mix(pal.ground, vec3(0.56, 0.50, 0.43), 0.42 + clamp(tone, 0.0, 3.0) * 0.07) * (0.96 + fid_hash * 0.06);
    alpha = 0.68;
  }

  col = harmonize_city_theme(col, frame.theme_mode);
  float final_alpha = alpha * tile.tile_coord.w;
  if (final_alpha < 0.01) discard;

  outColor = vec4(col, final_alpha);
  if (role == 15 || (role >= 21 && role <= 43)) outAux = vec4(0.0, 1.0, 0.0, final_alpha);
  else if (role >= 10 && role <= 17) outAux = vec4(0.0, 0.0, 0.0, final_alpha);
  else outAux = vec4(0.0);
}
"#;
