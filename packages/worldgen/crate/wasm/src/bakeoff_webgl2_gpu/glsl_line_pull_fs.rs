//! GLSL 300 es macro line fragment shader (`LINE_PULL_FS`) covering all studio line modes:
//! 3-tier borders, rail services, physical 3-pass railways & tunnels, waterfalls, airships,
//! teleportation ley lines & hub sigils, routes/bridges/ferries, rivers, fault lines, coastlines,
//! map-frame, cells, and highlight-ring outlines.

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
  float s_oct = v_lineMetrics.x;
  float s_px = s_oct * exp2(frame.zoom - floor(frame.zoom));
  float half_w = max(v_lineMetrics.y, 1.5);
  float aa_y = clamp(0.70 / half_w, 0.003, 0.12);

  bool is_border = border_mode > 0.5;
  bool is_rail = (route_mode > 1.5 && route_mode < 2.5) || (route_mode > 0.5 && cat > 4.5 && cat < 5.5);
  bool is_airship = (route_mode > 2.5 && route_mode < 3.5) || (route_mode > 0.5 && cat > 5.5 && cat < 6.5);
  bool is_teleport = (route_mode > 3.5 && route_mode < 4.5) || (route_mode > 0.5 && route_mode < 4.5 && cat > 6.5);
  bool is_service = route_mode > 4.5 && route_mode < 5.5;
  bool is_waterfall = route_mode > 5.5;

  float aa = 1.0 - smoothstep(0.55, 1.0, abs_y);
  if (v_aaBand.y > 0.001) {
    float aa_half = 0.65 / max(frame.pixel_ratio, 1.0);
    aa = 1.0 - smoothstep(max(0.0, v_aaBand.x - aa_half), v_aaBand.x + aa_half, abs_y * v_lineMetrics.y);
  }

  if (is_border) {
    LineEval ev = eval_border_line(border_mode, tile.color_a, tile.color_c, abs_y, s_oct, v_lineMetrics.y, aa_y);
    if (ev.aa < 0.5) discard;
    stroke = ev.stroke;
    aa = 1.0;
  } else if (is_service) {
    LineEval ev = eval_rail_service(v_fmeta.z, cat, v_tunnel.x, abs_y, s_oct, v_lineMetrics.y, aa_y);
    stroke = ev.stroke;
    aa = ev.aa;
  } else if (is_rail && v_tunnel.x > 0.5 && v_tunnel.x < 4.5) {
    if (road_pass > 3.5 && road_pass < 5.5) discard;
    LineEval ev = eval_rail_tunnel(stroke, tile.color_c, v_tunnel, abs_y, s_oct, aa_y);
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
    float crosstie = eval_octave_tick(s_oct, 30.0, 10.5, 0.70, 1.50) * (1.0 - smoothstep(0.90 - track_aa_y, 0.90 + track_aa_y, track_abs_y));
    float tie_mask = eval_octave_tick(s_oct, 30.0, 10.5, 1.30, 2.10) * (1.0 - smoothstep(0.96 - track_aa_y, 0.96 + track_aa_y, track_abs_y));
    float bed_mask = max(spine_mask, tie_mask);
    float tie_val = crosstie;
    float rail_val = twin_rail * spine_mask;
    float two_tracks = v_tunnel.y;

    if (is_passing_loop || is_single_open) {
      vec3 d = eval_rail_detail(track_abs_y, track_half_w, s_oct);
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
        vec3 d = eval_rail_detail(t, track_half_w * (OPEN_TRACK_HALF_M / half_m), s_oct);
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
  } else if (is_waterfall) {
    LineEval ev = eval_waterfall(cat, v_tunnel.x, v_uv.y, abs_y, s_oct, aa_y, tile.color_c);
    if (ev.aa < 0.02) discard;
    stroke = ev.stroke;
    aa = ev.aa;
  } else if (is_airship) {
    LineEval ev = eval_airship(stroke, tile.color_c, abs_y, s_oct, aa_y);
    if (ev.aa < 0.02) discard;
    stroke = ev.stroke;
    aa = ev.aa;
  } else if (is_teleport) {
    LineEval ev = eval_teleport(stroke, tile.color_c, cat, abs_y, s_oct, aa_y);
    if (ev.aa < 0.02) discard;
    stroke = ev.stroke;
    aa = ev.aa;
  } else if (route_mode > 0.5) {
    bool pass_casing = road_pass > 0.5 && road_pass < 1.5;
    bool pass_deck = road_pass > 1.5;
    bool is_bridge = cat <= 3.5 && v_tunnel.x > 2.5 && v_tunnel.x < 3.5;
    bool is_ferry = cat <= 3.5 && v_tunnel.x > 3.5;
    vec3 road_casing = tile.color_c.a > 0.001 ? tile.color_c.rgb : vec3(0.98, 0.96, 0.91);
    float road_casing_a = tile.color_c.a > 0.001 ? tile.color_c.a : 0.94;
    if (cat > 3.5) {
      vec4 sea_col = tile.color_b.a > 0.001 ? tile.color_b : vec4(0.95, 0.98, 1.0, 0.92);
      float sea_lum = dot(sea_col.rgb, vec3(0.2126, 0.7152, 0.0722));
      vec3 sea_casing = sea_lum > 0.5 ? vec3(0.10, 0.21, 0.36) : road_casing;
      float sea_casing_a = sea_lum > 0.5 ? 0.68 : 0.84;
      LineEval ev = eval_cased_dash(
        sea_casing, sea_col.rgb, sea_casing_a, max(sea_col.a, 0.90),
        14.0, 7.2, 0.75, 0.52, false,
        abs_y, s_oct, v_lineMetrics.y, aa_y, pass_casing, pass_deck
      );
      if (ev.aa < 0.02) discard;
      stroke = ev.stroke;
      aa = ev.aa;
    } else if (is_ferry) {
      vec4 sea_col = tile.color_b.a > 0.001 ? tile.color_b : vec4(0.95, 0.98, 1.0, 0.92);
      float sea_lum = dot(sea_col.rgb, vec3(0.2126, 0.7152, 0.0722));
      vec3 ferry_col = sea_lum > 0.5 ? mix(sea_col.rgb, vec3(0.97, 0.99, 1.0), 0.35) : sea_col.rgb;
      vec3 ferry_casing = sea_lum > 0.5 ? vec3(0.10, 0.21, 0.36) : road_casing;
      LineEval ev = eval_cased_dash(
        ferry_casing, ferry_col, sea_lum > 0.5 ? 0.72 : 0.86, 0.94,
        9.5, 5.0, 0.65, 0.52, false,
        abs_y, s_oct, v_lineMetrics.y, aa_y, pass_casing, pass_deck
      );
      if (ev.aa < 0.02) discard;
      stroke = ev.stroke;
      aa = ev.aa;
    } else if (is_bridge) {
      float casing_mask = 1.0 - smoothstep(0.92 - aa_y, 1.0, abs_y);
      float coping_mask = 1.0 - smoothstep(0.72 - aa_y, 0.72 + aa_y, abs_y);
      float deck_mask = 1.0 - smoothstep(0.54 - aa_y, 0.54 + aa_y, abs_y);
      vec3 parapet = vec3(0.14, 0.08, 0.05);
      vec3 coping = cat > 2.5 ? vec3(0.92, 0.88, 0.80) : vec3(0.84, 0.78, 0.68);
      vec3 deck_col = cat > 2.5 ? vec3(0.92, 0.62, 0.22) : vec3(0.78, 0.65, 0.46);
      vec3 bst = line_octave_state(s_oct, 16.0);
      float p_eff = frame.zoom >= 16.0 ? (9.0 * bst.y) : 9.0;
      float plank_half = max(0.75, p_eff * 0.085);
      float plank = eval_octave_tick(s_oct, 16.0, 9.0, plank_half, plank_half + 0.70) * smoothstep(2.0, 3.6, half_w);
      deck_col = mix(deck_col, parapet, plank * 0.24);
      float abutment_tick = (1.0 - smoothstep(2.4, 3.8, s_px)) * (1.0 - deck_mask);
      float pier_half = max(0.9, p_eff * 2.0 * 0.055);
      float pier_notch = eval_octave_tick(s_oct, 16.0, 18.0, pier_half, pier_half + 0.70) * (1.0 - coping_mask);
      vec3 wall_col = mix(parapet, coping, clamp(coping_mask * (1.0 - abutment_tick * 0.85), 0.0, 1.0));
      wall_col = mix(wall_col, parapet * 0.75, pier_notch * 0.5);
      LineEval ev = eval_two_pass_road(wall_col, deck_col, casing_mask, deck_mask, 1.0, pass_casing, pass_deck);
      if (ev.aa < 0.02) discard;
      stroke = ev.stroke;
      aa = ev.aa;
    } else if (cat > 2.5) {
      if (dash_period > 0.5 && eval_octave_dash(s_oct, 30.0, dash_period * 1.8, 0.78, 0.35) < 0.5) discard;
      float core_edge = mix(0.56, 0.62, smoothstep(8.0, 12.0, frame.zoom));
      float casing_mask = 1.0 - smoothstep(0.92 - aa_y, 1.0, abs_y);
      float core_mask = 1.0 - smoothstep(core_edge - aa_y, core_edge + aa_y, abs_y);
      vec3 kerb_col = vec3(0.22, 0.10, 0.04);
      vec3 road_fill = mix(stroke.rgb, vec3(0.92, 0.62, 0.22), mix(0.78, 1.0, smoothstep(8.0, 12.0, frame.zoom)));
      LineEval ev = eval_two_pass_road(kerb_col, road_fill, casing_mask, core_mask, max(stroke.a, 0.98), pass_casing, pass_deck);
      if (ev.aa < 0.02) discard;
      stroke = ev.stroke;
      aa = ev.aa;
    } else if (cat > 1.5) {
      float period = dash_period > 0.5 ? dash_period : 14.0;
      LineEval ev = eval_cased_dash(
        road_casing, stroke.rgb, road_casing_a, max(stroke.a, 0.96),
        period, period * 0.60, 0.0, 0.58, true,
        abs_y, s_oct, v_lineMetrics.y, aa_y, pass_casing, pass_deck
      );
      if (ev.aa < 0.02) discard;
      stroke = ev.stroke;
      aa = ev.aa;
    } else {
      float period = dash_period > 0.5 ? (dash_period * 0.75) : 9.0;
      vec3 trail_ink = mix(stroke.rgb, vec3(0.11, 0.06, 0.03), 0.50);
      LineEval ev = eval_cased_dash(
        road_casing, trail_ink, max(road_casing_a, 0.94), 0.98,
        period, period * 0.46, 0.72, 0.56, false,
        abs_y, s_oct, v_lineMetrics.y, aa_y, pass_casing, pass_deck
      );
      if (ev.aa < 0.02) discard;
      stroke = ev.stroke;
      aa = ev.aa;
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
      vec3 rst = line_octave_state(s_oct, 14.0);
      float w1a = sin(rst.x * 0.085 + sin(v_uv.y * 5.5) * 1.6) * sin(v_uv.y * 12.0 + rst.x * 0.02);
      float w2a = sin(rst.x * 0.19 - v_uv.y * 17.0) * 0.5;
      float w1b = sin(rst.x * 0.17 + sin(v_uv.y * 5.5) * 1.6) * sin(v_uv.y * 12.0 + rst.x * 0.04);
      float w2b = sin(rst.x * 0.38 - v_uv.y * 17.0) * 0.5;
      float w_blend = mix(w1a * 0.65 + w2a * 0.35, w1b * 0.65 + w2b * 0.35, rst.z);
      float ripple = clamp(w_blend * (1.0 - smoothstep(0.75, 0.96, y_norm)), -1.0, 1.0);
      stroke = vec4(stroke.rgb * (1.0 + ripple * 0.042 * flow_vis), stroke.a);
    }
  } else {
    if (protect_coast_aux > 0.5 && cat > 2.5 && tile.color_b.a > 0.01) stroke = tile.color_b;
    if (dash_period > 0.5 && eval_octave_dash(s_oct, 30.0, dash_period * 0.5, 0.58, 0.35) < 0.5) discard;
  }

  float alpha = stroke.a * tile.tile_coord.w * aa * v_aaBand.z;
  if (alpha < 0.01) discard;

  outColor = vec4(stroke.rgb, alpha);
  bool is_river_line = taper_by_scalar_a > 0.5 && !is_border && route_mode < 0.5 && !is_waterfall;
  bool is_water_route = route_mode > 0.5 && !is_waterfall && (cat > 3.5 || (cat <= 3.5 && v_tunnel.x > 2.5));
  if (is_river_line) outAux = alpha >= 0.5 ? vec4(0.0, 0.0, 0.0, 1.0) : vec4(0.0);
  else if (protect_coast_aux > 0.5) outAux = vec4(0.0, 1.0, 0.0, alpha);
  else if (is_water_route) outAux = vec4(0.0, 0.0, 0.0, alpha);
  else outAux = vec4(0.0);
}
"#;
