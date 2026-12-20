// Terrain Relief Hillshade Shader (Fantasy Parchment theme) — concatenated after `common.wgsl`.
// Zero vertex buffer: `@builtin(vertex_index)` emits 6-vertex unit quad [0..1] (`draw(6, 1, 0, 0)`).
// Reads `.r` elevation only: compatible with BOTH `r32float` (compute) and `rgba32float` textures.
// Set `USE_MANUAL_BILINEAR = true` (with `unfilterable-float` + `non-filtering` sampler) when
// `float32-filterable` is unavailable on the adapter.

override USE_MANUAL_BILINEAR: bool = false;

@group(1) @binding(1) var terrain_tex: texture_2d<f32>;
@group(1) @binding(2) var terrain_samp: sampler;

struct TerrainVsOut {
  @builtin(position) clip_pos: vec4<f32>,
  @location(0) tex_uv: vec2<f32>,
};

fn unit_quad_pos(vi: u32) -> vec2<f32> {
  switch (vi) {
    case 0u: { return vec2<f32>(0.0, 0.0); }
    case 1u: { return vec2<f32>(1.0, 0.0); }
    case 2u: { return vec2<f32>(0.0, 1.0); }
    case 3u: { return vec2<f32>(0.0, 1.0); }
    case 4u: { return vec2<f32>(1.0, 0.0); }
    default: { return vec2<f32>(1.0, 1.0); }
  }
}

@vertex
fn vs_main(@builtin(vertex_index) vi: u32) -> TerrainVsOut {
  let q = unit_quad_pos(vi);
  let has_dim = tile.extra.x > 0.0 && tile.extra.y > 0.0;
  let tex_dim = select(vec2<f32>(260.0), tile.extra.xy, has_dim);
  var out: TerrainVsOut;
  // 2-texel skirt on every side keeps interior Sobel taps strictly inside [1.0, texDim - 1.0].
  out.tex_uv = (q * max(tex_dim - vec2<f32>(4.0), vec2<f32>(0.0)) + vec2<f32>(2.0)) / max(tex_dim, vec2<f32>(4.0));
  out.clip_pos = tile.tile_matrix * vec4<f32>(q * 4096.0, 0.0, 1.0);
  return out;
}

fn sample_terrain_height(uv: vec2<f32>, tex_dim: vec2<f32>, max_coord: vec2<i32>) -> f32 {
  if (USE_MANUAL_BILINEAR) {
    let pos = uv * tex_dim - vec2<f32>(0.5);
    let p0 = vec2<i32>(floor(pos));
    let f = pos - floor(pos);
    let c00 = clamp(p0, vec2<i32>(0), max_coord);
    let c10 = clamp(p0 + vec2<i32>(1, 0), vec2<i32>(0), max_coord);
    let c01 = clamp(p0 + vec2<i32>(0, 1), vec2<i32>(0), max_coord);
    let c11 = clamp(p0 + vec2<i32>(1, 1), vec2<i32>(0), max_coord);
    let t00 = textureLoad(terrain_tex, c00, 0).r;
    let t10 = textureLoad(terrain_tex, c10, 0).r;
    let t01 = textureLoad(terrain_tex, c01, 0).r;
    let t11 = textureLoad(terrain_tex, c11, 0).r;
    return max(0.0, mix(mix(t00, t10, f.x), mix(t01, t11, f.x), f.y));
  }
  return max(0.0, textureSampleLevel(terrain_tex, terrain_samp, uv, 0.0).r);
}

@fragment
fn fs_main(in: TerrainVsOut) -> MrtOut {
  let dims_u = textureDimensions(terrain_tex, 0);
  let tex_dim = vec2<f32>(dims_u);
  let max_coord = vec2<i32>(dims_u) - vec2<i32>(1);
  let interior = max(tex_dim.x - 4.0, 1.0);

  let tc_px = in.tex_uv * tex_dim;
  let u_l = max(tc_px.x - 1.0, 0.5) / tex_dim.x;
  let u_r = min(tc_px.x + 1.0, tex_dim.x - 0.5) / tex_dim.x;
  let v_t = max(tc_px.y - 1.0, 0.5) / tex_dim.y;
  let v_b = min(tc_px.y + 1.0, tex_dim.y - 0.5) / tex_dim.y;
  let span_x = max((u_r - u_l) * tex_dim.x, 1e-3);
  let span_y = max((v_b - v_t) * tex_dim.y, 1e-3);

  let h_tl = sample_terrain_height(vec2<f32>(u_l, v_t), tex_dim, max_coord);
  let h_t  = sample_terrain_height(vec2<f32>(in.tex_uv.x, v_t), tex_dim, max_coord);
  let h_tr = sample_terrain_height(vec2<f32>(u_r, v_t), tex_dim, max_coord);
  let h_l  = sample_terrain_height(vec2<f32>(u_l, in.tex_uv.y), tex_dim, max_coord);
  let h    = sample_terrain_height(in.tex_uv, tex_dim, max_coord);
  let h_r  = sample_terrain_height(vec2<f32>(u_r, in.tex_uv.y), tex_dim, max_coord);
  let h_bl = sample_terrain_height(vec2<f32>(u_l, v_b), tex_dim, max_coord);
  let h_b  = sample_terrain_height(vec2<f32>(in.tex_uv.x, v_b), tex_dim, max_coord);
  let h_br = sample_terrain_height(vec2<f32>(u_r, v_b), tex_dim, max_coord);

  let sobel_x = ((h_tl + 2.0 * h_l + h_bl) - (h_tr + 2.0 * h_r + h_br)) * (0.125 * interior) * (2.0 / span_x);
  let sobel_y = ((h_tl + 2.0 * h_t + h_tr) - (h_bl + 2.0 * h_b + h_br)) * (0.125 * interior) * (2.0 / span_y);

  let zoom_scale = exp2(tile.tile_coord.z - 4.0);
  let dem_slope = vec2<f32>(sobel_x, sobel_y) * 0.000012 * zoom_scale;

  let normal = normalize(vec3<f32>(dem_slope, 1.0));
  let sun_xy = select(vec2<f32>(-0.65, -0.55), frame.sun_dir, length(frame.sun_dir) > 0.001);
  let l1 = normalize(vec3<f32>(sun_xy, 0.58));
  let l2 = normalize(vec3<f32>(-sun_xy.y, sun_xy.x, 0.72));

  let slope = clamp(1.0 - normal.z, 0.0, 1.0);
  let flat_ref = l1.z * 0.75 + l2.z * 0.25;
  let illum = dot(normal, l1) * 0.75 + dot(normal, l2) * 0.25 - flat_ref;

  let cliff_gate = smoothstep(0.08, 0.35, slope);
  let shadow = clamp(-illum * 1.65 + slope * 0.75, 0.0, 1.0) * max(smoothstep(60.0, 520.0, h), cliff_gate);
  let highlight = clamp(illum * 1.45, 0.0, 1.0) * max(smoothstep(180.0, 950.0, h), cliff_gate) * smoothstep(0.03, 0.22, slope);
  let alpine = smoothstep(2450.0, 3250.0, h) * 0.38;

  let shadow_col = vec3<f32>(0.165, 0.110, 0.065);
  let sun_col = vec3<f32>(1.0, 0.968, 0.882);
  let snow_col = vec3<f32>(0.992, 0.976, 0.935);
  let light_col = mix(sun_col, snow_col, clamp(alpine * 2.4, 0.0, 1.0));

  let shadow_a = shadow * 0.68;
  let light_a = clamp(highlight * 0.46 + alpine * (0.42 + 0.58 * clamp(illum + 0.35, 0.0, 1.0)), 0.0, 0.68);

  let total_a = light_a + shadow_a * (1.0 - light_a);
  let total_rgb = select(
    shadow_col,
    (light_col * light_a + shadow_col * shadow_a * (1.0 - light_a)) / max(total_a, 0.0001),
    total_a > 0.0001
  );

  var out: MrtOut;
  out.color = vec4<f32>(total_rgb, total_a * tile.tile_coord.w);
  out.aux = vec4<f32>(0.0);
  return out;
}
