// Direct Vertex-Pulling City Line Shader (`city-streets`, `city-rail-tracks`, `city-walls`, etc.)
// Concatenated after `common.wgsl`. ZERO vertex buffer, ZERO index buffer, ZERO line-extrusion compute pass!
// Draw with `draw(6, segment_count, 0, first_segment)` or `drawIndirect`.
// Bindings: @group(0) FrameUniforms, @group(1) TileDrawUniforms, @group(2) @binding(0) segments storage buffer.

override ROAD_PASS: i32 = -1;

@group(2) @binding(0) var<storage, read> segments: array<WorldLineSegment>;

struct CityLinePullVsOut {
  @builtin(position) clip_pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) line_metrics: vec2<f32>,
  @location(2) @interpolate(flat) fmeta: vec4<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) vi: u32, @builtin(instance_index) inst: u32) -> CityLinePullVsOut {
  let seg_idx = inst + (vi / 6u);
  let pv = pull_segment_vertex(segments[seg_idx], vi % 6u);
  var out: CityLinePullVsOut;
  if (!pv.valid) {
    out.clip_pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
    return out;
  }

  let px_per_unit = select(
    (512.0 * exp2(frame.zoom - tile.tile_coord.z)) / 4096.0,
    512.0 * exp2(frame.zoom) * tile.extra.w,
    tile.extra.w > 0.0
  );
  let phys_width_px = max(0.05, pv.fmeta.z * px_per_unit);
  let line_kind = i32(floor(pv.fmeta.w + 0.5));
  let z = frame.zoom;

  var desired_width_px = phys_width_px;
  if (line_kind == 0 || line_kind == 6) {
    desired_width_px = max(phys_width_px, mix(2.75, 4.4, smoothstep(7.2, 13.5, z)));
  } else if (line_kind == 1 || line_kind == 4) {
    desired_width_px = max(phys_width_px, mix(1.20, 2.6, smoothstep(7.2, 14.0, z)));
  } else if (line_kind == 2) {
    desired_width_px = max(phys_width_px, mix(0.75, 1.8, smoothstep(7.2, 15.0, z)));
  } else if (line_kind == 3) {
    desired_width_px = max(phys_width_px, mix(3.1, 5.4, smoothstep(7.2, 13.5, z)));
  } else if (line_kind == 7 || line_kind == 25 || line_kind == 41) {
    desired_width_px = max(phys_width_px, 1.4);
  } else if (line_kind >= 10 && line_kind <= 19) {
    desired_width_px = max(phys_width_px, mix(1.5, 3.8, smoothstep(7.8, 13.5, z)));
  } else if (line_kind >= 26 && line_kind <= 33) {
    let t = (line_kind - 26) % 4;
    var street_px = mix(1.20, 2.6, smoothstep(7.2, 14.0, z));
    if (t == 0) { street_px = mix(2.75, 4.4, smoothstep(7.2, 13.5, z)); }
    else if (t == 2) { street_px = mix(0.75, 1.8, smoothstep(7.2, 15.0, z)); }
    desired_width_px = max(phys_width_px, select(street_px, street_px * 1.25 + 3.0, line_kind <= 29));
  } else if (line_kind == 34) {
    desired_width_px = max(phys_width_px, 1.0);
  } else if (line_kind == 35) {
    desired_width_px = max(phys_width_px, 3.6);
  } else if (line_kind == 39) {
    desired_width_px = max(phys_width_px, mix(0.65, 1.5, smoothstep(8.5, 15.0, z)));
  }

  let min_raster_px = 1.15 / max(frame.pixel_ratio, 1.0);
  let geom_width_px = max(desired_width_px, min_raster_px);
  var subpixel_alpha = clamp(desired_width_px / max(geom_width_px, 0.001), 0.0, 1.0);
  if ((line_kind == 42 || line_kind == 43) && frame.px_per_meter > 0.0) {
    subpixel_alpha *= smoothstep(1.9, 2.75, frame.px_per_meter);
  }
  if (subpixel_alpha < 0.01) {
    out.clip_pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
    return out;
  }

  let unit_per_px = 1.0 / max(px_per_unit, 1e-6);
  var offset_pos = pv.pos + pv.extrude * (geom_width_px * 0.5 * unit_per_px);
  if (line_kind >= 26 && line_kind <= 29 && frame.px_per_meter > 0.0) {
    let bridge_end_pad_px = mix(5.5, 0.0, smoothstep(0.45, 1.35, frame.px_per_meter));
    if (bridge_end_pad_px > 0.01) {
      let end_sign = select(1.0, -1.0, pv.uv.x < 0.001);
      offset_pos += pv.dir * (end_sign * bridge_end_pad_px * unit_per_px);
    }
  }

  out.uv = pv.uv;
  out.fmeta = vec4<f32>(pv.fmeta.x, pv.fmeta.y, pv.fmeta.w, subpixel_alpha);
  out.line_metrics = vec2<f32>(pv.uv.x * px_per_unit, geom_width_px * 0.5);
  out.clip_pos = tile.tile_matrix * vec4<f32>(offset_pos, 0.0, 1.0);
  return out;
}

fn street_pass_color(kerb: vec3<f32>, road: vec3<f32>, core: f32, pass_casing: bool, pass_deck: bool) -> vec3<f32> {
  if (pass_casing) { return kerb; }
  if (pass_deck) { return road; }
  return mix(kerb, road, core);
}

fn wall_core_color(line_kind: i32, idx: u32, s_px: f32, half_w: f32) -> vec3<f32> {
  switch (line_kind) {
    case 10: {
      let merlon = 1.0 - smoothstep(0.45, 0.65, fract(s_px / max(8.0, half_w * 2.4)));
      return mix(vec3<f32>(0.62, 0.58, 0.53), vec3<f32>(0.78, 0.74, 0.68), merlon * 0.35);
    }
    case 11: { return vec3<f32>(0.55, 0.53, 0.49); }
    case 12: { return vec3<f32>(0.73, 0.57, 0.41); }
    case 13: { return mix(CITY_PALETTE_LUT[idx].ground * 0.82, vec3<f32>(0.52, 0.47, 0.35), 0.55); }
    case 14: { return vec3<f32>(0.47, 0.33, 0.21); }
    case 15: { return mix(CITY_PALETTE_LUT[idx].roof_a, CITY_PALETTE_LUT[idx].plaza, 0.35); }
    case 16: { return vec3<f32>(0.54, 0.38, 0.19); }
    case 17: { return vec3<f32>(0.28, 0.44, 0.24); }
    default: { return vec3<f32>(0.76, 0.58, 0.28); }
  }
}

@fragment
fn fs_main(in: CityLinePullVsOut) -> MrtOut {
  if (in.fmeta.w < 0.01) { discard; }
  let idx = u32(clamp(i32(floor(in.fmeta.y + 0.5)), 0, 26));
  let line_kind = i32(floor(in.fmeta.z + 0.5));
  let road_pass = select(f32(ROAD_PASS), tile.params0.z, ROAD_PASS < 0);

  let pass_casing = road_pass > 0.5 && road_pass < 1.5;
  let pass_deck = road_pass > 1.5 && road_pass < 2.5;
  let pass_over = road_pass > 2.5 && road_pass < 3.5;
  let rail_pass_ballast = road_pass > 3.5 && road_pass < 4.5;
  let rail_pass_sleepers = road_pass > 4.5 && road_pass < 5.5;
  let rail_pass_rails = road_pass > 5.5;

  if (pass_casing && (line_kind == 3 || line_kind == 7 || line_kind == 25 || line_kind == 35 || line_kind >= 40)) { discard; }
  if (pass_deck && (line_kind == 3 || line_kind == 5 || line_kind == 7 || line_kind == 25 || line_kind == 8 || line_kind == 35 || line_kind >= 40)) { discard; }
  if (pass_over && (line_kind != 3 && line_kind != 7)) { discard; }

  let abs_y = abs(in.uv.y);
  let s_px = in.line_metrics.x;
  let half_w = max(in.line_metrics.y, 1.0);
  let aa_y = clamp(0.65 / half_w, 0.015, 0.22);

  var col = CITY_PALETTE_LUT[idx].plaza;
  var mask = 1.0 - smoothstep(1.0 - aa_y * 1.35, 1.0, abs_y);
  var alpha = 1.0;

  if (line_kind == 7 || line_kind == 25 || line_kind == 41) {
    let rail_dark = vec3<f32>(0.07, 0.09, 0.12);
    let rail_sleeper = mix(rail_dark, vec3<f32>(0.32, 0.29, 0.26), 0.34);
    let rail_light = vec3<f32>(0.98, 0.99, 1.0);
    let d = eval_rail_detail(abs_y, in.line_metrics.y, s_px);
    let tie = select(d.y, 0.0, line_kind == 41);
    let rails = d.z;
    let base_a = mask * in.fmeta.w * tile.tile_coord.w;
    var out_c = vec4<f32>(mix(mix(rail_light, rail_sleeper, tie), rail_dark, rails), 0.98 * base_a);
    if (rail_pass_ballast) { out_c = vec4<f32>(rail_light, 0.98 * base_a); }
    else if (rail_pass_sleepers) { out_c = vec4<f32>(rail_sleeper, 0.92 * tie * base_a); }
    else if (rail_pass_rails) { out_c = vec4<f32>(rail_dark, 0.98 * rails * base_a); }
    if (out_c.a < 0.01) { discard; }
    return MrtOut(out_c, vec4<f32>(0.0));
  }

  if (line_kind == 42 || line_kind == 43) {
    if (line_kind == 42 && (rail_pass_ballast || rail_pass_rails)) { discard; }
    if (line_kind == 43 && (rail_pass_ballast || rail_pass_sleepers)) { discard; }
    let rail_dark = vec3<f32>(0.07, 0.09, 0.12);
    let rail_col = select(rail_dark, mix(rail_dark, vec3<f32>(0.32, 0.29, 0.26), 0.34), line_kind == 42);
    let a = select(0.96, 0.92, line_kind == 42) * mask * in.fmeta.w * tile.tile_coord.w;
    if (a < 0.01) { discard; }
    return MrtOut(vec4<f32>(rail_col, a), vec4<f32>(0.0));
  }

  if (line_kind == 0) {
    let core = 1.0 - smoothstep(0.56 - aa_y, 0.56 + aa_y, abs_y);
    let kerb = vec3<f32>(0.26, 0.13, 0.06);
    var road = vec3<f32>(0.85, 0.53, 0.20);
    let dash_period = max(16.0, half_w * 1.4);
    let center_dash = (1.0 - smoothstep(0.08, 0.15, abs_y)) * step(0.45, fract(s_px / dash_period)) * smoothstep(3.5, 5.0, half_w);
    road = mix(road, kerb, center_dash * 0.22);
    col = street_pass_color(kerb, road, core, pass_casing, pass_deck);
    if (pass_deck) { mask = core; }
  } else if (line_kind == 1) {
    let core = 1.0 - smoothstep(0.62 - aa_y, 0.62 + aa_y, abs_y);
    col = street_pass_color(vec3<f32>(0.36, 0.21, 0.11), vec3<f32>(0.91, 0.72, 0.44), core, pass_casing, pass_deck);
    if (pass_deck) { mask = core; }
  } else if (line_kind == 2) {
    alpha = 0.90;
    let core = 1.0 - smoothstep(0.62 - aa_y, 0.62 + aa_y, abs_y);
    col = street_pass_color(vec3<f32>(0.46, 0.31, 0.19), vec3<f32>(0.90, 0.79, 0.59), core, pass_casing, pass_deck);
    if (pass_deck) { mask = core; }
  } else if (line_kind == 3) {
    let deck = 1.0 - smoothstep(0.56 - aa_y, 0.56 + aa_y, abs_y);
    let parapet = vec3<f32>(0.20, 0.11, 0.06);
    var deck_col = vec3<f32>(0.86, 0.56, 0.23);
    let joint_period = max(14.0, half_w * 1.2);
    let joint_half = max(0.8, joint_period * 0.055);
    let joint = (1.0 - smoothstep(joint_half, joint_half + 0.8, abs(mod_f32(s_px, joint_period) - joint_period * 0.5))) * smoothstep(3.0, 4.5, half_w);
    col = mix(parapet, mix(deck_col, parapet, joint * 0.18), deck);
  } else if (line_kind == 4) {
    alpha = 0.95;
    let core = 1.0 - smoothstep(0.64 - aa_y, 0.64 + aa_y, abs_y);
    col = street_pass_color(CITY_PALETTE_LUT[idx].roof_b * 0.55, CITY_PALETTE_LUT[idx].roof_a, core, pass_casing, pass_deck);
    if (pass_deck) { mask = core; }
  } else if (line_kind == 5) {
    alpha = 0.88;
    if (fract(s_px / max(10.0, half_w * 3.2)) > 0.56) { discard; }
    col = mix(vec3<f32>(0.18, 0.14, 0.12), CITY_PALETTE_LUT[idx].accent, 1.0 - smoothstep(0.60 - aa_y, 0.60 + aa_y, abs_y));
  } else if (line_kind == 6) {
    let core = 1.0 - smoothstep(0.58 - aa_y, 0.58 + aa_y, abs_y);
    col = street_pass_color(vec3<f32>(0.26, 0.13, 0.06), vec3<f32>(0.87, 0.58, 0.26), core, pass_casing, pass_deck);
    if (pass_deck) { mask = core; }
  } else if (line_kind == 24) {
    col = mix(vec3<f32>(0.33, 0.31, 0.29), CITY_PALETTE_LUT[idx].plaza, 0.15);
    alpha = 0.92;
  } else if (line_kind >= 26 && line_kind <= 33) {
    let t = (line_kind - 26) % 4;
    let bridge = line_kind <= 29;
    var kerb = CITY_PALETTE_LUT[idx].roof_b * 0.55;
    var road = CITY_PALETTE_LUT[idx].roof_a;
    if (t == 0) { kerb = vec3<f32>(0.26, 0.13, 0.06); road = vec3<f32>(0.85, 0.53, 0.20); }
    else if (t == 1) { kerb = vec3<f32>(0.36, 0.21, 0.11); road = vec3<f32>(0.91, 0.72, 0.44); }
    else if (t == 2) { kerb = vec3<f32>(0.46, 0.31, 0.19); road = vec3<f32>(0.90, 0.79, 0.59); }
    alpha = select(select(select(1.0, 0.95, t == 3), 0.90, t == 2), 1.0, bridge);
    if (bridge) {
      let y = in.uv.y;
      let aa_b = clamp(0.8 / half_w, 0.02, 0.2);
      if (y < -0.8 - aa_b) { discard; }
      if (y > 0.8) {
        col = vec3<f32>(0.05, 0.05, 0.07);
        alpha *= 0.38 * (1.0 - smoothstep(0.97 - aa_b, 1.0, y));
      } else {
        let road_in = 1.0 - smoothstep(0.42 - aa_b, 0.42 + aa_b, abs_y);
        let coping_in = 1.0 - smoothstep(0.52 - aa_b, 0.52 + aa_b, abs_y);
        col = mix(vec3<f32>(0.14, 0.10, 0.07), mix(vec3<f32>(0.88, 0.85, 0.78), road, road_in), coping_in);
        mask = 1.0 - smoothstep(0.8 - aa_b, 0.8, abs_y);
      }
    } else {
      col = mix(kerb, road, 1.0 - smoothstep(0.62 - aa_y, 0.62 + aa_y, abs_y));
    }
  } else if (line_kind == 34) {
    let px_half_w = in.line_metrics.y;
    let aa_r = clamp(0.6 / max(px_half_w, 0.5), 0.02, 0.4);
    let rail_half = max(0.13, 0.6 / max(px_half_w, 0.5));
    let rail = 1.0 - smoothstep(rail_half - aa_r, rail_half + aa_r, abs(abs_y - 0.53));
    if (rail < 0.01) { discard; }
    col = vec3<f32>(0.07, 0.09, 0.12);
    alpha = rail * 0.95;
    mask = 1.0;
  } else if (line_kind == 35) {
    if (rail_pass_sleepers || rail_pass_rails) { discard; }
    let aa_b = clamp(0.8 / half_w, 0.02, 0.2);
    let deck_in = 1.0 - smoothstep(0.62 - aa_b, 0.62 + aa_b, abs_y);
    let coping_in = 1.0 - smoothstep(0.74 - aa_b, 0.74 + aa_b, abs_y);
    col = mix(vec3<f32>(0.14, 0.10, 0.07), mix(vec3<f32>(0.88, 0.85, 0.78), vec3<f32>(0.62, 0.58, 0.52), deck_in), coping_in);
  } else if (line_kind >= 36 && line_kind <= 38) {
    if (line_kind == 36) { col = mix(CITY_PALETTE_LUT[idx].flora * 0.72, vec3<f32>(0.24, 0.36, 0.20), 0.52); alpha = 0.80; }
    else if (line_kind == 37) { col = vec3<f32>(0.54, 0.51, 0.46); alpha = 0.76; }
    else { col = vec3<f32>(0.48, 0.38, 0.27); alpha = 0.74; }
  } else if (line_kind == 39) {
    if (pass_casing) { discard; }
    let edge_fade = 1.0 - smoothstep(0.62 - aa_y, 0.96, abs_y);
    let rut = 0.08 * smoothstep(0.18, 0.44, abs_y) * (1.0 - smoothstep(0.44, 0.68, abs_y));
    col = mix(vec3<f32>(0.56, 0.45, 0.34), vec3<f32>(0.44, 0.33, 0.23), rut * 3.5);
    alpha = 0.72 * edge_fade;
  } else if (line_kind == 40) {
    if (rail_pass_ballast || rail_pass_sleepers) { discard; }
    col = mix(vec3<f32>(0.08, 0.09, 0.11), vec3<f32>(0.44, 0.16, 0.12), 1.0 - smoothstep(0.48 - aa_y, 0.48 + aa_y, abs_y));
    alpha = 0.98;
  } else if (line_kind == 8) {
    alpha = 0.94;
    col = mix(CITY_PALETTE_LUT[idx].plaza * 0.62, CITY_PALETTE_LUT[idx].water_col, 1.0 - smoothstep(0.70 - aa_y, 0.70 + aa_y, abs_y));
  } else if (line_kind >= 10 && line_kind <= 19) {
    let core = 1.0 - smoothstep(0.68 - aa_y, 0.68 + aa_y, abs_y);
    var edge_ink = vec3<f32>(0.16, 0.14, 0.12);
    var core_col = vec3<f32>(0.56, 0.52, 0.47);
    if (line_kind == 19) {
      let period = max(14.0, half_w * 3.8);
      let phase = fract(s_px / period);
      let gap_roll = fract(sin(floor(s_px / period) * 91.7 + in.fmeta.x * 13.1) * 43758.5453);
      if (phase > 0.72 || (gap_roll > 0.74 && phase > 0.44)) { discard; }
      core_col = mix(vec3<f32>(0.82, 0.79, 0.72), CITY_PALETTE_LUT[idx].flora * 0.70, gap_roll * 0.14);
      edge_ink = vec3<f32>(0.18, 0.17, 0.15);
      alpha = 0.96;
    } else {
      core_col = wall_core_color(line_kind, idx, s_px, half_w);
    }
    col = mix(edge_ink, core_col, core);
  } else if (line_kind == 20) {
    alpha = 0.78;
    col = select(vec3<f32>(0.16, 0.16, 0.20), vec3<f32>(0.20, 0.14, 0.09), frame.theme_mode == 1u);
  } else if (line_kind == 21) {
    alpha = 0.86;
    col = select(vec3<f32>(0.13, 0.13, 0.17), vec3<f32>(0.18, 0.12, 0.08), frame.theme_mode == 1u);
  } else if (line_kind == 22) {
    alpha = 0.65;
    col = select(vec3<f32>(0.24, 0.23, 0.25), vec3<f32>(0.26, 0.19, 0.13), frame.theme_mode == 1u);
  } else {
    alpha = 0.82;
    if (fract(s_px / 8.0) > 0.55) { discard; }
    col = mix(CITY_PALETTE_LUT[idx].accent, vec3<f32>(0.22, 0.18, 0.15), 0.45);
  }

  col = harmonize_city_theme(col, frame.theme_mode);
  let final_alpha = alpha * mask * in.fmeta.w * tile.tile_coord.w;
  if (final_alpha < 0.01) { discard; }

  var out: MrtOut;
  out.color = vec4<f32>(col, final_alpha);
  if (line_kind == 3 || line_kind == 35 || (line_kind >= 26 && line_kind <= 29)) {
    out.aux = vec4<f32>(0.0, 0.0, 0.0, final_alpha);
  } else if (line_kind >= 10 && line_kind <= 19) {
    out.aux = vec4<f32>(0.0, 1.0, 0.0, final_alpha);
  } else {
    out.aux = vec4<f32>(0.0);
  }
  return out;
}
