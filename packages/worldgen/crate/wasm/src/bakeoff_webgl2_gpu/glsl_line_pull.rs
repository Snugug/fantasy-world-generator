//! GLSL 300 es instanced direct vertex-pulling macro line shader (`rivers`, `borders`, `routes`,
//! `rails`, `coastlines`, `map-frame`), streaming 64 B/seg `WorldLineSegment` records via 4× `vec4`
//! `vertexAttribDivisor(..., 1)` attributes and `drawArraysInstanced(TRIANGLES, 0, 6, seg_count)`.

pub const LINE_PULL_VS: &str = r#"
layout(location = 0) in vec4 a_p01;
layout(location = 1) in vec4 a_dist_meta;
layout(location = 2) in vec4 a_scalars_prev;
layout(location = 3) in vec4 a_next_flags;

out vec2 v_uv;
out vec2 v_lineMetrics;
flat out vec4 v_fmeta;
out vec2 v_tunnel;
out vec3 v_aaBand;

void main() {
  PulledLineVert pv = pull_segment_vertex(a_p01, a_dist_meta, a_scalars_prev, a_next_flags, gl_VertexID);
  if (!pv.valid) {
    gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
    v_aaBand = vec3(0.0);
    return;
  }

  float line_width_px = tile.params0.x;
  float route_mode = tile.params0.y;
  float border_mode = tile.params0.w;
  float taper_by_scalar_a = tile.params1.x;

  float desired_width_px = max(line_width_px, 0.25);
  float visibility = 1.0;
  float cat = pv.fmeta.y;

  bool is_border = border_mode > 0.5;
  bool is_rail = (route_mode > 1.5 && route_mode < 2.5) || (route_mode > 0.5 && cat > 4.5 && cat < 5.5);

  if (taper_by_scalar_a > 0.5) {
    float width_meters = max(pv.fmeta.z, 3.0);
    float base_river_px = line_width_px * clamp(0.28 + 0.085 * pow(width_meters, 0.56), 0.35, 5.2);
    desired_width_px = base_river_px * pow(1.36, clamp(frame.zoom - 4.5, -1.5, 3.8));
    if (frame.px_per_meter > 0.0) {
      float phys_river_px = clamp(width_meters * frame.px_per_meter, 1.4, 960.0);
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
      float frontier_scale = pv.fmeta.z > 1.5 ? 1.0 : 0.85;
      desired_width_px = max(line_width_px, 3.0) * frontier_scale * pow(1.18, clamp(frame.zoom - 4.5, -0.8, 5.0));
    }
  } else if (is_rail) {
    bool is_passing_loop = pv.fmeta.w > -2.5 && pv.fmeta.w < -1.5;
    bool is_single_track = pv.fmeta.w < -2.5 || pv.fmeta.w > 5.5;
    bool is_station_through = pv.fmeta.w > -1.5 && pv.fmeta.w < -0.5;
    if (is_passing_loop) {
      desired_width_px = frame.px_per_meter > 0.0 ? max(2.0 * OPEN_TRACK_HALF_M * frame.px_per_meter, 1.4) : 1.4;
      visibility = frame.px_per_meter > 0.0 ? station_tracks_shown(frame.px_per_meter) : 0.0;
    } else {
      float rail_low_boost = mix(1.25, 1.0, smoothstep(5.5, 8.2, frame.zoom));
      float base_w = is_single_track ? max(line_width_px * 0.80, 2.8) : max(line_width_px * 0.92, 3.3);
      desired_width_px = base_w * rail_low_boost;
      if (frame.px_per_meter > 0.0) {
        float rail_floor_px = is_single_track
          ? mix(2.9, 3.0, smoothstep(8.0, 14.5, frame.zoom))
          : mix(3.75, 4.0, smoothstep(8.0, 14.5, frame.zoom));
        float phys_track_m = is_single_track
          ? 2.0 * OPEN_TRACK_HALF_M
          : 2.0 * (OPEN_TRACK_CENTRE_M + OPEN_TRACK_HALF_M);
        desired_width_px = mix(desired_width_px, max(phys_track_m * frame.px_per_meter, rail_floor_px), smoothstep(7.5, 9.5, frame.zoom));
      }
      if (pv.fmeta.w > 0.5 && pv.fmeta.w < 4.5) desired_width_px *= 1.8;
      else if (pv.fmeta.w > 4.5) desired_width_px *= 1.38;
      if (is_station_through) visibility = 1.0 - station_tracks_shown(frame.px_per_meter);
    }
  } else if (route_mode > 0.5) {
    float cat_width = cat > 3.5 ? 0.95 : (cat > 2.5 ? 2.45 : (cat > 1.5 ? 1.12 : 0.70));
    float route_zoom = cat > 3.5
      ? pow(1.14, clamp(frame.zoom - 4.8, -1.1, 4.5))
      : mix(1.28, 1.0, smoothstep(5.5, 7.8, frame.zoom));
    desired_width_px = cat_width * max(line_width_px, 0.5) * route_zoom;
    if (cat < 1.5) visibility = smoothstep(4.1, 5.5, frame.zoom);
    else if (cat < 2.5) visibility = smoothstep(2.6, 3.6, frame.zoom);
    if (cat < 3.5 && frame.px_per_meter > 0.0) {
      float road_meters = cat > 2.5 ? 12.0 : (cat > 1.5 ? 7.5 : 4.0);
      float city_floor_px = cat > 2.5
        ? mix(2.75, 4.4, smoothstep(7.2, 13.5, frame.zoom))
        : (cat > 1.5 ? mix(1.20, 2.6, smoothstep(7.2, 14.0, frame.zoom))
                     : mix(0.75, 1.8, smoothstep(7.2, 15.0, frame.zoom)));
      desired_width_px = mix(desired_width_px, max(road_meters * frame.px_per_meter, city_floor_px), smoothstep(7.0, 8.2, frame.zoom));
    }
    if (cat <= 3.5 && pv.fmeta.w > 2.5 && pv.fmeta.w < 3.5) {
      desired_width_px = max(desired_width_px * 1.18, 3.2);
    }
  }

  float dpr = max(frame.pixel_ratio, 1.0);
  float core_width_px = max(desired_width_px, 1.15 / dpr);
  float subpixel_alpha = clamp(desired_width_px / max(core_width_px, 0.001), 0.0, 1.0) * visibility;
  if (subpixel_alpha < 0.01) {
    gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
    v_aaBand = vec3(0.0);
    return;
  }

  float aa_pad_px = (!is_border && !is_rail && route_mode < 0.5) ? (1.0 / dpr) : 0.0;
  float geom_width_px = core_width_px + 2.0 * aa_pad_px;
  float px_per_unit = tile.extra.w > 0.0
    ? (512.0 * exp2(frame.zoom) * tile.extra.w)
    : ((512.0 * exp2(frame.zoom - tile.tile_coord.z)) / 4096.0);
  vec2 tunnel = vec2(pv.fmeta.w, pv.fmeta.z * px_per_unit);
  if (is_rail && !(pv.fmeta.w > -2.5 && pv.fmeta.w < -1.5) && (pv.fmeta.w < 0.5 || pv.fmeta.w > 4.5) && frame.px_per_meter > 0.0) {
    tunnel.y = station_tracks_shown(frame.px_per_meter);
  }
  vec2 offset_pos = pv.pos + pv.extrude * (geom_width_px * 0.5 / max(px_per_unit, 1e-6));

  v_uv = pv.uv;
  v_fmeta = vec4(pv.fmeta.xy, 0.0, 0.0);
  v_aaBand = vec3(core_width_px * 0.5, aa_pad_px, subpixel_alpha);
  v_lineMetrics = vec2(pv.uv.x * px_per_unit, geom_width_px * 0.5);
  v_tunnel = tunnel;
  gl_Position = tile.tile_matrix * vec4(offset_pos, 0.0, 1.0);
}
"#;

pub const LINE_PULL_FS: &str = r#"
uniform int u_overrideCount;
uniform vec4 u_overrideBoxes[8];

in vec2 v_uv;
in vec2 v_lineMetrics;
flat in vec4 v_fmeta;
in vec2 v_tunnel;
in vec3 v_aaBand;
layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outAux;

void main() {
  if (v_aaBand.z < 0.01) discard;
  if (u_overrideCount > 0) {
    for (int i = 0; i < 8; i++) {
      if (i >= u_overrideCount) break;
      vec4 b = u_overrideBoxes[i];
      if (gl_FragCoord.x >= b.x && gl_FragCoord.x <= b.z && gl_FragCoord.y >= b.y && gl_FragCoord.y <= b.w) {
        discard;
      }
    }
  }

  float route_mode = tile.params0.y;
  float road_pass = tile.params0.z;
  float border_mode = tile.params0.w;
  float taper_by_scalar_a = tile.params1.x;
  float dash_period = tile.params1.y;
  float protect_coast_aux = tile.params1.z;

  vec4 stroke = tile.color_a;
  float abs_y = abs(v_uv.y);
  float cat = v_fmeta.y;
  float s_px = v_lineMetrics.x;
  float half_w = max(v_lineMetrics.y, 1.5);
  float aa_y = clamp(0.70 / half_w, 0.003, 0.12);

  bool is_border = border_mode > 0.5;
  bool is_rail = (route_mode > 1.5 && route_mode < 2.5) || (route_mode > 0.5 && cat > 4.5 && cat < 5.5);

  float aa = 1.0 - smoothstep(0.55, 1.0, abs_y);
  if (v_aaBand.y > 0.001) {
    float aa_half = 0.65 / max(frame.pixel_ratio, 1.0);
    aa = 1.0 - smoothstep(max(0.0, v_aaBand.x - aa_half), v_aaBand.x + aa_half, abs_y * v_lineMetrics.y);
  }

  if (is_border) {
    LineEval ev = eval_border_line(border_mode, tile.color_a, tile.color_c, abs_y, s_px, v_lineMetrics.y, aa_y);
    if (ev.aa < 0.5) discard;
    stroke = ev.stroke;
    aa = 1.0;
  } else if (is_rail && v_tunnel.x > 0.5 && v_tunnel.x < 4.5) {
    if (road_pass > 3.5 && road_pass < 5.5) discard;
    LineEval ev = eval_rail_tunnel(stroke, tile.color_c, v_tunnel, abs_y, s_px, aa_y);
    if (ev.aa < 0.02) discard;
    stroke = ev.stroke;
    aa = ev.aa;
  } else if (is_rail) {
    bool rail_pass_ballast = road_pass > 3.5 && road_pass < 4.5;
    bool rail_pass_sleepers = road_pass > 4.5 && road_pass < 5.5;
    bool rail_pass_rails = road_pass > 5.5;
    bool is_rail_bridge = v_tunnel.x > 4.5;
    bool is_passing_loop = v_tunnel.x > -2.5 && v_tunnel.x < -1.5;
    bool is_single_open = v_tunnel.x < -2.5 || v_tunnel.x > 5.5;

    vec3 rail_dark = stroke.rgb;
    vec3 rail_sleeper = mix(rail_dark, vec3(0.32, 0.29, 0.26), 0.34);
    vec3 rail_light = tile.color_c.a > 0.001 ? tile.color_c.rgb : vec3(0.98, 0.99, 1.0);
    float track_abs_y = is_rail_bridge ? (abs_y * 1.38) : abs_y;
    float track_half_w = is_rail_bridge ? (v_lineMetrics.y / 1.38) : v_lineMetrics.y;
    float track_aa_y = clamp(0.70 / max(track_half_w, 1.5), 0.003, 0.12);

    float spine_mask = 1.0 - smoothstep(0.62 - track_aa_y, 0.62 + track_aa_y, track_abs_y);
    float inner_bed = 1.0 - smoothstep(0.22 - track_aa_y, 0.22 + track_aa_y, track_abs_y);
    float twin_rail = (1.0 - inner_bed) * (1.0 - smoothstep(0.48 - track_aa_y, 0.48 + track_aa_y, track_abs_y));
    float tie_dist_px = abs(mod(s_px, 10.5) - 5.25);
    float crosstie = (1.0 - smoothstep(0.70, 1.50, tie_dist_px)) * (1.0 - smoothstep(0.90 - track_aa_y, 0.90 + track_aa_y, track_abs_y));
    float tie_mask = (1.0 - smoothstep(1.30, 2.10, tie_dist_px)) * (1.0 - smoothstep(0.96 - track_aa_y, 0.96 + track_aa_y, track_abs_y));
    float bed_mask = max(spine_mask, tie_mask);
    float tie_val = crosstie;
    float rail_val = twin_rail * spine_mask;
    float two_tracks = v_tunnel.y;

    if (is_passing_loop || is_single_open) {
      vec3 d = eval_rail_detail(track_abs_y, track_half_w, s_px);
      if (is_passing_loop && frame.px_per_meter > 0.0) {
        d.y *= smoothstep(12.0 * frame.px_per_meter, 20.0 * frame.px_per_meter, v_tunnel.y);
      }
      float split1 = is_passing_loop ? 1.0 : (smoothstep(1.6, 2.6, track_half_w) * step(0.5, two_tracks));
      bed_mask = mix(bed_mask, d.x, split1);
      tie_val = mix(tie_val, d.y, split1);
      rail_val = mix(rail_val, d.z, split1);
    } else {
      float split_blend = smoothstep(2.15, 3.6, track_half_w) * step(0.5, two_tracks);
      if (split_blend > 0.001) {
        float half_m = OPEN_TRACK_CENTRE_M + OPEN_TRACK_HALF_M;
        float t = abs(track_abs_y * half_m - OPEN_TRACK_CENTRE_M) / OPEN_TRACK_HALF_M;
        vec3 d = eval_rail_detail(t, track_half_w * (OPEN_TRACK_HALF_M / half_m), s_px);
        bed_mask = mix(bed_mask, d.x, split_blend);
        tie_val = mix(tie_val, d.y, split_blend);
        rail_val = mix(rail_val, d.z, split_blend);
      }
    }

    float bridge_track_in = is_rail_bridge ? (1.0 - smoothstep(0.73 - aa_y, 0.73 + aa_y, abs_y)) : 1.0;
    vec3 bridge_col = mix(vec3(0.14, 0.10, 0.07), vec3(0.86, 0.83, 0.76), 1.0 - smoothstep(0.81 - aa_y, 0.81 + aa_y, abs_y));
    float deck_mask = 1.0 - smoothstep(0.95 - aa_y, 1.0, abs_y);
    if (rail_pass_ballast) {
      stroke = vec4(is_rail_bridge ? mix(bridge_col, rail_light, bridge_track_in * bed_mask) : rail_light, stroke.a);
      aa = is_rail_bridge ? max(bed_mask * bridge_track_in, deck_mask) : bed_mask;
    } else if (rail_pass_sleepers) {
      stroke = vec4(rail_sleeper, stroke.a);
      aa = tie_val * bridge_track_in * 0.92;
    } else if (rail_pass_rails) {
      stroke = vec4(rail_dark, stroke.a);
      aa = rail_val * bridge_track_in;
    } else {
      vec3 track_col = mix(mix(rail_light, rail_sleeper, tie_val), rail_dark, rail_val);
      stroke = vec4(is_rail_bridge ? mix(bridge_col, track_col, bridge_track_in) : track_col, stroke.a);
      aa = is_rail_bridge ? max(bed_mask * bridge_track_in, deck_mask) : bed_mask;
    }
    if (aa < 0.02) discard;
  } else if (route_mode > 0.5) {
    bool pass_casing = road_pass > 0.5 && road_pass < 1.5;
    bool pass_deck = road_pass > 1.5;
    bool is_bridge = cat <= 3.5 && v_tunnel.x > 2.5 && v_tunnel.x < 3.5;
    bool is_ferry = cat <= 3.5 && v_tunnel.x > 3.5;
    if (cat > 3.5) {
      if (pass_deck) discard;
      stroke = tile.color_b.a > 0.001 ? tile.color_b : vec4(0.88, 0.94, 1.0, 0.62);
      if (fract(s_px / 12.0) > 0.48) discard;
    } else if (is_ferry) {
      if (pass_deck) discard;
      vec3 ferry_col = tile.color_b.a > 0.001
        ? mix(tile.color_b.rgb, vec3(0.96, 0.98, 1.0), 0.35)
        : vec3(0.92, 0.96, 1.0);
      if (fract(s_px / 9.5) > 0.54) discard;
      stroke = vec4(ferry_col, 0.88);
    } else if (is_bridge) {
      float casing_mask = 1.0 - smoothstep(0.92 - aa_y, 1.0, abs_y);
      float coping_mask = 1.0 - smoothstep(0.72 - aa_y, 0.72 + aa_y, abs_y);
      float deck_mask = 1.0 - smoothstep(0.54 - aa_y, 0.54 + aa_y, abs_y);
      vec3 parapet = vec3(0.14, 0.08, 0.05);
      vec3 coping = cat > 2.5 ? vec3(0.92, 0.88, 0.80) : vec3(0.84, 0.78, 0.68);
      vec3 deck_col = cat > 2.5 ? vec3(0.88, 0.62, 0.30) : vec3(0.78, 0.65, 0.46);
      float plank_period = max(9.0, half_w * 0.85);
      float plank_half = max(0.75, plank_period * 0.085);
      float plank = (1.0 - smoothstep(plank_half, plank_half + 0.70, abs(mod(s_px, plank_period) - plank_period * 0.5))) * smoothstep(2.0, 3.6, half_w);
      deck_col = mix(deck_col, parapet, plank * 0.24);
      float abutment_tick = (1.0 - smoothstep(2.4, 3.8, s_px)) * (1.0 - deck_mask);
      float pier_period = plank_period * 2.0;
      float pier_half = max(0.9, pier_period * 0.055);
      float pier_notch = (1.0 - smoothstep(pier_half, pier_half + 0.70, abs(mod(s_px, pier_period) - pier_period * 0.5))) * (1.0 - coping_mask);
      vec3 wall_col = mix(parapet, coping, clamp(coping_mask * (1.0 - abutment_tick * 0.85), 0.0, 1.0));
      wall_col = mix(wall_col, parapet * 0.75, pier_notch * 0.5);
      LineEval ev = eval_two_pass_road(wall_col, deck_col, casing_mask, deck_mask, 1.0, pass_casing, pass_deck);
      if (ev.aa < 0.02) discard;
      stroke = ev.stroke;
      aa = ev.aa;
    } else if (cat > 2.5) {
      if (dash_period > 0.5 && fract(s_px / (dash_period * 1.8)) > 0.78) discard;
      float core_edge = mix(0.48, 0.56, smoothstep(8.0, 12.0, frame.zoom));
      float casing_mask = 1.0 - smoothstep(0.88 - aa_y, 1.0, abs_y);
      float core_mask = 1.0 - smoothstep(core_edge - aa_y, core_edge + aa_y, abs_y);
      vec3 kerb_col = vec3(0.26, 0.13, 0.06);
      vec3 road_fill = mix(stroke.rgb, vec3(0.85, 0.53, 0.20), mix(0.72, 1.0, smoothstep(8.0, 12.0, frame.zoom)));
      LineEval ev = eval_two_pass_road(kerb_col, road_fill, casing_mask, core_mask, max(stroke.a, 0.96), pass_casing, pass_deck);
      if (ev.aa < 0.02) discard;
      stroke = ev.stroke;
      aa = ev.aa;
    } else if (cat > 1.5) {
      if (pass_deck) discard;
      if (fract(s_px / (dash_period > 0.5 ? dash_period : 11.0)) > 0.60) discard;
      stroke.a *= 0.85;
    } else {
      if (pass_deck) discard;
      if (fract(s_px / (dash_period > 0.5 ? (dash_period * 0.75) : 6.5)) > 0.45) discard;
      stroke.a *= 0.66;
    }
  } else if (taper_by_scalar_a > 0.5 && !is_border && route_mode < 0.5) {
    float px_half_w = max(v_aaBand.y > 0.001 ? v_aaBand.x : v_lineMetrics.y, 0.70);
    if (v_aaBand.y <= 0.001) {
      aa = 1.0 - smoothstep(1.0 - clamp(1.05 / px_half_w, 0.0025, 0.36), 1.0, abs_y);
    }
    float mouth_blend = smoothstep(0.0, 1.0, clamp(v_tunnel.x, 0.0, 1.0));
    if (mouth_blend > 0.005) {
      vec3 target_rgb = resolve_water_target_rgb(stroke.rgb, cat > 4.5, cat > 2.5);
      stroke = vec4(mix(stroke.rgb, target_rgb, mouth_blend), stroke.a);
    }
    float flow_vis = smoothstep(7.5, 16.0, px_half_w) * (1.0 - mouth_blend * 0.85);
    if (flow_vis > 0.01) {
      float y_norm = clamp((abs_y * v_lineMetrics.y) / max(px_half_w, 0.5), 0.0, 1.0);
      float w1 = sin(s_px * 0.085 + sin(v_uv.y * 5.5) * 1.6) * sin(v_uv.y * 12.0 + s_px * 0.02);
      float w2 = sin(s_px * 0.19 - v_uv.y * 17.0) * 0.5;
      float ripple = clamp((w1 * 0.65 + w2 * 0.35) * (1.0 - smoothstep(0.75, 0.96, y_norm)), -1.0, 1.0);
      stroke = vec4(stroke.rgb * (1.0 + ripple * 0.042 * flow_vis), stroke.a);
    }
  } else {
    if (protect_coast_aux > 0.5 && cat > 2.5 && tile.color_b.a > 0.01) stroke = tile.color_b;
    if (dash_period > 0.5 && fract(s_px / (dash_period * 0.5)) > 0.58) discard;
  }

  float alpha = stroke.a * tile.tile_coord.w * aa * v_aaBand.z;
  if (alpha < 0.01) discard;

  outColor = vec4(stroke.rgb, alpha);
  bool is_river_line = taper_by_scalar_a > 0.5 && !is_border && route_mode < 0.5;
  bool is_water_route = route_mode > 0.5 && (cat > 3.5 || (cat <= 3.5 && v_tunnel.x > 2.5));
  if (is_river_line) outAux = alpha >= 0.5 ? vec4(0.0, 0.0, 0.0, 1.0) : vec4(0.0);
  else if (protect_coast_aux > 0.5) outAux = vec4(0.0, 1.0, 0.0, alpha);
  else if (is_water_route) outAux = vec4(0.0, 0.0, 0.0, alpha);
  else outAux = vec4(0.0);
}
"#;
