// City Polygon Shader (`city-ground`, `city-rail-ground`, `city-water`, `city-buildings`)
// Concatenated after `common.wgsl`.
// Vertex stride: 24 bytes (@location(0) pos: vec2<f32>, @location(1) meta: vec4<f32>).
// Uniforms: frame.theme_mode, tile.tile_matrix, tile.tile_coord = (x, y, z, layer_opacity).

struct CityPolyVsIn {
  @location(0) pos: vec2<f32>,
  @location(1) fmeta: vec4<f32>,
};

struct CityPolyVsOut {
  @builtin(position) clip_pos: vec4<f32>,
  @location(0) fmeta: vec4<f32>,
  @location(1) world_pos: vec2<f32>,
};

@vertex
fn vs_main(in: CityPolyVsIn) -> CityPolyVsOut {
  let tile_z = tile.tile_coord.z;
  // Continuous z14-referenced world-Mercator coordinates wrapped modulo P = 2^max(0, tileZ - 14)
  // so procedural city patterns stay zoom-invariant and seamless across tile edges.
  let wrap_p = exp2(max(0.0, tile_z - 14.0));
  let inv_scale = exp2(14.0 - tile_z);
  var out: CityPolyVsOut;
  out.fmeta = in.fmeta;
  out.world_pos = (mod_vec2(tile.tile_coord.xy, wrap_p) + in.pos / 4096.0) * inv_scale * 4096.0;
  out.clip_pos = tile.tile_matrix * vec4<f32>(in.pos, 0.0, 1.0);
  return out;
}

@fragment
fn fs_main(in: CityPolyVsOut) -> MrtOut {
  // Precompute world-space derivatives in uniform control flow before per-role branching.
  let world_fw = fwidth(in.world_pos);
  let furrow_fw = fwidth(in.world_pos.x + in.world_pos.y);
  let paddy_fw = fwidth(in.world_pos.y * 224.0 + in.world_pos.x * 48.0);

  let style_idx = clamp(i32(floor(in.fmeta.y + 0.5)), 0, 26);
  let role = i32(floor(in.fmeta.z + 0.5));
  let tone = floor(mod_f32(in.fmeta.w + 0.01, 10.0));
  let pal = get_city_palette(style_idx);

  let fid_hash = fract(sin(in.fmeta.x * 12.9898 + tone * 78.233) * 43758.5453);
  var col = pal.ground;
  var alpha = 1.0;

  if (role == 0) {
    col = pal.ground;
    alpha = 0.13;
  } else if (role == 1) {
    col = pal.block_col * (0.97 + fid_hash * 0.06);
    alpha = 0.38;
  } else if (role == 2) {
    let p_grid_pos = in.world_pos * 0.1875;
    let p_freq = max(world_fw.x, world_fw.y) * 0.1875;
    let p_grid = smoothstep(0.92, 1.0, max(abs(fract(p_grid_pos.x) - 0.5), abs(fract(p_grid_pos.y) - 0.5)) * 2.0);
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
    let k = 288.0 * TWO_PI_OVER_4096;
    let furrow_phase = (in.world_pos.x + in.world_pos.y) * k;
    let f_freq = furrow_fw * k;
    let furrow = 0.5 + 0.5 * sin(furrow_phase);
    var crop_col = vec3<f32>(0.79, 0.72, 0.44);
    if (tone >= 0.5 && tone < 1.5) { crop_col = mix(pal.flora, vec3<f32>(0.62, 0.75, 0.42), 0.55); }
    else if (tone >= 1.5 && tone < 2.5) { crop_col = mix(pal.ground, vec3<f32>(0.66, 0.55, 0.38), 0.52); }
    else if (tone >= 2.5) { crop_col = vec3<f32>(0.84, 0.77, 0.52); }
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
    let stone_lo = select(vec3<f32>(0.88, 0.88, 0.86), vec3<f32>(0.91, 0.89, 0.84), tone > 0.5);
    let stone = select(stone_lo, vec3<f32>(0.78, 0.74, 0.67), tone > 1.5);
    col = mix(stone, pal.plaza, 0.10);
    if (tone > 2.5) { col = vec3<f32>(0.42, 0.39, 0.35); }
    alpha = 0.97;
  } else if (role >= 10 && role <= 17) {
    if (role == 15) {
      col = mix(pal.plaza, vec3<f32>(0.68, 0.63, 0.55), 0.52);
      alpha = 0.98;
    } else if (role == 11) {
      col = pal.water_col * 0.84;
      alpha = 0.92;
    } else if (role == 14) {
      col = mix(pal.water_col, pal.accent, 0.16);
      alpha = 0.86;
    } else if (role == 16) {
      col = mix(pal.water_col, pal.plaza, 0.18);
      alpha = 0.92;
    } else if (role == 17) {
      col = mix(pal.water_col * 0.85, pal.accent, 0.18);
      alpha = 0.92;
    } else {
      col = pal.water_col;
      alpha = 0.92;
    }
  } else if (role == 20) {
    col = select(vec3<f32>(0.09, 0.09, 0.12), vec3<f32>(0.19, 0.13, 0.09), frame.theme_mode == 1u);
    alpha = clamp(0.18 + clamp(tone, 1.0, 4.0) * 0.035, 0.18, 0.32);
  } else if (role == 21) {
    let t_mix = clamp(tone / 3.0, 0.0, 1.0);
    col = mix(pal.roof_a, pal.roof_b, t_mix) * (0.93 + fid_hash * 0.12);
    alpha = 0.97;
  } else if (role == 22) {
    let t_mix = clamp(tone / 3.0, 0.0, 1.0);
    col = mix(pal.roof_b, pal.accent, 0.32 + t_mix * 0.22);
    alpha = 0.97;
  } else if (role == 23) {
    let t_mix = clamp(tone / 3.0, 0.0, 1.0);
    col = mix(pal.roof_a, pal.accent, 0.44 + t_mix * 0.22);
    alpha = 0.98;
  } else if (role == 30) {
    col = mix(pal.plaza, pal.accent, 0.20);
    alpha = 0.97;
  } else if (role == 31) {
    col = mix(pal.roof_a, pal.accent, 0.42 + (tone / 3.0) * 0.16);
    alpha = 0.98;
  } else if (role == 32) {
    col = mix(pal.accent, vec3<f32>(1.0, 0.96, 0.84), 0.20);
    alpha = 0.99;
  } else if (role == 33) {
    col = mix(pal.plaza, pal.flora, 0.28);
    alpha = 0.94;
  } else if (role == 34) {
    col = mix(pal.water_col, pal.accent, 0.22);
    alpha = 0.94;
  } else if (role == 35) {
    col = mix(pal.accent, pal.roof_a, 0.52);
    alpha = 0.68;
  } else if (role == 40) {
    col = mix(pal.plaza, vec3<f32>(0.42, 0.39, 0.35), 0.46);
    alpha = 0.98;
  } else if (role == 41) {
    col = mix(pal.plaza, vec3<f32>(0.36, 0.34, 0.31), 0.52);
    alpha = 0.98;
  } else if (role == 42) {
    col = mix(pal.accent, vec3<f32>(0.42, 0.36, 0.31), 0.42);
    alpha = 0.98;
  } else if (role == 43) {
    let moss = smoothstep(0.62, 0.96, fract(sin(dot(floor(in.world_pos * 0.25), vec2<f32>(12.9898, 78.233))) * 43758.5453));
    let limestone = vec3<f32>(0.84, 0.81, 0.74);
    let rubble = vec3<f32>(0.71, 0.68, 0.61);
    if (tone < 0.5) {
      col = mix(rubble, pal.flora * 0.82, 0.12 + moss * 0.16);
      alpha = 0.90;
    } else if (tone < 1.5) {
      col = mix(rubble * 0.92, pal.flora * 0.76, 0.25 + moss * 0.14);
      alpha = 0.88;
    } else if (tone < 2.5) {
      col = mix(limestone, pal.flora * 0.70, moss * 0.14);
      alpha = 0.98;
    } else {
      col = mix(limestone * 1.04, vec3<f32>(0.92, 0.89, 0.82), 0.35);
      alpha = 0.99;
    }
  } else if (role == 44) {
    let grass_mottle = fract(sin(dot(floor(in.world_pos * 0.125), vec2<f32>(12.9898, 78.233))) * 43758.5453);
    let meadow = mix(pal.flora, vec3<f32>(0.64, 0.79, 0.46), 0.52);
    col = meadow * (0.94 + (fid_hash * 0.06 + grass_mottle * 0.05));
    alpha = 0.58;
  } else if (role == 45) {
    let g_pos = in.world_pos * 0.25;
    let g_freq = max(world_fw.x, world_fw.y) * 0.25;
    let cell_uv = fract(g_pos) - vec2<f32>(0.5);
    let dot_mask = (1.0 - smoothstep(0.20, 0.34, length(cell_uv))) * (1.0 - smoothstep(0.28, 0.65, g_freq));
    let soil = mix(pal.flora, vec3<f32>(0.68, 0.56, 0.38), 0.36);
    let foliage = mix(pal.flora * 0.74, vec3<f32>(0.42, 0.54, 0.30), 0.35);
    col = mix(soil, foliage, dot_mask * 0.65) * (0.96 + fid_hash * 0.06);
    alpha = 0.64;
  } else if (role == 46) {
    let paddy_phase = (in.world_pos.y * 224.0 + in.world_pos.x * 48.0) * TWO_PI_OVER_4096;
    let p_freq = paddy_fw * TWO_PI_OVER_4096;
    let sheen = 0.5 + 0.5 * sin(paddy_phase);
    let paddy_base = mix(pal.water_col, pal.flora, 0.42 + clamp(tone, 0.0, 3.0) * 0.06);
    col = mix(paddy_base, vec3<f32>(0.76, 0.88, 0.82), sheen * 0.14 * (1.0 - smoothstep(0.30, 0.85, p_freq)));
    alpha = 0.74;
  } else if (role == 47) {
    let k = 272.0 * TWO_PI_OVER_4096;
    let strata_phase = in.world_pos.y * k + tone * 1.4;
    let q_freq = world_fw.y * k;
    let strata = 0.5 + 0.5 * sin(strata_phase);
    let rock_light = vec3<f32>(0.66, 0.62, 0.55);
    let rock_dark = vec3<f32>(0.46, 0.43, 0.39);
    col = mix(rock_light, rock_dark, clamp(tone / 3.0, 0.0, 1.0)) * (0.93 + strata * 0.09 * (1.0 - smoothstep(0.35, 0.90, q_freq)));
    alpha = 0.86;
  } else if (role == 48) {
    let brine_a = vec3<f32>(0.82, 0.90, 0.91);
    let brine_b = vec3<f32>(0.95, 0.96, 0.92);
    col = mix(brine_a, brine_b, clamp(tone / 3.0, 0.0, 1.0)) * (0.97 + fid_hash * 0.04);
    alpha = 0.88;
  } else if (role == 49) {
    col = mix(pal.ground, vec3<f32>(0.56, 0.50, 0.43), 0.42 + clamp(tone, 0.0, 3.0) * 0.07) * (0.96 + fid_hash * 0.06);
    alpha = 0.68;
  }

  col = harmonize_city_theme(col, frame.theme_mode);
  let final_alpha = alpha * tile.tile_coord.w;
  if (final_alpha < 0.01) {
    discard;
  }

  var out: MrtOut;
  out.color = vec4<f32>(col, final_alpha);
  if (role == 15 || (role >= 21 && role <= 43)) {
    out.aux = vec4<f32>(0.0, 1.0, 0.0, final_alpha);
  } else if (role >= 10 && role <= 17) {
    out.aux = vec4<f32>(0.0, 0.0, 0.0, final_alpha);
  } else {
    out.aux = vec4<f32>(0.0);
  }
  return out;
}
