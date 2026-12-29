//! GLSL 300 es instanced direct vertex-pulling macro line vertex shader (`LINE_PULL_VS`) covering
//! all studio world line layers: `rivers`, `waterfalls`, `borders`/`province-borders`/
//! `municipality-borders`, `fault-lines`, `routes`, `rails`, `rail-services`, `airships`,
//! `teleportation`, `coastlines`, `map-frame`, `cells`, and highlight-ring outlines.

pub const LINE_PULL_VS: &str = r#"
const float SERVICE_BAND_M = 2.70;
const float SERVICE_BAND_MIN_PX = 3.00;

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
  bool is_airship = (route_mode > 2.5 && route_mode < 3.5) || (route_mode > 0.5 && cat > 5.5 && cat < 6.5);
  bool is_teleport = (route_mode > 3.5 && route_mode < 4.5) || (route_mode > 0.5 && route_mode < 4.5 && cat > 6.5);
  bool is_service = route_mode > 4.5 && route_mode < 5.5;
  bool is_waterfall = route_mode > 5.5;

  float svc_code = pv.fmeta.w;
  bool svc_on_station = is_service && svc_code < -9999.5;
  bool svc_open = is_service && svc_code > 999999.5;
  float svc_through = svc_open && svc_code > 3999999.5 ? 1.0 : 0.0;
  float svc_copy = svc_open && (svc_code - svc_through * 4000000.0) > 1999999.5 ? 2.0 : 1.0;
  float svc_k = 0.0;
  float svc_n = 1.0;
  float svc_slot = svc_code;
  bool svc_shown = svc_on_station && svc_code < -2009999.5;
  if (svc_on_station) {
    float c = -svc_code - 10000.0 - (svc_shown ? 2000000.0 : 0.0);
    float nq = floor((c + 0.5) / 1000.0);
    svc_n = nq / 10.0;
    svc_k = (c - nq * 1000.0) / 10.0;
    svc_slot = 0.0;
  } else if (svc_open) {
    float c = svc_code - svc_through * 4000000.0 - svc_copy * 1000000.0;
    svc_k = floor((c + 0.5) / 10000.0);
    float r2 = c - svc_k * 10000.0;
    svc_n = floor((r2 + 0.5) / 100.0);
    svc_slot = (r2 - 100.0 * svc_n - 50.0) * 0.5;
  }
  float svc_floor_px = min(SERVICE_BAND_MIN_PX, max(2.2, 6.6 / max(svc_n, 1.0)));
  float svc_band_w = max(SERVICE_BAND_M / max(svc_n, 1.0) * frame.px_per_meter, svc_floor_px);

  if (is_waterfall) {
    float width_meters = max(pv.fmeta.z, 4.0);
    float base_wf_px = 1.15 * clamp(0.28 + 0.085 * pow(width_meters, 0.56), 0.35, 5.2);
    desired_width_px = max(base_wf_px * pow(1.36, clamp(frame.zoom - 4.5, -1.5, 3.8)), 1.4);
    if (frame.px_per_meter > 0.0) {
      float phys_wf_px = clamp(width_meters * frame.px_per_meter, 1.4, 920.0);
      desired_width_px = mix(desired_width_px, phys_wf_px, smoothstep(7.2, 9.8, frame.zoom));
    }
    visibility = smoothstep(4.8, 5.8, frame.zoom);
  } else if (taper_by_scalar_a > 0.5) {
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
  } else if (is_service) {
    float macro_scale = mix(1.25, 1.0, smoothstep(5.5, 8.5, frame.zoom));
    float phys_band_w = SERVICE_BAND_M / max(svc_n, 1.0) * frame.px_per_meter;
    desired_width_px = svc_on_station ? svc_band_w : max(phys_band_w, svc_floor_px * macro_scale);
    float stripe = frame.px_per_meter > 0.0 ? station_tracks_shown(frame.px_per_meter) : 0.0;
    float track_split = frame.px_per_meter > 0.0 ? smoothstep(0.55, 1.15, frame.px_per_meter) : 0.0;
    if (svc_on_station) visibility = svc_shown ? 1.0 : stripe;
    if (svc_through > 0.5) visibility *= 1.0 - stripe;
    if (svc_copy > 1.5) visibility *= stripe * track_split;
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
  } else if (is_airship) {
    desired_width_px = max(line_width_px, 3.8) * pow(1.25, clamp(frame.zoom - 4.5, -1.0, 5.5));
  } else if (is_teleport) {
    if (cat > 7.5 && pv.fmeta.w < 1.5 && frame.zoom >= 7.0) visibility = 0.0;
    desired_width_px = cat > 7.5
      ? max(line_width_px, 3.4) * pow(1.26, clamp(frame.zoom - 4.5, -0.8, 5.5))
      : max(line_width_px * 0.72, 2.8) * pow(1.22, clamp(frame.zoom - 4.5, -0.7, 5.5));
  } else if (route_mode > 0.5) {
    float zoom_t = smoothstep(3.0, 7.0, frame.zoom);
    float base_route_px = cat > 3.5
      ? mix(2.25, 2.80, zoom_t)
      : (cat > 2.5
        ? mix(4.10, 4.95, zoom_t)
        : (cat > 1.5 ? mix(2.70, 3.30, zoom_t) : mix(2.20, 2.75, zoom_t)));
    desired_width_px = base_route_px * max(line_width_px, 0.5);
    if (cat < 1.5) visibility = smoothstep(2.6, 3.4, frame.zoom);
    else if (cat < 2.5) visibility = smoothstep(2.2, 3.0, frame.zoom);
    if (cat < 3.5 && frame.px_per_meter > 0.0) {
      float road_meters = cat > 2.5 ? 12.0 : (cat > 1.5 ? 7.5 : 4.5);
      float city_floor_px = cat > 2.5
        ? mix(4.80, 5.80, smoothstep(7.2, 13.5, frame.zoom))
        : (cat > 1.5 ? mix(3.25, 3.90, smoothstep(7.2, 14.0, frame.zoom))
                     : mix(2.70, 3.25, smoothstep(7.2, 15.0, frame.zoom)));
      desired_width_px = mix(desired_width_px, max(road_meters * frame.px_per_meter, city_floor_px), smoothstep(7.0, 8.2, frame.zoom));
    }
    if (cat <= 3.5 && pv.fmeta.w > 3.5) {
      desired_width_px = max(desired_width_px, 2.75);
    } else if (cat <= 3.5 && pv.fmeta.w > 2.5 && pv.fmeta.w < 3.5) {
      desired_width_px = max(desired_width_px * 1.18, 3.6);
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

  bool use_aa_skirt = !is_border && !is_service && !is_rail && !is_airship && !is_teleport && !is_waterfall && route_mode < 0.5;
  float aa_pad_px = use_aa_skirt ? (1.0 / dpr) : 0.0;
  float geom_width_px = core_width_px + 2.0 * aa_pad_px;
  float z_oct = floor(frame.zoom);
  float px_per_unit_oct = tile.extra.w > 0.0
    ? (512.0 * exp2(z_oct) * tile.extra.w)
    : ((512.0 * exp2(z_oct - tile.tile_coord.z)) / 4096.0);
  float px_per_unit = px_per_unit_oct * exp2(frame.zoom - z_oct);
  float unit_per_px = 1.0 / max(px_per_unit, 1e-6);
  vec2 tunnel = vec2(pv.fmeta.w, pv.fmeta.z * px_per_unit);
  if (is_rail && !(pv.fmeta.w > -2.5 && pv.fmeta.w < -1.5) && (pv.fmeta.w < 0.5 || pv.fmeta.w > 4.5) && frame.px_per_meter > 0.0) {
    tunnel.y = station_tracks_shown(frame.px_per_meter);
  }
  vec2 offset_pos = pv.pos + pv.extrude * (geom_width_px * 0.5 * unit_per_px);
  if (is_service) {
    vec2 normal = pv.extrude * pv.uv.y;
    float track_split = frame.px_per_meter > 0.0 ? smoothstep(0.55, 1.15, frame.px_per_meter) : 0.0;
    float order_blend = smoothstep(7.8, 10.2, frame.zoom);
    float lane_spacing = mix(1.08, 1.0, smoothstep(7.5, 9.8, frame.zoom));
    float band_from_left = ((svc_n - 1.0) * 0.5 - svc_k) * geom_width_px;
    float offset_px = 0.0;
    if (svc_on_station) {
      offset_px = -band_from_left;
    } else if (svc_open) {
      float side = svc_copy > 1.5 ? -1.0 : 1.0;
      float overview_off = svc_slot * geom_width_px * lane_spacing;
      float single_off = -band_from_left;
      float split_off = -side * (OPEN_TRACK_CENTRE_M * frame.px_per_meter * track_split + band_from_left);
      offset_px = svc_copy > 1.5
        ? split_off
        : mix(mix(overview_off, single_off, order_blend), split_off, track_split);
    } else {
      offset_px = svc_slot * geom_width_px * lane_spacing;
    }
    offset_pos += normal * (offset_px * unit_per_px);
    tunnel = vec2(smoothstep(9.0, 12.5, frame.zoom), 0.0);
  }

  v_uv = pv.uv;
  v_fmeta = vec4(pv.fmeta.xyz, 0.0);
  v_aaBand = vec3(core_width_px * 0.5, aa_pad_px, subpixel_alpha);
  v_lineMetrics = vec2(pv.uv.x * px_per_unit_oct, geom_width_px * 0.5);
  v_tunnel = tunnel;
  gl_Position = tile.tile_matrix * vec4(offset_pos, 0.0, 1.0);
}
"#;
