// SDF Symbol & Label Shader (`country-labels`, `city-labels`, `city-micro-labels`, etc.)
// Concatenated after `common.wgsl`.
// Vertex stride: 40 bytes (@location(0..3): anchor, offset, uv, sdf_params).
// Bindings (@group(2)): @binding(0) glyph_atlas (R8Unorm), @binding(1) glyph_samp (linear clamp).
// Vertex stage culls hidden zoom/category labels to a degenerate clipped triangle (0 fs_main calls).

override CLEAR_OCEAN_AUX: i32 = -1;

@group(2) @binding(0) var glyph_atlas: texture_2d<f32>;
@group(2) @binding(1) var glyph_samp: sampler;

struct SymbolVsIn {
  @location(0) anchor: vec2<f32>,
  @location(1) offset: vec2<f32>,
  @location(2) uv: vec2<f32>,
  @location(3) sdf_params: vec4<f32>,
};

struct SymbolVsOut {
  @builtin(position) clip_pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) @interpolate(flat) sdf_params: vec4<f32>,
};

fn symbol_is_visible(cat: f32, z: f32) -> bool {
  let is_macro_text = 1.0 - step(4.5, cat);
  let is_realm = step(4.5, cat) * (1.0 - step(5.5, cat));
  let is_province = step(5.5, cat) * (1.0 - step(6.5, cat));
  let is_municipality = step(6.5, cat) * (1.0 - step(7.5, cat));
  let is_burg_icon = step(10.5, cat) * (1.0 - step(14.5, cat));
  let is_ward = step(19.5, cat) * (1.0 - step(20.5, cat));
  let is_landmark = step(20.5, cat) * (1.0 - step(29.5, cat));
  let is_volc_text = step(29.5, cat) * (1.0 - step(31.5, cat));
  let is_volc_icon = step(31.5, cat) * (1.0 - step(39.5, cat));
  let is_rural_text = step(39.5, cat) * (1.0 - step(45.5, cat));
  let is_rural_icon = step(49.5, cat) * (1.0 - step(59.5, cat));
  let is_natural_text = step(59.5, cat) * (1.0 - step(63.5, cat));
  let is_natural_icon = step(69.5, cat) * (1.0 - step(73.5, cat));

  let visible =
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

@vertex
fn vs_main(in: SymbolVsIn) -> SymbolVsOut {
  var out: SymbolVsOut;
  out.uv = in.uv;
  out.sdf_params = in.sdf_params;

  let cat = in.sdf_params.w;
  if (!symbol_is_visible(cat, frame.zoom)) {
    // Collapse hidden labels outside clip volume so rasterizer emits 0 fragments.
    out.clip_pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
    return out;
  }

  let anchor_clip = tile.tile_matrix * vec4<f32>(in.anchor, 0.0, 1.0);
  let is_realm = step(4.5, cat) * (1.0 - step(5.5, cat));
  let is_province = step(5.5, cat) * (1.0 - step(6.5, cat));
  let is_municipality = step(6.5, cat) * (1.0 - step(7.5, cat));
  let is_micro = step(19.5, cat) * (1.0 - step(29.5, cat));
  let is_regional_feature = step(29.5, cat);

  let settlement_scale = mix(1.0, 1.48, smoothstep(4.0, 12.0, frame.zoom));
  let realm_scale = mix(1.0, 1.38, smoothstep(3.5, 8.0, frame.zoom));
  let province_scale = mix(1.0, 1.34, smoothstep(4.0, 10.0, frame.zoom));
  let municipality_scale = mix(1.0, 1.34, smoothstep(5.5, 12.0, frame.zoom));
  let micro_scale = mix(1.0, 1.38, smoothstep(13.5, 18.0, frame.zoom));
  let zoom_scale = mix(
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

  let scaled_offset = in.offset * zoom_scale;
  let ndc_offset = vec2<f32>(
    scaled_offset.x * 2.0 / max(frame.viewport_size.x, 1.0),
    -scaled_offset.y * 2.0 / max(frame.viewport_size.y, 1.0)
  );
  out.clip_pos = vec4<f32>(anchor_clip.xy + ndc_offset * anchor_clip.w, 0.0, anchor_clip.w);
  return out;
}

@fragment
fn fs_main(in: SymbolVsOut) -> MrtOut {
  // Sample SDF and compute screen-space derivative in uniform control flow before any discard.
  let dist = textureSample(glyph_atlas, glyph_samp, in.uv).r;
  let edge_w = clamp(fwidth(dist) * 0.72, 0.015, 0.048);

  let cat = in.sdf_params.w;
  let is_burg_icon = step(10.5, cat) * (1.0 - step(14.5, cat));
  let is_volc_dormant = step(31.5, cat) * (1.0 - step(32.5, cat));
  let is_volc_active = step(32.5, cat) * (1.0 - step(39.5, cat));
  let is_rural_icon = step(49.5, cat) * (1.0 - step(59.5, cat));
  let is_natural_text = step(59.5, cat) * (1.0 - step(63.5, cat));
  let is_natural_icon = step(69.5, cat) * (1.0 - step(73.5, cat));

  let is_analytical_icon = max(
    max(is_burg_icon, is_volc_dormant + is_volc_active),
    max(is_rural_icon, is_natural_icon)
  );
  let fill_edge = mix(0.735, 0.75, is_analytical_icon);
  let text_halo_edge = clamp(0.75 - clamp(in.sdf_params.y * 0.165, 0.18, 0.54), 0.20, 0.58);
  let halo_edge = mix(text_halo_edge, 0.50, is_analytical_icon);
  let fill_alpha = smoothstep(fill_edge - edge_w, fill_edge + edge_w, dist);
  let halo_alpha = smoothstep(halo_edge - edge_w * 1.5, halo_edge + edge_w * 1.3, dist);

  var ink_rgb = tile.color_a.rgb;
  if (is_volc_active > 0.5) {
    ink_rgb = vec3<f32>(0.78, 0.18, 0.12);
  } else if (is_volc_dormant > 0.5) {
    ink_rgb = vec3<f32>(0.32, 0.27, 0.25);
  } else if (is_rural_icon > 0.5) {
    let rc = i32(floor(cat + 0.5));
    if (rc == 50) { ink_rgb = vec3<f32>(0.62, 0.44, 0.12); }
    else if (rc == 51) { ink_rgb = vec3<f32>(0.58, 0.22, 0.34); }
    else if (rc == 52) { ink_rgb = vec3<f32>(0.24, 0.46, 0.20); }
    else if (rc == 53) { ink_rgb = vec3<f32>(0.28, 0.24, 0.22); }
    else { ink_rgb = vec3<f32>(0.62, 0.27, 0.14); }
  } else if (is_natural_icon > 0.5) {
    let nc = i32(floor(cat + 0.5));
    if (nc == 70) { ink_rgb = vec3<f32>(0.36, 0.30, 0.26); }
    else if (nc == 71) { ink_rgb = vec3<f32>(0.18, 0.42, 0.22); }
    else if (nc == 73) { ink_rgb = vec3<f32>(0.08, 0.36, 0.62); }
    else { ink_rgb = vec3<f32>(0.16, 0.42, 0.62); }
  } else if (is_natural_text > 0.5) {
    let nt = i32(floor(cat + 0.5));
    if (nt == 60) { ink_rgb = vec3<f32>(0.30, 0.25, 0.22); }
    else if (nt == 61) { ink_rgb = vec3<f32>(0.15, 0.34, 0.18); }
    else if (nt == 63) { ink_rgb = vec3<f32>(0.11, 0.34, 0.55); }
    else { ink_rgb = vec3<f32>(0.14, 0.36, 0.54); }
  }

  let col = mix(tile.color_b.rgb, ink_rgb, fill_alpha);
  let a = max(halo_alpha * tile.color_b.a, fill_alpha * tile.color_a.a) * tile.tile_coord.w;
  if (a < 0.02) {
    discard;
  }

  let clear_ocean = select(CLEAR_OCEAN_AUX > 0, tile.params1.w > 0.5, CLEAR_OCEAN_AUX < 0);
  var out: MrtOut;
  out.color = vec4<f32>(col, a);
  out.aux = select(vec4<f32>(0.0), vec4<f32>(0.0, 0.0, 0.0, a), clear_ocean);
  return out;
}
