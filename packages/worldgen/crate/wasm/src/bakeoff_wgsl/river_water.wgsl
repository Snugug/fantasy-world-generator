// River Water & Gravel Bar Shaders (`river-water`, `river-bars`) — concatenated after `common.wgsl`.
// Vertex stride: 24 bytes (@location(0) pos: vec2<f32>, @location(1) meta: vec4<f32>).
// Entry points: `vs_main`, `fs_river_water`, `fs_river_bar`.
// Uniforms:
//   frame.ocean_color, frame.lake_color, frame.salt_lake_color (mouth targets)
//   tile.tile_coord = (x, y, z, layer_opacity)
//   tile.color_a    = water_color (river-water) or gravel_bar_color (river-bars)

struct RiverVsIn {
  @location(0) pos: vec2<f32>,
  @location(1) fmeta: vec4<f32>,
};

struct RiverVsOut {
  @builtin(position) clip_pos: vec4<f32>,
  @location(0) mouth_blend: f32,
  @location(1) @interpolate(flat) mouth_target: f32,
  @location(2) @interpolate(flat) cat: f32,
  @location(3) world_water_pos: vec2<f32>,
};

@vertex
fn vs_main(in: RiverVsIn) -> RiverVsOut {
  let tile_z = tile.tile_coord.z;
  // Continuous z10-referenced world-Mercator coordinates wrapped modulo P = 2^max(0, tileZ - 10)
  // so procedural ripples stay phase-continuous across all tile seams and zoom transitions.
  let wrap_p = exp2(max(0.0, tile_z - 10.0));
  let inv_scale = exp2(10.0 - tile_z);
  var out: RiverVsOut;
  out.cat = in.fmeta.y;
  out.mouth_blend = in.fmeta.z;
  out.mouth_target = in.fmeta.w;
  out.world_water_pos = (mod_vec2(tile.tile_coord.xy, wrap_p) + in.pos / 4096.0) * inv_scale * 4096.0;
  out.clip_pos = tile.tile_matrix * vec4<f32>(in.pos, 0.0, 1.0);
  return out;
}

fn water_octave(p_rad: vec2<f32>, harm_a: f32, harm_b: f32, phase: f32) -> f32 {
  let w1 = sin(p_rad.x * harm_a + sin(p_rad.y * harm_b + phase) * 1.35);
  let w2 = sin(p_rad.y * (harm_a + harm_b) * 0.5 - p_rad.x * harm_b * 0.5 + phase * 1.7);
  return w1 * 0.58 + w2 * 0.42;
}

@fragment
fn fs_river_water(in: RiverVsOut) -> MrtOut {
  // Compute derivatives in uniform control flow before non-uniform shimmer gating.
  let fw = max(length(fwidth(in.world_water_pos)), 1e-4);

  let water_rgb = tile.color_a.rgb;
  let mb = smoothstep(0.0, 1.0, clamp(in.mouth_blend, 0.0, 1.0));
  let target_rgb = resolve_water_target_rgb(water_rgb, in.mouth_target >= 1.5, in.mouth_target >= 0.5);

  var col = mix(water_rgb, target_rgb, mb);

  let shimmer_vis = smoothstep(9.0, 11.8, frame.zoom) * (1.0 - mb * 0.85);
  if (shimmer_vis > 0.01) {
    let p_rad = in.world_water_pos * TWO_PI_OVER_4096;
    let p1 = (4096.0 / 40.0) / fw;
    let p2 = (4096.0 / 128.0) / fw;
    let p3 = (4096.0 / 416.0) / fw;
    let p4 = (4096.0 / 1344.0) / fw;

    let k1 = smoothstep(3.5, 9.0, p1) * (1.0 - smoothstep(60.0, 145.0, p1));
    let k2 = smoothstep(3.5, 9.0, p2) * (1.0 - smoothstep(60.0, 145.0, p2));
    let k3 = smoothstep(3.5, 9.0, p3) * (1.0 - smoothstep(60.0, 145.0, p3));
    let k4 = smoothstep(3.5, 9.0, p4);

    let w_sum = k1 + k2 + k3 + k4;
    if (w_sum > 0.001) {
      var wave = 0.0;
      if (k1 > 0.001) { wave += k1 * water_octave(p_rad, 40.0, 32.0, 0.4); }
      if (k2 > 0.001) { wave += k2 * water_octave(p_rad, 128.0, 96.0, 1.3); }
      if (k3 > 0.001) { wave += k3 * water_octave(p_rad, 416.0, 320.0, 2.5); }
      if (k4 > 0.001) { wave += k4 * water_octave(p_rad, 1344.0, 1024.0, 3.7); }
      col *= 1.0 + (wave / max(w_sum, 1.0)) * 0.045 * shimmer_vis;
    }
  }

  var out: MrtOut;
  out.color = vec4<f32>(col, 1.0);
  // River water is neither open ocean (r = 0) nor dry land (g = 0).
  out.aux = vec4<f32>(0.0, 0.0, 0.0, 1.0);
  return out;
}

@fragment
fn fs_river_bar(in: RiverVsOut) -> MrtOut {
  let fw = max(length(fwidth(in.world_water_pos)), 1e-4);

  var col = tile.color_a.rgb;
  let detail = smoothstep(8.5, 11.5, frame.zoom);
  if (detail > 0.01) {
    let p_rad = in.world_water_pos * TWO_PI_OVER_4096;
    let p_mid = (4096.0 / 320.0) / fw;
    let p_fine = (4096.0 / 1024.0) / fw;
    let w_mid = smoothstep(3.0, 8.0, p_mid) * (1.0 - smoothstep(50.0, 120.0, p_mid));
    let w_fine = smoothstep(3.0, 8.0, p_fine);
    let g_mid = sin(p_rad.x * 320.0 + p_rad.y * 256.0) * cos(p_rad.y * 384.0 - p_rad.x * 192.0);
    let g_fine = sin(p_rad.x * 1024.0 - p_rad.y * 768.0) * cos(p_rad.y * 1152.0 + p_rad.x * 640.0);
    let w_sum = max(w_mid + w_fine, 1.0);
    let grain = (g_mid * w_mid + g_fine * w_fine) / w_sum;
    col *= 1.0 + grain * 0.038 * detail;
  }

  var out: MrtOut;
  out.color = vec4<f32>(col, tile.color_a.a * tile.tile_coord.w);
  out.aux = vec4<f32>(0.0);
  return out;
}
