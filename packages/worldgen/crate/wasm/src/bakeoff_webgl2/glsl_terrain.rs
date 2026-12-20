//! GLSL 300 es terrain hillshade shaders (`CleanAtlas` and `FantasyParchment`), reading
//! `FrameBlock` + `TileDrawBlock` UBOs and zero-VBO `gl_VertexID` unit quads with optional
//! manual bilinear fallback when `OES_texture_float_linear` is absent.

pub const TERRAIN_VS: &str = r#"
out vec2 v_texUv;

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
}
"#;

const TERRAIN_SAMPLE_AND_SOBEL: &str = r#"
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
  vec2 sun_xy = length(frame.sun_dir) > 0.001 ? frame.sun_dir : vec2(-0.62, -0.58);
  vec3 l1 = normalize(vec3(sun_xy, 0.58));
  vec3 l2 = normalize(vec3(-sun_xy.y, sun_xy.x, 0.72));

  float slope = clamp(1.0 - normal.z, 0.0, 1.0);
  float flat_ref = l1.z * 0.75 + l2.z * 0.25;
  float illum = dot(normal, l1) * 0.75 + dot(normal, l2) * 0.25 - flat_ref;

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
  vec2 sun_xy = length(frame.sun_dir) > 0.001 ? frame.sun_dir : vec2(-0.65, -0.55);
  vec3 l1 = normalize(vec3(sun_xy, 0.58));
  vec3 l2 = normalize(vec3(-sun_xy.y, sun_xy.x, 0.72));

  float slope = clamp(1.0 - normal.z, 0.0, 1.0);
  float flat_ref = l1.z * 0.75 + l2.z * 0.25;
  float illum = dot(normal, l1) * 0.75 + dot(normal, l2) * 0.25 - flat_ref;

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

pub fn terrain_hillshade_fs(manual_bilinear: bool) -> String {
    let flag = if manual_bilinear { "1" } else { "0" };
    format!("#define USE_MANUAL_BILINEAR {flag}\n{TERRAIN_SAMPLE_AND_SOBEL}\n{TERRAIN_HILLSHADE_BODY}")
}

pub fn terrain_parchment_fs(manual_bilinear: bool) -> String {
    let flag = if manual_bilinear { "1" } else { "0" };
    format!("#define USE_MANUAL_BILINEAR {flag}\n{TERRAIN_SAMPLE_AND_SOBEL}\n{TERRAIN_PARCHMENT_BODY}")
}
