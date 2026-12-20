// Direct Vertex-Pulling Macro Line Shader (`rivers`, `borders`, `routes`, `rails`, `coastlines`, `map-frame`)
// Concatenated after `common.wgsl`. ZERO vertex buffer, ZERO index buffer, ZERO line-extrusion compute pass!
// Draw with `draw(6, segment_count, 0, first_segment)` or `drawIndirect`.
// Bindings: @group(0) FrameUniforms, @group(1) TileDrawUniforms, @group(2) @binding(0) segments storage buffer.

override ROUTE_MODE: i32 = -1;
override ROAD_PASS: i32 = -1;
override BORDER_MODE: i32 = -1;
override TAPER_MODE: i32 = -1;

@group(2) @binding(0) var<storage, read> segments: array<WorldLineSegment>;

struct LinePullVsOut {
  @builtin(position) clip_pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) line_metrics: vec2<f32>,
  @location(2) @interpolate(flat) fmeta: vec4<f32>,
  @location(3) tunnel: vec2<f32>,
  @location(4) aa_band: vec3<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) vi: u32, @builtin(instance_index) inst: u32) -> LinePullVsOut {
  let seg_idx = inst + (vi / 6u);
  let pv = pull_segment_vertex(segments[seg_idx], vi % 6u);
  var out: LinePullVsOut;
  if (!pv.valid) {
    out.clip_pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
    return out;
  }

  let line_width_px = tile.params0.x;
  let route_mode = select(f32(ROUTE_MODE), tile.params0.y, ROUTE_MODE < 0);
  let border_mode = select(f32(BORDER_MODE), tile.params0.w, BORDER_MODE < 0);
  let taper_by_scalar_a = select(f32(TAPER_MODE), tile.params1.x, TAPER_MODE < 0);

  var desired_width_px = max(line_width_px, 0.25);
  var visibility = 1.0;
  let cat = pv.fmeta.y;

  let is_border = border_mode > 0.5;
  let is_rail = (route_mode > 1.5 && route_mode < 2.5) || (route_mode > 0.5 && cat > 4.5 && cat < 5.5);

  if (taper_by_scalar_a > 0.5) {
    let width_meters = max(pv.fmeta.z, 3.0);
    let base_river_px = line_width_px * clamp(0.28 + 0.085 * pow(width_meters, 0.56), 0.35, 5.2);
    desired_width_px = base_river_px * pow(1.36, clamp(frame.zoom - 4.5, -1.5, 3.8));
    if (frame.px_per_meter > 0.0) {
      let phys_river_px = clamp(width_meters * frame.px_per_meter, 1.4, 960.0);
      desired_width_px = mix(desired_width_px, phys_river_px, smoothstep(7.2, 9.8, frame.zoom));
      if ((cat > 1.5 && cat < 2.5) || (cat > 3.5 && cat < 4.5) || cat > 5.5) {
        visibility *= 1.0 - smoothstep(1.8, 3.4, phys_river_px);
      }
    }
  } else if (is_border) {
    if (border_mode > 2.5) {
      desired_width_px = max(line_width_px, 2.5) * pow(1.13, clamp(frame.zoom - 5.5, -0.6, 4.0));
      visibility = smoothstep(4.2, 5.2, frame.zoom);
    } else if (border_mode > 1.5) {
      desired_width_px = max(line_width_px, 3.0) * pow(1.15, clamp(frame.zoom - 4.5, -0.8, 4.5));
    } else {
      let frontier_scale = select(0.85, 1.0, pv.fmeta.z > 1.5);
      desired_width_px = max(line_width_px, 3.0) * frontier_scale * pow(1.18, clamp(frame.zoom - 4.5, -0.8, 5.0));
    }
  } else if (is_rail) {
    let is_passing_loop = pv.fmeta.w > -2.5 && pv.fmeta.w < -1.5;
    let is_single_track = pv.fmeta.w < -2.5 || pv.fmeta.w > 5.5;
    let is_station_through = pv.fmeta.w > -1.5 && pv.fmeta.w < -0.5;
    if (is_passing_loop) {
      desired_width_px = select(1.4, max(2.0 * OPEN_TRACK_HALF_M * frame.px_per_meter, 1.4), frame.px_per_meter > 0.0);
      visibility = select(0.0, station_tracks_shown(frame.px_per_meter), frame.px_per_meter > 0.0);
    } else {
      let rail_low_boost = mix(1.25, 1.0, smoothstep(5.5, 8.2, frame.zoom));
      let base_w = select(max(line_width_px * 0.92, 3.3), max(line_width_px * 0.80, 2.8), is_single_track);
      desired_width_px = base_w * rail_low_boost;
      if (frame.px_per_meter > 0.0) {
        let rail_floor_px = select(
          mix(3.75, 4.0, smoothstep(8.0, 14.5, frame.zoom)),
          mix(2.9, 3.0, smoothstep(8.0, 14.5, frame.zoom)),
          is_single_track
        );
        let phys_track_m = select(2.0 * (OPEN_TRACK_CENTRE_M + OPEN_TRACK_HALF_M), 2.0 * OPEN_TRACK_HALF_M, is_single_track);
        desired_width_px = mix(desired_width_px, max(phys_track_m * frame.px_per_meter, rail_floor_px), smoothstep(7.5, 9.5, frame.zoom));
      }
      if (pv.fmeta.w > 0.5 && pv.fmeta.w < 4.5) { desired_width_px *= 1.8; }
      else if (pv.fmeta.w > 4.5) { desired_width_px *= 1.38; }
      if (is_station_through) { visibility = 1.0 - station_tracks_shown(frame.px_per_meter); }
    }
  } else if (route_mode > 0.5) {
    let cat_width = select(select(select(0.70, 1.12, cat > 1.5), 2.45, cat > 2.5), 0.95, cat > 3.5);
    let route_zoom = select(mix(1.28, 1.0, smoothstep(5.5, 7.8, frame.zoom)), pow(1.14, clamp(frame.zoom - 4.8, -1.1, 4.5)), cat > 3.5);
    desired_width_px = cat_width * max(line_width_px, 0.5) * route_zoom;
    if (cat < 1.5) { visibility = smoothstep(4.1, 5.5, frame.zoom); }
    else if (cat < 2.5) { visibility = smoothstep(2.6, 3.6, frame.zoom); }
    if (cat < 3.5 && frame.px_per_meter > 0.0) {
      let road_meters = select(select(4.0, 7.5, cat > 1.5), 12.0, cat > 2.5);
      let city_floor_px = select(
        select(mix(0.75, 1.8, smoothstep(7.2, 15.0, frame.zoom)), mix(1.20, 2.6, smoothstep(7.2, 14.0, frame.zoom)), cat > 1.5),
        mix(2.75, 4.4, smoothstep(7.2, 13.5, frame.zoom)),
        cat > 2.5
      );
      desired_width_px = mix(desired_width_px, max(road_meters * frame.px_per_meter, city_floor_px), smoothstep(7.0, 8.2, frame.zoom));
    }
    if (cat <= 3.5 && pv.fmeta.w > 2.5 && pv.fmeta.w < 3.5) {
      desired_width_px = max(desired_width_px * 1.18, 3.2);
    }
  }

  let dpr = max(frame.pixel_ratio, 1.0);
  let core_width_px = max(desired_width_px, 1.15 / dpr);
  let subpixel_alpha = clamp(desired_width_px / max(core_width_px, 0.001), 0.0, 1.0) * visibility;
  if (subpixel_alpha < 0.01) {
    out.clip_pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
    return out;
  }

  let aa_pad_px = select(0.0, 1.0 / dpr, !is_border && !is_rail && route_mode < 0.5);
  let geom_width_px = core_width_px + 2.0 * aa_pad_px;
  let px_per_unit = select(
    (512.0 * exp2(frame.zoom - tile.tile_coord.z)) / 4096.0,
    512.0 * exp2(frame.zoom) * tile.extra.w,
    tile.extra.w > 0.0
  );
  var tunnel = vec2<f32>(pv.fmeta.w, pv.fmeta.z * px_per_unit);
  if (is_rail && !(pv.fmeta.w > -2.5 && pv.fmeta.w < -1.5) && (pv.fmeta.w < 0.5 || pv.fmeta.w > 4.5) && frame.px_per_meter > 0.0) {
    tunnel.y = station_tracks_shown(frame.px_per_meter);
  }
  let offset_pos = pv.pos + pv.extrude * (geom_width_px * 0.5 / px_per_unit);

  out.uv = pv.uv;
  out.fmeta = vec4<f32>(pv.fmeta.xy, 0.0, 0.0);
  out.aa_band = vec3<f32>(core_width_px * 0.5, aa_pad_px, subpixel_alpha);
  out.line_metrics = vec2<f32>(pv.uv.x * px_per_unit, geom_width_px * 0.5);
  out.tunnel = tunnel;
  out.clip_pos = tile.tile_matrix * vec4<f32>(offset_pos, 0.0, 1.0);
  return out;
}

@fragment
fn fs_main(in: LinePullVsOut) -> MrtOut {
  if (in.aa_band.z < 0.01) { discard; }

  let route_mode = select(f32(ROUTE_MODE), tile.params0.y, ROUTE_MODE < 0);
  let road_pass = select(f32(ROAD_PASS), tile.params0.z, ROAD_PASS < 0);
  let border_mode = select(f32(BORDER_MODE), tile.params0.w, BORDER_MODE < 0);
  let taper_by_scalar_a = select(f32(TAPER_MODE), tile.params1.x, TAPER_MODE < 0);
  let dash_period = tile.params1.y;
  let protect_coast_aux = tile.params1.z;

  var stroke = tile.color_a;
  let abs_y = abs(in.uv.y);
  let cat = in.fmeta.y;
  let s_px = in.line_metrics.x;
  let half_w = max(in.line_metrics.y, 1.5);
  let aa_y = clamp(0.70 / half_w, 0.003, 0.12);

  let is_border = border_mode > 0.5;
  let is_rail = (route_mode > 1.5 && route_mode < 2.5) || (route_mode > 0.5 && cat > 4.5 && cat < 5.5);

  var aa = 1.0 - smoothstep(0.55, 1.0, abs_y);
  if (in.aa_band.y > 0.001) {
    let aa_half = 0.65 / max(frame.pixel_ratio, 1.0);
    aa = 1.0 - smoothstep(max(0.0, in.aa_band.x - aa_half), in.aa_band.x + aa_half, abs_y * in.line_metrics.y);
  }

  if (is_border) {
    let ev = eval_border_line(border_mode, tile.color_a, tile.color_c, abs_y, s_px, in.line_metrics.y, aa_y);
    if (ev.aa < 0.5) { discard; }
    stroke = ev.stroke;
    aa = 1.0;
  } else if (is_rail && in.tunnel.x > 0.5 && in.tunnel.x < 4.5) {
    if (road_pass > 3.5 && road_pass < 5.5) { discard; }
    let ev = eval_rail_tunnel(stroke, tile.color_c, in.tunnel, abs_y, s_px, aa_y);
    if (ev.aa < 0.02) { discard; }
    stroke = ev.stroke;
    aa = ev.aa;
  } else if (is_rail) {
    let rail_pass_ballast = road_pass > 3.5 && road_pass < 4.5;
    let rail_pass_sleepers = road_pass > 4.5 && road_pass < 5.5;
    let rail_pass_rails = road_pass > 5.5;
    let is_rail_bridge = in.tunnel.x > 4.5;
    let is_passing_loop = in.tunnel.x > -2.5 && in.tunnel.x < -1.5;
    let is_single_open = in.tunnel.x < -2.5 || in.tunnel.x > 5.5;

    let rail_dark = stroke.rgb;
    let rail_sleeper = mix(rail_dark, vec3<f32>(0.32, 0.29, 0.26), 0.34);
    let rail_light = select(vec3<f32>(0.98, 0.99, 1.0), tile.color_c.rgb, tile.color_c.a > 0.001);

    let track_abs_y = select(abs_y, abs_y * 1.38, is_rail_bridge);
    let track_half_w = select(in.line_metrics.y, in.line_metrics.y / 1.38, is_rail_bridge);
    let track_aa_y = clamp(0.70 / max(track_half_w, 1.5), 0.003, 0.12);

    let spine_mask = 1.0 - smoothstep(0.62 - track_aa_y, 0.62 + track_aa_y, track_abs_y);
    let inner_bed = 1.0 - smoothstep(0.22 - track_aa_y, 0.22 + track_aa_y, track_abs_y);
    let twin_rail = (1.0 - inner_bed) * (1.0 - smoothstep(0.48 - track_aa_y, 0.48 + track_aa_y, track_abs_y));
    let tie_dist_px = abs(mod_f32(s_px, 10.5) - 5.25);
    let crosstie = (1.0 - smoothstep(0.70, 1.50, tie_dist_px)) * (1.0 - smoothstep(0.90 - track_aa_y, 0.90 + track_aa_y, track_abs_y));
    let tie_mask = (1.0 - smoothstep(1.30, 2.10, tie_dist_px)) * (1.0 - smoothstep(0.96 - track_aa_y, 0.96 + track_aa_y, track_abs_y));

    var bed_mask = max(spine_mask, tie_mask);
    var tie_val = crosstie;
    var rail_val = twin_rail * spine_mask;
    let two_tracks = in.tunnel.y;

    if (is_passing_loop || is_single_open) {
      var d = eval_rail_detail(track_abs_y, track_half_w, s_px);
      if (is_passing_loop && frame.px_per_meter > 0.0) {
        d.y *= smoothstep(12.0 * frame.px_per_meter, 20.0 * frame.px_per_meter, in.tunnel.y);
      }
      let split1 = select(smoothstep(1.6, 2.6, track_half_w) * step(0.5, two_tracks), 1.0, is_passing_loop);
      bed_mask = mix(bed_mask, d.x, split1);
      tie_val = mix(tie_val, d.y, split1);
      rail_val = mix(rail_val, d.z, split1);
    } else {
      let split_blend = smoothstep(2.15, 3.6, track_half_w) * step(0.5, two_tracks);
      if (split_blend > 0.001) {
        let half_m = OPEN_TRACK_CENTRE_M + OPEN_TRACK_HALF_M;
        let t = abs(track_abs_y * half_m - OPEN_TRACK_CENTRE_M) / OPEN_TRACK_HALF_M;
        let d = eval_rail_detail(t, track_half_w * (OPEN_TRACK_HALF_M / half_m), s_px);
        bed_mask = mix(bed_mask, d.x, split_blend);
        tie_val = mix(tie_val, d.y, split_blend);
        rail_val = mix(rail_val, d.z, split_blend);
      }
    }

    let bridge_track_in = select(1.0, 1.0 - smoothstep(0.73 - aa_y, 0.73 + aa_y, abs_y), is_rail_bridge);
    let bridge_col = mix(vec3<f32>(0.14, 0.10, 0.07), vec3<f32>(0.86, 0.83, 0.76), 1.0 - smoothstep(0.81 - aa_y, 0.81 + aa_y, abs_y));
    let deck_mask = 1.0 - smoothstep(0.95 - aa_y, 1.0, abs_y);
    if (rail_pass_ballast) {
      stroke = vec4<f32>(select(rail_light, mix(bridge_col, rail_light, bridge_track_in * bed_mask), is_rail_bridge), stroke.a);
      aa = select(bed_mask, max(bed_mask * bridge_track_in, deck_mask), is_rail_bridge);
    } else if (rail_pass_sleepers) {
      stroke = vec4<f32>(rail_sleeper, stroke.a);
      aa = tie_val * bridge_track_in * 0.92;
    } else if (rail_pass_rails) {
      stroke = vec4<f32>(rail_dark, stroke.a);
      aa = rail_val * bridge_track_in;
    } else {
      let track_col = mix(mix(rail_light, rail_sleeper, tie_val), rail_dark, rail_val);
      stroke = vec4<f32>(select(track_col, mix(bridge_col, track_col, bridge_track_in), is_rail_bridge), stroke.a);
      aa = select(bed_mask, max(bed_mask * bridge_track_in, deck_mask), is_rail_bridge);
    }
    if (aa < 0.02) { discard; }
  } else if (route_mode > 0.5) {
    let pass_casing = road_pass > 0.5 && road_pass < 1.5;
    let pass_deck = road_pass > 1.5;
    let is_bridge = cat <= 3.5 && in.tunnel.x > 2.5 && in.tunnel.x < 3.5;
    let is_ferry = cat <= 3.5 && in.tunnel.x > 3.5;
    if (cat > 3.5) {
      if (pass_deck) { discard; }
      stroke = select(vec4<f32>(0.88, 0.94, 1.0, 0.62), tile.color_b, tile.color_b.a > 0.001);
      if (fract(s_px / 12.0) > 0.48) { discard; }
    } else if (is_ferry) {
      if (pass_deck) { discard; }
      let ferry_col = select(vec3<f32>(0.92, 0.96, 1.0), mix(tile.color_b.rgb, vec3<f32>(0.96, 0.98, 1.0), 0.35), tile.color_b.a > 0.001);
      if (fract(s_px / 9.5) > 0.54) { discard; }
      stroke = vec4<f32>(ferry_col, 0.88);
    } else if (is_bridge) {
      let casing_mask = 1.0 - smoothstep(0.92 - aa_y, 1.0, abs_y);
      let coping_mask = 1.0 - smoothstep(0.72 - aa_y, 0.72 + aa_y, abs_y);
      let deck_mask = 1.0 - smoothstep(0.54 - aa_y, 0.54 + aa_y, abs_y);
      let parapet = vec3<f32>(0.14, 0.08, 0.05);
      let coping = select(vec3<f32>(0.84, 0.78, 0.68), vec3<f32>(0.92, 0.88, 0.80), cat > 2.5);
      var deck_col = select(vec3<f32>(0.78, 0.65, 0.46), vec3<f32>(0.88, 0.62, 0.30), cat > 2.5);
      let plank_period = max(9.0, half_w * 0.85);
      let plank_half = max(0.75, plank_period * 0.085);
      let plank = (1.0 - smoothstep(plank_half, plank_half + 0.70, abs(mod_f32(s_px, plank_period) - plank_period * 0.5))) * smoothstep(2.0, 3.6, half_w);
      deck_col = mix(deck_col, parapet, plank * 0.24);
      let abutment_tick = (1.0 - smoothstep(2.4, 3.8, s_px)) * (1.0 - deck_mask);
      let pier_period = plank_period * 2.0;
      let pier_half = max(0.9, pier_period * 0.055);
      let pier_notch = (1.0 - smoothstep(pier_half, pier_half + 0.70, abs(mod_f32(s_px, pier_period) - pier_period * 0.5))) * (1.0 - coping_mask);
      var wall_col = mix(parapet, coping, clamp(coping_mask * (1.0 - abutment_tick * 0.85), 0.0, 1.0));
      wall_col = mix(wall_col, parapet * 0.75, pier_notch * 0.5);
      let ev = eval_two_pass_road(wall_col, deck_col, casing_mask, deck_mask, 1.0, pass_casing, pass_deck);
      if (ev.aa < 0.02) { discard; }
      stroke = ev.stroke;
      aa = ev.aa;
    } else if (cat > 2.5) {
      if (dash_period > 0.5 && fract(s_px / (dash_period * 1.8)) > 0.78) { discard; }
      let core_edge = mix(0.48, 0.56, smoothstep(8.0, 12.0, frame.zoom));
      let casing_mask = 1.0 - smoothstep(0.88 - aa_y, 1.0, abs_y);
      let core_mask = 1.0 - smoothstep(core_edge - aa_y, core_edge + aa_y, abs_y);
      let kerb_col = vec3<f32>(0.26, 0.13, 0.06);
      let road_fill = mix(stroke.rgb, vec3<f32>(0.85, 0.53, 0.20), mix(0.72, 1.0, smoothstep(8.0, 12.0, frame.zoom)));
      let ev = eval_two_pass_road(kerb_col, road_fill, casing_mask, core_mask, max(stroke.a, 0.96), pass_casing, pass_deck);
      if (ev.aa < 0.02) { discard; }
      stroke = ev.stroke;
      aa = ev.aa;
    } else if (cat > 1.5) {
      if (pass_deck) { discard; }
      if (fract(s_px / select(11.0, dash_period, dash_period > 0.5)) > 0.60) { discard; }
      stroke.a *= 0.85;
    } else {
      if (pass_deck) { discard; }
      if (fract(s_px / select(6.5, dash_period * 0.75, dash_period > 0.5)) > 0.45) { discard; }
      stroke.a *= 0.66;
    }
  } else if (taper_by_scalar_a > 0.5 && !is_border && route_mode < 0.5) {
    let px_half_w = max(select(in.line_metrics.y, in.aa_band.x, in.aa_band.y > 0.001), 0.70);
    if (in.aa_band.y <= 0.001) {
      aa = 1.0 - smoothstep(1.0 - clamp(1.05 / px_half_w, 0.0025, 0.36), 1.0, abs_y);
    }
    let mouth_blend = smoothstep(0.0, 1.0, clamp(in.tunnel.x, 0.0, 1.0));
    if (mouth_blend > 0.005) {
      let target_rgb = resolve_water_target_rgb(stroke.rgb, cat > 4.5, cat > 2.5);
      stroke = vec4<f32>(mix(stroke.rgb, target_rgb, mouth_blend), stroke.a);
    }
    let flow_vis = smoothstep(7.5, 16.0, px_half_w) * (1.0 - mouth_blend * 0.85);
    if (flow_vis > 0.01) {
      let y_norm = clamp((abs_y * in.line_metrics.y) / max(px_half_w, 0.5), 0.0, 1.0);
      let w1 = sin(s_px * 0.085 + sin(in.uv.y * 5.5) * 1.6) * sin(in.uv.y * 12.0 + s_px * 0.02);
      let w2 = sin(s_px * 0.19 - in.uv.y * 17.0) * 0.5;
      let ripple = clamp((w1 * 0.65 + w2 * 0.35) * (1.0 - smoothstep(0.75, 0.96, y_norm)), -1.0, 1.0);
      stroke = vec4<f32>(stroke.rgb * (1.0 + ripple * 0.042 * flow_vis), stroke.a);
    }
  } else {
    if (protect_coast_aux > 0.5 && cat > 2.5 && tile.color_b.a > 0.01) { stroke = tile.color_b; }
    if (dash_period > 0.5 && fract(s_px / (dash_period * 0.5)) > 0.58) { discard; }
  }

  let alpha = stroke.a * tile.tile_coord.w * aa * in.aa_band.z;
  if (alpha < 0.01) { discard; }

  var out: MrtOut;
  out.color = vec4<f32>(stroke.rgb, alpha);
  let is_river_line = taper_by_scalar_a > 0.5 && !is_border && route_mode < 0.5;
  let is_water_route = route_mode > 0.5 && (cat > 3.5 || (cat <= 3.5 && in.tunnel.x > 2.5));
  if (is_river_line) { out.aux = select(vec4<f32>(0.0), vec4<f32>(0.0, 0.0, 0.0, 1.0), alpha >= 0.5); }
  else if (protect_coast_aux > 0.5) { out.aux = vec4<f32>(0.0, 1.0, 0.0, alpha); }
  else if (is_water_route) { out.aux = vec4<f32>(0.0, 0.0, 0.0, alpha); }
  else { out.aux = vec4<f32>(0.0); }
  return out;
}
