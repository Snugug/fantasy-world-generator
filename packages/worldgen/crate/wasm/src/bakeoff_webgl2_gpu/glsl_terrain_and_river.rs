//! GLSL 300 es terrain hillshade shaders (`CleanAtlas` and `FantasyParchment`) and river
//! water/gravel-bar fragment shaders owned by `bakeoff_webgl2_gpu`.

const TERRAIN_VS: &str = r#"
out vec2 v_texUv;
// The two hillshade lights and their response on flat ground: the same for every fragment of
// a tile, so they are worked out here once per vertex.
flat out vec3 v_light1;
flat out vec3 v_light2;
flat out float v_flatRef;

vec2 unit_quad_pos(int vi) {
  if (vi == 0) return vec2(0.0, 0.0);
  if (vi == 1) return vec2(1.0, 0.0);
  if (vi == 2) return vec2(0.0, 1.0);
  if (vi == 3) return vec2(0.0, 1.0);
  if (vi == 4) return vec2(1.0, 0.0);
  return vec2(1.0, 1.0);
}

void main() {
  vec2 q = unit_quad_pos(gl_VertexID);
  bool has_dim = tile.extra.x > 0.0 && tile.extra.y > 0.0;
  vec2 tex_dim = has_dim ? tile.extra.xy : vec2(260.0);
  v_texUv = (q * max(tex_dim - vec2(4.0), vec2(0.0)) + vec2(2.0)) / max(tex_dim, vec2(4.0));
  gl_Position = tile.tile_matrix * vec4(q * 4096.0, 0.0, 1.0);

  vec2 sun_xy = length(frame.sun_dir) > 0.001 ? frame.sun_dir : SUN_FALLBACK;
  v_light1 = normalize(vec3(sun_xy, 0.58));
  v_light2 = normalize(vec3(-sun_xy.y, sun_xy.x, 0.72));
  v_flatRef = v_light1.z * 0.75 + v_light2.z * 0.25;
}
"#;

/// The terrain tile vertex shader; `sun_fallback` is the GLSL `vec2` light direction used when
/// the frame block carries none.
pub fn terrain_vs(sun_fallback: &str) -> String {
    format!("#define SUN_FALLBACK {sun_fallback}\n{TERRAIN_VS}")
}

const TERRAIN_LIGHT_INPUTS: &str = r#"
flat in vec3 v_light1;
flat in vec3 v_light2;
flat in float v_flatRef;
"#;

const TERRAIN_SAMPLE_FN: &str = r#"
uniform sampler2D u_terrainTex;
in vec2 v_texUv;
layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outAux;

float sample_terrain_height(vec2 uv, vec2 tex_dim, ivec2 max_coord) {
#if USE_MANUAL_BILINEAR
  vec2 pos = uv * tex_dim - vec2(0.5);
  ivec2 p0 = ivec2(floor(pos));
  vec2 f = pos - floor(pos);
  ivec2 c00 = clamp(p0, ivec2(0), max_coord);
  ivec2 c10 = clamp(p0 + ivec2(1, 0), ivec2(0), max_coord);
  ivec2 c01 = clamp(p0 + ivec2(0, 1), ivec2(0), max_coord);
  ivec2 c11 = clamp(p0 + ivec2(1, 1), ivec2(0), max_coord);
  float t00 = texelFetch(u_terrainTex, c00, 0).r;
  float t10 = texelFetch(u_terrainTex, c10, 0).r;
  float t01 = texelFetch(u_terrainTex, c01, 0).r;
  float t11 = texelFetch(u_terrainTex, c11, 0).r;
  return max(0.0, mix(mix(t00, t10, f.x), mix(t01, t11, f.x), f.y));
#else
  return max(0.0, textureLod(u_terrainTex, uv, 0.0).r);
#endif
}
"#;

const TERRAIN_SOBEL_FN: &str = r#"
vec3 compute_sobel_and_height(out float h_out) {
  ivec2 dims_i = textureSize(u_terrainTex, 0);
  vec2 tex_dim = vec2(dims_i);
  ivec2 max_coord = dims_i - ivec2(1);
  float interior = max(tex_dim.x - 4.0, 1.0);

  vec2 tc_px = v_texUv * tex_dim;
  float u_l = max(tc_px.x - 1.0, 0.5) / tex_dim.x;
  float u_r = min(tc_px.x + 1.0, tex_dim.x - 0.5) / tex_dim.x;
  float v_t = max(tc_px.y - 1.0, 0.5) / tex_dim.y;
  float v_b = min(tc_px.y + 1.0, tex_dim.y - 0.5) / tex_dim.y;
  float span_x = max((u_r - u_l) * tex_dim.x, 1e-3);
  float span_y = max((v_b - v_t) * tex_dim.y, 1e-3);

  float h_tl = sample_terrain_height(vec2(u_l, v_t), tex_dim, max_coord);
  float h_t  = sample_terrain_height(vec2(v_texUv.x, v_t), tex_dim, max_coord);
  float h_tr = sample_terrain_height(vec2(u_r, v_t), tex_dim, max_coord);
  float h_l  = sample_terrain_height(vec2(u_l, v_texUv.y), tex_dim, max_coord);
  float h    = sample_terrain_height(v_texUv, tex_dim, max_coord);
  float h_r  = sample_terrain_height(vec2(u_r, v_texUv.y), tex_dim, max_coord);
  float h_bl = sample_terrain_height(vec2(u_l, v_b), tex_dim, max_coord);
  float h_b  = sample_terrain_height(vec2(v_texUv.x, v_b), tex_dim, max_coord);
  float h_br = sample_terrain_height(vec2(u_r, v_b), tex_dim, max_coord);

  float sobel_x = ((h_tl + 2.0 * h_l + h_bl) - (h_tr + 2.0 * h_r + h_br)) * (0.125 * interior) * (2.0 / span_x);
  float sobel_y = ((h_tl + 2.0 * h_t + h_tr) - (h_bl + 2.0 * h_b + h_br)) * (0.125 * interior) * (2.0 / span_y);
  h_out = h;
  return vec3(sobel_x, sobel_y, exp2(tile.tile_coord.z - 4.0));
}
"#;

const TERRAIN_HILLSHADE_BODY: &str = r#"
void main() {
  float h;
  vec3 sz = compute_sobel_and_height(h);
  vec2 dem_slope = sz.xy * 0.0000115 * sz.z;

  vec3 normal = normalize(vec3(dem_slope, 1.0));

  float slope = clamp(1.0 - normal.z, 0.0, 1.0);
  float illum = dot(normal, v_light1) * 0.75 + dot(normal, v_light2) * 0.25 - v_flatRef;

  float cliff_gate = smoothstep(0.08, 0.35, slope);
  float shadow = clamp(-illum * 1.65 + slope * 0.75, 0.0, 1.0) * max(smoothstep(60.0, 520.0, h), cliff_gate);
  float highlight = clamp(illum * 1.45, 0.0, 1.0) * max(smoothstep(180.0, 950.0, h), cliff_gate) * smoothstep(0.03, 0.22, slope);
  float alpine = smoothstep(2450.0, 3250.0, h) * 0.38;

  vec3 shadow_col = vec3(0.055, 0.075, 0.110);
  vec3 sun_col = vec3(1.0, 0.985, 0.930);
  vec3 snow_col = vec3(0.98, 0.99, 1.0);
  vec3 light_col = mix(sun_col, snow_col, clamp(alpine * 2.4, 0.0, 1.0));

  float shadow_a = shadow * 0.68;
  float light_a = clamp(highlight * 0.48 + alpine * (0.45 + 0.55 * clamp(illum + 0.35, 0.0, 1.0)), 0.0, 0.70);
  float total_a = light_a + shadow_a * (1.0 - light_a);
  vec3 total_rgb = total_a > 0.0001
    ? (light_col * light_a + shadow_col * shadow_a * (1.0 - light_a)) / max(total_a, 0.0001)
    : shadow_col;

  outColor = vec4(total_rgb, total_a * tile.tile_coord.w);
  outAux = vec4(0.0);
}
"#;

const TERRAIN_PARCHMENT_BODY: &str = r#"
void main() {
  float h;
  vec3 sz = compute_sobel_and_height(h);
  vec2 dem_slope = sz.xy * 0.000012 * sz.z;

  vec3 normal = normalize(vec3(dem_slope, 1.0));

  float slope = clamp(1.0 - normal.z, 0.0, 1.0);
  float illum = dot(normal, v_light1) * 0.75 + dot(normal, v_light2) * 0.25 - v_flatRef;

  float cliff_gate = smoothstep(0.08, 0.35, slope);
  float shadow = clamp(-illum * 1.65 + slope * 0.75, 0.0, 1.0) * max(smoothstep(60.0, 520.0, h), cliff_gate);
  float highlight = clamp(illum * 1.45, 0.0, 1.0) * max(smoothstep(180.0, 950.0, h), cliff_gate) * smoothstep(0.03, 0.22, slope);
  float alpine = smoothstep(2450.0, 3250.0, h) * 0.38;

  vec3 shadow_col = vec3(0.165, 0.110, 0.065);
  vec3 sun_col = vec3(1.0, 0.968, 0.882);
  vec3 snow_col = vec3(0.992, 0.976, 0.935);
  vec3 light_col = mix(sun_col, snow_col, clamp(alpine * 2.4, 0.0, 1.0));

  float shadow_a = shadow * 0.68;
  float light_a = clamp(highlight * 0.46 + alpine * (0.42 + 0.58 * clamp(illum + 0.35, 0.0, 1.0)), 0.0, 0.68);
  float total_a = light_a + shadow_a * (1.0 - light_a);
  vec3 total_rgb = total_a > 0.0001
    ? (light_col * light_a + shadow_col * shadow_a * (1.0 - light_a)) / max(total_a, 0.0001)
    : shadow_col;

  outColor = vec4(total_rgb, total_a * tile.tile_coord.w);
  outAux = vec4(0.0);
}
"#;

const HYPSOMETRIC_TINT_BODY: &str = r#"
vec3 hypsometric_ramp(float h) {
  vec3 c0 = vec3(0.396, 0.686, 0.439);
  vec3 c1 = vec3(0.620, 0.788, 0.478);
  vec3 c2 = vec3(0.878, 0.847, 0.565);
  vec3 c3 = vec3(0.824, 0.659, 0.427);
  vec3 c4 = vec3(0.655, 0.467, 0.337);
  vec3 c5 = vec3(0.925, 0.933, 0.949);

  if (h < 200.0) return mix(c0, c1, clamp(h / 200.0, 0.0, 1.0));
  if (h < 600.0) return mix(c1, c2, (h - 200.0) / 400.0);
  if (h < 1250.0) return mix(c2, c3, (h - 600.0) / 650.0);
  if (h < 2200.0) return mix(c3, c4, (h - 1250.0) / 950.0);
  return mix(c4, c5, clamp((h - 2200.0) / 900.0, 0.0, 1.0));
}

void main() {
  ivec2 dims_i = textureSize(u_terrainTex, 0);
  float h = sample_terrain_height(v_texUv, vec2(dims_i), dims_i - ivec2(1));
  float dh = max(fwidth(h), 0.5);
  float interval = frame.zoom > 7.5 ? 100.0 : 250.0;
  float phase = abs(fract(h / interval + 0.5) - 0.5) * interval;
  float spacing_fade = smoothstep(2.5, 6.0, interval / dh);
  float contour = (1.0 - smoothstep(0.35 * dh, 1.35 * dh, phase)) * spacing_fade * smoothstep(30.0, 140.0, h);

  vec3 col = hypsometric_ramp(h);
  col = mix(col, col * 0.78, contour * 0.28);

  outColor = vec4(col, tile.tile_coord.w);
  outAux = vec4(0.0);
}
"#;

pub fn terrain_hillshade_fs(manual_bilinear: bool) -> String {
    let flag = if manual_bilinear { "1" } else { "0" };
    format!("#define USE_MANUAL_BILINEAR {flag}\n{TERRAIN_SAMPLE_FN}\n{TERRAIN_SOBEL_FN}\n{TERRAIN_LIGHT_INPUTS}\n{TERRAIN_HILLSHADE_BODY}")
}

pub fn terrain_parchment_fs(manual_bilinear: bool) -> String {
    let flag = if manual_bilinear { "1" } else { "0" };
    format!("#define USE_MANUAL_BILINEAR {flag}\n{TERRAIN_SAMPLE_FN}\n{TERRAIN_SOBEL_FN}\n{TERRAIN_LIGHT_INPUTS}\n{TERRAIN_PARCHMENT_BODY}")
}

pub fn hypsometric_tint_fs(manual_bilinear: bool) -> String {
    let flag = if manual_bilinear { "1" } else { "0" };
    format!("#define USE_MANUAL_BILINEAR {flag}\n{TERRAIN_SAMPLE_FN}\n{HYPSOMETRIC_TINT_BODY}")
}

pub const RIVER_WATER_FS: &str = r#"
in float v_mouthBlend;
flat in float v_mouthTarget;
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
