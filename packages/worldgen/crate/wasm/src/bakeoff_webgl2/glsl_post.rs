//! GLSL 300 es SDF symbol shaders (`country-labels`, `city-labels`, `city-micro-labels`) with
//! vertex-stage visibility culling and full-screen post-process shaders (`coastal-shelf`,
//! `parchment-grain`) using precomputed 24-tap `const vec2[8]` unit direction tables.

pub const SYMBOL_VS: &str = r#"
layout(location = 0) in vec2 a_anchor;
layout(location = 1) in vec2 a_offset;
layout(location = 2) in vec2 a_uv;
layout(location = 3) in vec4 a_sdfParams;

out vec2 v_uv;
flat out vec4 v_sdfParams;

bool symbol_is_visible(float cat, float z) {
  float is_macro_text = 1.0 - step(4.5, cat);
  float is_realm = step(4.5, cat) * (1.0 - step(5.5, cat));
  float is_province = step(5.5, cat) * (1.0 - step(6.5, cat));
  float is_municipality = step(6.5, cat) * (1.0 - step(7.5, cat));
  float is_burg_icon = step(10.5, cat) * (1.0 - step(14.5, cat));
  float is_ward = step(19.5, cat) * (1.0 - step(20.5, cat));
  float is_landmark = step(20.5, cat) * (1.0 - step(29.5, cat));
  float is_volc_text = step(29.5, cat) * (1.0 - step(31.5, cat));
  float is_volc_icon = step(31.5, cat) * (1.0 - step(39.5, cat));
  float is_rural_text = step(39.5, cat) * (1.0 - step(45.5, cat));
  float is_rural_icon = step(49.5, cat) * (1.0 - step(59.5, cat));
  float is_natural_text = step(59.5, cat) * (1.0 - step(63.5, cat));
  float is_natural_icon = step(69.5, cat) * (1.0 - step(73.5, cat));

  float visible =
    is_macro_text * (1.0 - step(14.5, z)) +
    is_realm +
    is_province * step(4.8, z) * (1.0 - step(12.5, z)) +
    is_municipality * step(5.8, z) * (1.0 - step(13.5, z)) +
    is_burg_icon * (1.0 - step(11.0, z)) +
    is_ward * step(14.0, z) +
    is_landmark * step(15.0, z) +
    is_volc_text +
    is_volc_icon +
    is_rural_text * step(6.5, z) * (1.0 - step(14.0, z)) +
    is_rural_icon * (1.0 - step(14.0, z)) +
    is_natural_text * step(4.0, z) +
    is_natural_icon;
  return visible >= 0.5;
}

void main() {
  v_uv = a_uv;
  v_sdfParams = a_sdfParams;

  float cat = a_sdfParams.w;
  if (!symbol_is_visible(cat, frame.zoom)) {
    gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
    return;
  }

  vec4 anchor_clip = tile.tile_matrix * vec4(a_anchor, 0.0, 1.0);
  float is_realm = step(4.5, cat) * (1.0 - step(5.5, cat));
  float is_province = step(5.5, cat) * (1.0 - step(6.5, cat));
  float is_municipality = step(6.5, cat) * (1.0 - step(7.5, cat));
  float is_micro = step(19.5, cat) * (1.0 - step(29.5, cat));
  float is_regional_feature = step(29.5, cat);

  float settlement_scale = mix(1.0, 1.48, smoothstep(4.0, 12.0, frame.zoom));
  float realm_scale = mix(1.0, 1.38, smoothstep(3.5, 8.0, frame.zoom));
  float province_scale = mix(1.0, 1.34, smoothstep(4.0, 10.0, frame.zoom));
  float municipality_scale = mix(1.0, 1.34, smoothstep(5.5, 12.0, frame.zoom));
  float micro_scale = mix(1.0, 1.38, smoothstep(13.5, 18.0, frame.zoom));
  float zoom_scale = mix(
    mix(
      mix(
        mix(mix(settlement_scale, realm_scale, is_realm), province_scale, is_province),
        municipality_scale,
        is_municipality
      ),
      micro_scale,
      is_micro
    ),
    settlement_scale,
    is_regional_feature
  );

  vec2 scaled_offset = a_offset * zoom_scale;
  vec2 ndc_offset = vec2(
    scaled_offset.x * 2.0 / max(frame.viewport_size.x, 1.0),
    -scaled_offset.y * 2.0 / max(frame.viewport_size.y, 1.0)
  );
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
  float is_burg_icon = step(10.5, cat) * (1.0 - step(14.5, cat));
  float is_volc_dormant = step(31.5, cat) * (1.0 - step(32.5, cat));
  float is_volc_active = step(32.5, cat) * (1.0 - step(39.5, cat));
  float is_rural_icon = step(49.5, cat) * (1.0 - step(59.5, cat));
  float is_natural_text = step(59.5, cat) * (1.0 - step(63.5, cat));
  float is_natural_icon = step(69.5, cat) * (1.0 - step(73.5, cat));

  float is_analytical_icon = max(
    max(is_burg_icon, is_volc_dormant + is_volc_active),
    max(is_rural_icon, is_natural_icon)
  );
  float fill_edge = mix(0.735, 0.75, is_analytical_icon);
  float text_halo_edge = clamp(0.75 - clamp(v_sdfParams.y * 0.165, 0.18, 0.54), 0.20, 0.58);
  float halo_edge = mix(text_halo_edge, 0.50, is_analytical_icon);
  float fill_alpha = smoothstep(fill_edge - edge_w, fill_edge + edge_w, dist);
  float halo_alpha = smoothstep(halo_edge - edge_w * 1.5, halo_edge + edge_w * 1.3, dist);

  vec3 ink_rgb = tile.color_a.rgb;
  if (is_volc_active > 0.5) {
    ink_rgb = vec3(0.78, 0.18, 0.12);
  } else if (is_volc_dormant > 0.5) {
    ink_rgb = vec3(0.32, 0.27, 0.25);
  } else if (is_rural_icon > 0.5) {
    int rc = int(floor(cat + 0.5));
    if (rc == 50) ink_rgb = vec3(0.62, 0.44, 0.12);
    else if (rc == 51) ink_rgb = vec3(0.58, 0.22, 0.34);
    else if (rc == 52) ink_rgb = vec3(0.24, 0.46, 0.20);
    else if (rc == 53) ink_rgb = vec3(0.28, 0.24, 0.22);
    else ink_rgb = vec3(0.62, 0.27, 0.14);
  } else if (is_natural_icon > 0.5) {
    int nc = int(floor(cat + 0.5));
    if (nc == 70) ink_rgb = vec3(0.36, 0.30, 0.26);
    else if (nc == 71) ink_rgb = vec3(0.18, 0.42, 0.22);
    else if (nc == 73) ink_rgb = vec3(0.08, 0.36, 0.62);
    else ink_rgb = vec3(0.16, 0.42, 0.62);
  } else if (is_natural_text > 0.5) {
    int nt = int(floor(cat + 0.5));
    if (nt == 60) ink_rgb = vec3(0.30, 0.25, 0.22);
    else if (nt == 61) ink_rgb = vec3(0.15, 0.34, 0.18);
    else if (nt == 63) ink_rgb = vec3(0.11, 0.34, 0.55);
    else ink_rgb = vec3(0.14, 0.36, 0.54);
  }

  vec3 col = mix(tile.color_b.rgb, ink_rgb, fill_alpha);
  float a = max(halo_alpha * tile.color_b.a, fill_alpha * tile.color_a.a) * tile.tile_coord.w;
  if (a < 0.02) discard;

  outColor = vec4(col, a);
  outAux = tile.params1.w > 0.5 ? vec4(0.0, 0.0, 0.0, a) : vec4(0.0);
}
"#;

/// Full-screen triangle with native WebGL2 bottom-up FBO UVs (`(0,0)` bottom-left to `(1,1)` top-right).
pub const POST_VS: &str = r#"
out vec2 v_uv;

void main() {
  vec2 pos = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
  v_uv = pos * 0.5 + 0.5;
  gl_Position = vec4(pos, 0.0, 1.0);
}
"#;

const POST_HELPERS: &str = r#"
uniform sampler2D u_sceneColorTex;
uniform sampler2D u_sceneAuxTex;
in vec2 v_uv;
layout(location = 0) out vec4 fragColor;

const vec2 RING0_DIRS[8] = vec2[8](
  vec2( 1.00000000,  0.00000000), vec2( 0.70710678,  0.70710678),
  vec2( 0.00000000,  1.00000000), vec2(-0.70710678,  0.70710678),
  vec2(-1.00000000,  0.00000000), vec2(-0.70710678, -0.70710678),
  vec2( 0.00000000, -1.00000000), vec2( 0.70710678, -0.70710678)
);
const vec2 RING1_DIRS[8] = vec2[8](
  vec2( 0.92387953,  0.38268343), vec2( 0.38268343,  0.92387953),
  vec2(-0.38268343,  0.92387953), vec2(-0.92387953,  0.38268343),
  vec2(-0.92387953, -0.38268343), vec2(-0.38268343, -0.92387953),
  vec2( 0.38268343, -0.92387953), vec2( 0.92387953, -0.38268343)
);
const vec2 RING2_DIRS[8] = vec2[8](
  vec2( 0.98078528,  0.19509032), vec2( 0.55557023,  0.83146961),
  vec2(-0.19509032,  0.98078528), vec2(-0.83146961,  0.55557023),
  vec2(-0.98078528, -0.19509032), vec2(-0.55557023, -0.83146961),
  vec2( 0.19509032, -0.98078528), vec2( 0.83146961, -0.55557023)
);

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.x, p.y, p.x) * 0.1031);
  p3 += vec3(dot(p3, p3.yzx + vec3(33.33)));
  return fract((p3.x + p3.y) * p3.z);
}

float land_tap(vec2 uv) {
  vec4 s = textureLod(u_sceneAuxTex, uv, 0.0);
  return s.g * s.a;
}

vec3 sample_land_rings(vec2 uv, vec2 px, float dpr) {
  vec2 r1 = px * (2.2 * dpr);
  vec2 r2 = px * (6.0 * dpr);
  vec2 r3 = px * (12.5 * dpr);
  float c1 = 0.0;
  float c2 = 0.0;
  float c3 = 0.0;
  for (int i = 0; i < 8; i++) {
    c1 += land_tap(uv + RING0_DIRS[i] * r1);
    c2 += land_tap(uv + RING1_DIRS[i] * r2);
    c3 += land_tap(uv + RING2_DIRS[i] * r3);
  }
  return vec3(c1, c2, c3) * 0.125;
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
      float dpr = max(frame.pixel_ratio, 1.0);
      vec2 fb_size = max(vec2(textureSize(u_sceneColorTex, 0)), vec2(1.0));
      vec3 rings = sample_land_rings(v_uv, vec2(1.0) / fb_size, dpr);

      float outer_band = smoothstep(0.02, 0.36, rings.z);
      float mid_band = smoothstep(0.03, 0.38, rings.y);
      float inner_band = smoothstep(0.04, 0.42, rings.x);
      float field = clamp(rings.x * 0.52 + rings.y * 0.32 + rings.z * 0.16, 0.0, 1.0);

      vec3 ocean_bg = frame.ocean_bg_color.rgb;
      vec3 outer_col = mix(ocean_bg, vec3(0.46, 0.63, 0.82), 0.38);
      vec3 mid_col = mix(ocean_bg, vec3(0.56, 0.73, 0.89), 0.58);
      vec3 inner_col = mix(ocean_bg, vec3(0.70, 0.84, 0.95), 0.74);

      vec3 shelf_col = col;
      shelf_col = mix(shelf_col, outer_col, outer_band * 0.65);
      shelf_col = mix(shelf_col, mid_col, mid_band * 0.68);
      shelf_col = mix(shelf_col, inner_col, inner_band * 0.58);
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
      float dpr = max(frame.pixel_ratio, 1.0);
      vec3 rings = sample_land_rings(v_uv, vec2(1.0) / fb_size, dpr);

      float coast_field = clamp(rings.x * 0.52 + rings.y * 0.33 + rings.z * 0.15, 0.0, 1.0);
      vec3 shallows = vec3(0.898, 0.851, 0.733);
      vec3 wave_ink = vec3(0.545, 0.455, 0.333);

      col = mix(col, shallows, smoothstep(0.02, 0.36, coast_field) * 0.48 * ocean_weight);
      float d1 = (coast_field - 0.26) / 0.055;
      float d2 = (coast_field - 0.11) / 0.042;
      float ripple = clamp(exp(-d1 * d1) * 0.62 + exp(-d2 * d2) * 0.44, 0.0, 1.0);
      col = mix(col, wave_ink, ripple * 0.34 * ocean_weight);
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
    format!("{POST_HELPERS}\n{POST_COASTAL_SHELF_BODY}")
}

pub fn post_parchment_grain_fs() -> String {
    format!("{POST_HELPERS}\n{POST_PARCHMENT_GRAIN_BODY}")
}
