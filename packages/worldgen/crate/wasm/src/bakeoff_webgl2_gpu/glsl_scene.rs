//! GLSL 300 es RTC polygon, river-water/bar, SDF symbol, and 24-tap `const`-direction
//! full-screen post-process shaders (`coastal-shelf`, `parchment-grain`) for Contender D.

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

const vec3 POLITY_COLORS[12] = vec3[12](
  vec3(0.8950, 0.6200, 0.5950), vec3(0.5850, 0.7100, 0.8750), vec3(0.6400, 0.7950, 0.6050),
  vec3(0.9050, 0.8050, 0.5650), vec3(0.7450, 0.6550, 0.8450), vec3(0.5650, 0.8000, 0.7650),
  vec3(0.9200, 0.7050, 0.5400), vec3(0.6250, 0.6650, 0.8750), vec3(0.7650, 0.8350, 0.5650),
  vec3(0.8850, 0.6300, 0.7200), vec3(0.5750, 0.7750, 0.8750), vec3(0.8650, 0.8100, 0.6150)
);

const vec3 SUBDIV_SHIFTS[6] = vec3[6](
  vec3(0.0000, 0.0000, 0.0000), vec3(0.1400, 0.1100, 0.0400), vec3(-0.1500, -0.1200, -0.0500),
  vec3(0.0400, 0.1100, 0.1500), vec3(-0.0800, -0.1300, -0.1500), vec3(0.1600, 0.1600, 0.1200)
);

const vec3 BIOME_COLORS[15] = vec3[15](
  vec3(0.285, 0.445, 0.645), vec3(0.355, 0.535, 0.735), vec3(0.910, 0.945, 0.965),
  vec3(0.735, 0.755, 0.675), vec3(0.335, 0.505, 0.395), vec3(0.265, 0.495, 0.385),
  vec3(0.455, 0.635, 0.420), vec3(0.715, 0.795, 0.535), vec3(0.765, 0.725, 0.505),
  vec3(0.905, 0.835, 0.635), vec3(0.820, 0.765, 0.500), vec3(0.365, 0.595, 0.365),
  vec3(0.225, 0.475, 0.310), vec3(0.365, 0.575, 0.525), vec3(0.725, 0.705, 0.678)
);

void main() {
  int palette_mode = int(floor(tile.params0.x + 0.5));
  vec3 rgb = tile.color_a.rgb;

  if (palette_mode == 1) {
    rgb = POLITY_COLORS[int(mod(floor(v_fmeta.y + 0.5), 12.0))];
  } else if (palette_mode == 2) {
    if (v_fmeta.y > 2.5) {
      vec4 salt = tile.color_b.a > 0.01 ? tile.color_b : frame.salt_lake_color;
      if (salt.a > 0.01) rgb = salt.rgb;
    }
  } else if (palette_mode == 3) {
    rgb = BIOME_COLORS[clamp(int(floor(v_fmeta.y + 0.5)), 0, 14)];
  } else if (palette_mode == 4 || palette_mode == 5) {
    vec3 base = POLITY_COLORS[int(mod(floor(v_fmeta.y + 0.5), 12.0))];
    vec3 shift = SUBDIV_SHIFTS[int(mod(max(0.0, floor(v_fmeta.z + 0.5)), 6.0))];
    rgb = clamp(base + shift * (palette_mode == 4 ? 1.0 : 0.75), vec3(0.04), vec3(0.98));
  } else if (palette_mode == 6) {
    int band = int(floor(v_fmeta.y + 0.5));
    rgb = band <= 1 ? vec3(0.902, 0.659, 0.227) : (band == 2 ? vec3(0.875, 0.357, 0.149) : vec3(0.702, 0.106, 0.173));
  }

  outColor = vec4(rgb, tile.color_a.a * tile.tile_coord.w);
  int aux_mode = int(floor(tile.params1.z + 0.5));
  if (aux_mode == 1) outAux = vec4(1.0, 0.0, 0.0, 1.0);
  else if (aux_mode == 2) outAux = vec4(0.0, 1.0, 0.0, 1.0);
  else if (aux_mode == 3) outAux = vec4(0.0, 0.0, v_fmeta.y > 2.5 ? 1.0 : 0.5, 1.0);
  else if (aux_mode == 4) outAux = vec4(0.0, 0.0, 0.0, 1.0);
  else outAux = vec4(0.0);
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
  v_cat = a_meta.y;
  v_mouthBlend = a_meta.z;
  v_mouthTarget = a_meta.w;
  if (tile.extra.w > 0.0) {
    v_worldWaterPos = (tile.tile_coord.xy + a_pos * (1024.0 * tile.extra.w)) * 4096.0;
  } else {
    float tile_z = tile.tile_coord.z;
    float wrap_p = exp2(max(0.0, tile_z - 10.0));
    float inv_scale = exp2(10.0 - tile_z);
    v_worldWaterPos = (mod(tile.tile_coord.xy, wrap_p) + a_pos / 4096.0) * inv_scale * 4096.0;
  }
  gl_Position = tile.tile_matrix * vec4(a_pos, 0.0, 1.0);
}
"#;

pub const SYMBOL_VS: &str = r#"
layout(location = 0) in vec2 a_anchor;
layout(location = 1) in vec2 a_offset;
layout(location = 2) in vec2 a_uv;
layout(location = 3) in vec4 a_sdfParams;

out vec2 v_uv;
flat out vec4 v_sdfParams;

void main() {
  vec4 anchor_clip = tile.tile_matrix * vec4(a_anchor, 0.0, 1.0);
  float cat = a_sdfParams.w;
  float is_realm = step(4.5, cat) * (1.0 - step(5.5, cat));
  float is_province = step(5.5, cat) * (1.0 - step(6.5, cat));
  float is_municipality = step(6.5, cat) * (1.0 - step(7.5, cat));
  float is_micro = step(19.5, cat) * (1.0 - step(29.5, cat));
  float is_regional = step(29.5, cat);

  float settlement_scale = mix(1.0, 1.48, smoothstep(4.0, 12.0, frame.zoom));
  float realm_scale = mix(1.0, 1.38, smoothstep(3.5, 8.0, frame.zoom));
  float province_scale = mix(1.0, 1.34, smoothstep(4.0, 10.0, frame.zoom));
  float municipality_scale = mix(1.0, 1.34, smoothstep(5.5, 12.0, frame.zoom));
  float micro_scale = mix(1.0, 1.38, smoothstep(13.5, 18.0, frame.zoom));
  float zoom_scale = mix(
    mix(mix(mix(mix(settlement_scale, realm_scale, is_realm), province_scale, is_province), municipality_scale, is_municipality), micro_scale, is_micro),
    settlement_scale,
    is_regional
  );

  vec2 scaled_offset = a_offset * zoom_scale;
  vec2 ndc_offset = vec2(
    scaled_offset.x * 2.0 / max(frame.viewport_size.x, 1.0),
    -scaled_offset.y * 2.0 / max(frame.viewport_size.y, 1.0)
  );
  v_uv = a_uv;
  v_sdfParams = a_sdfParams;
  gl_Position = vec4(anchor_clip.xy + ndc_offset * anchor_clip.w, 0.0, anchor_clip.w);
}
"#;

pub const SYMBOL_FS: &str = r#"
uniform sampler2D u_glyphAtlasTex;
in vec2 v_uv;
flat in vec4 v_sdfParams;
layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outAux;

void main() {
  float dist = texture(u_glyphAtlasTex, v_uv).r;
  float edge_w = clamp(fwidth(dist) * 0.72, 0.015, 0.048);

  float cat = v_sdfParams.w;
  float is_macro_text = 1.0 - step(4.5, cat);
  float is_realm = step(4.5, cat) * (1.0 - step(5.5, cat));
  float is_province = step(5.5, cat) * (1.0 - step(6.5, cat));
  float is_municipality = step(6.5, cat) * (1.0 - step(7.5, cat));
  float is_burg_icon = step(10.5, cat) * (1.0 - step(14.5, cat));
  float is_ward = step(19.5, cat) * (1.0 - step(20.5, cat));
  float is_landmark = step(20.5, cat) * (1.0 - step(29.5, cat));
  float is_volc_text = step(29.5, cat) * (1.0 - step(31.5, cat));
  float is_volc_dormant = step(31.5, cat) * (1.0 - step(32.5, cat));
  float is_volc_active = step(32.5, cat) * (1.0 - step(39.5, cat));
  float is_rural_text = step(39.5, cat) * (1.0 - step(45.5, cat));
  float is_rural_icon = step(49.5, cat) * (1.0 - step(59.5, cat));
  float is_natural_text = step(59.5, cat) * (1.0 - step(63.5, cat));
  float is_natural_icon = step(69.5, cat) * (1.0 - step(73.5, cat));

  float z = frame.zoom;
  float visible =
    is_macro_text * (1.0 - step(14.5, z)) +
    is_realm +
    is_province * (step(4.8, z) * (1.0 - step(12.5, z))) +
    is_municipality * (step(5.8, z) * (1.0 - step(13.5, z))) +
    is_burg_icon * (1.0 - step(11.0, z)) +
    is_ward * step(14.0, z) +
    is_landmark * step(15.0, z) +
    is_volc_text + (is_volc_dormant + is_volc_active) +
    is_rural_text * (step(6.5, z) * (1.0 - step(14.0, z))) +
    is_rural_icon * (1.0 - step(14.0, z)) +
    is_natural_text * step(4.0, z) +
    is_natural_icon;
  if (visible < 0.5) discard;

  float is_icon = max(max(is_burg_icon, is_volc_dormant + is_volc_active), max(is_rural_icon, is_natural_icon));
  float fill_edge = mix(0.735, 0.75, is_icon);
  float text_halo_edge = clamp(0.75 - clamp(v_sdfParams.y * 0.165, 0.18, 0.54), 0.20, 0.58);
  float halo_edge = mix(text_halo_edge, 0.50, is_icon);
  float fill_alpha = smoothstep(fill_edge - edge_w, fill_edge + edge_w, dist);
  float halo_alpha = smoothstep(halo_edge - edge_w * 1.5, halo_edge + edge_w * 1.3, dist);

  vec3 ink_rgb = tile.color_a.rgb;
  vec3 col = mix(tile.color_b.rgb, ink_rgb, fill_alpha);
  float a = max(halo_alpha * tile.color_b.a, fill_alpha * tile.color_a.a) * tile.tile_coord.w;
  if (a < 0.02) discard;

  outColor = vec4(col, a);
  outAux = tile.params1.w > 0.5 ? vec4(0.0, 0.0, 0.0, a) : vec4(0.0);
}
"#;

pub const POST_VS: &str = r#"
out vec2 v_uv;
void main() {
  vec2 pos = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
  v_uv = pos * 0.5 + 0.5;
  gl_Position = vec4(pos, 0.0, 1.0);
}
"#;

/// Precomputed 24-tap `const` ring offsets (zero per-fragment `sin`/`cos`).
const POST_HELPERS_CONST24: &str = r#"
uniform sampler2D u_sceneColorTex;
uniform sampler2D u_sceneAuxTex;
in vec2 v_uv;
layout(location = 0) out vec4 fragColor;

const vec2 RING1_OFF[8] = vec2[8](
  vec2( 2.200000,  0.000000), vec2( 1.555635,  1.555635), vec2( 0.000000,  2.200000), vec2(-1.555635,  1.555635),
  vec2(-2.200000,  0.000000), vec2(-1.555635, -1.555635), vec2( 0.000000, -2.200000), vec2( 1.555635, -1.555635)
);
const vec2 RING2_OFF[8] = vec2[8](
  vec2( 5.543277,  2.296101), vec2( 2.296101,  5.543277), vec2(-2.296101,  5.543277), vec2(-5.543277,  2.296101),
  vec2(-5.543277, -2.296101), vec2(-2.296101, -5.543277), vec2( 2.296101, -5.543277), vec2( 5.543277, -2.296101)
);
const vec2 RING3_OFF[8] = vec2[8](
  vec2(12.259819,  2.438629), vec2( 6.944629, 10.393370), vec2(-2.438629, 12.259819), vec2(-10.393370,  6.944629),
  vec2(-12.259819, -2.438629), vec2(-6.944629,-10.393370), vec2( 2.438629,-12.259819), vec2( 10.393370, -6.944629)
);

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.x, p.y, p.x) * 0.1031);
  p3 += vec3(dot(p3, p3.yzx + vec3(33.33)));
  return fract((p3.x + p3.y) * p3.z);
}

vec3 sample_coastal_rings(vec2 uv, vec2 px_dpr) {
  float s1 = 0.0; float s2 = 0.0; float s3 = 0.0;
  for (int i = 0; i < 8; i++) {
    vec4 a1 = textureLod(u_sceneAuxTex, uv + RING1_OFF[i] * px_dpr, 0.0);
    vec4 a2 = textureLod(u_sceneAuxTex, uv + RING2_OFF[i] * px_dpr, 0.0);
    vec4 a3 = textureLod(u_sceneAuxTex, uv + RING3_OFF[i] * px_dpr, 0.0);
    s1 += a1.g * a1.a;
    s2 += a2.g * a2.a;
    s3 += a3.g * a3.a;
  }
  return vec3(s1, s2, s3) * 0.125;
}
"#;

const POST_COASTAL_SHELF_BODY: &str = r#"
void main() {
  vec4 scene = textureLod(u_sceneColorTex, v_uv, 0.0);
  vec4 aux = textureLod(u_sceneAuxTex, v_uv, 0.0);
  vec3 col = scene.rgb;

  if (aux.a > 0.5 && aux.r > 0.5) {
    float ocean_weight = smoothstep(0.5, 0.95, aux.r);
    if (ocean_weight > 0.01) {
      vec2 fb_size = max(vec2(textureSize(u_sceneColorTex, 0)), vec2(1.0));
      vec3 c = sample_coastal_rings(v_uv, max(frame.pixel_ratio, 1.0) / fb_size);
      float outer_band = smoothstep(0.02, 0.36, c.z);
      float mid_band = smoothstep(0.03, 0.38, c.y);
      float inner_band = smoothstep(0.04, 0.42, c.x);
      float field = clamp(c.x * 0.52 + c.y * 0.32 + c.z * 0.16, 0.0, 1.0);
      vec3 ocean_bg = frame.ocean_bg_color.rgb;
      vec3 shelf_col = col;
      shelf_col = mix(shelf_col, mix(ocean_bg, vec3(0.46, 0.63, 0.82), 0.38), outer_band * 0.65);
      shelf_col = mix(shelf_col, mix(ocean_bg, vec3(0.56, 0.73, 0.89), 0.58), mid_band * 0.68);
      shelf_col = mix(shelf_col, mix(ocean_bg, vec3(0.70, 0.84, 0.95), 0.74), inner_band * 0.58);
      shelf_col = mix(shelf_col, vec3(0.78, 0.90, 0.97), smoothstep(0.18, 0.55, field) * 0.25);
      col = mix(col, shelf_col, ocean_weight);
    }
  }
  fragColor = vec4(col, 1.0);
}
"#;

const POST_PARCHMENT_GRAIN_BODY: &str = r#"
void main() {
  vec4 scene = textureLod(u_sceneColorTex, v_uv, 0.0);
  vec4 aux = textureLod(u_sceneAuxTex, v_uv, 0.0);
  vec2 fb_size = max(vec2(textureSize(u_sceneColorTex, 0)), vec2(1.0));
  vec3 col = scene.rgb;

  if (aux.a > 0.5 && aux.r > 0.5) {
    float ocean_weight = smoothstep(0.5, 0.95, aux.r);
    if (ocean_weight > 0.01) {
      vec3 c = sample_coastal_rings(v_uv, max(frame.pixel_ratio, 1.0) / fb_size);
      float coast_field = clamp(c.x * 0.52 + c.y * 0.33 + c.z * 0.15, 0.0, 1.0);
      col = mix(col, vec3(0.898, 0.851, 0.733), smoothstep(0.02, 0.36, coast_field) * 0.48 * ocean_weight);
      float d1 = (coast_field - 0.26) / 0.055;
      float d2 = (coast_field - 0.11) / 0.042;
      float ripple = clamp(exp(-d1 * d1) * 0.62 + exp(-d2 * d2) * 0.44, 0.0, 1.0);
      col = mix(col, vec3(0.545, 0.455, 0.333), ripple * 0.34 * ocean_weight);
    }
  }

  if (aux.a > 0.5) {
    float grain = (hash12(v_uv * fb_size) - 0.5) * frame.grain_strength;
    vec2 centered = v_uv - vec2(0.5);
    float vig = 1.0 - dot(centered, centered) * frame.vignette_strength;
    col = clamp((col + vec3(grain)) * vig, vec3(0.0), vec3(1.0));
  }
  fragColor = vec4(col, 1.0);
}
"#;

pub fn post_coastal_shelf_fs() -> String {
    format!("{POST_HELPERS_CONST24}\n{POST_COASTAL_SHELF_BODY}")
}

pub fn post_parchment_grain_fs() -> String {
    format!("{POST_HELPERS_CONST24}\n{POST_PARCHMENT_GRAIN_BODY}")
}
