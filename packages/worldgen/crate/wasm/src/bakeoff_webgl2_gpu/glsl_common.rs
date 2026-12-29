//! Shared GLSL 300 es prelude for Contender D (GPU-First WebGL2): `std140` `FrameBlock` (128 B)
//! and `TileDrawBlock` (192 B), `const` 27-style architectural city palette LUT, line-pulling
//! miter extrusion helpers, and shared rail/border/road/water evaluators.

pub const GLSL_HEADER: &str =
    "#version 300 es\nprecision highp float;\nprecision highp int;\nprecision highp usampler2D;\n";

/// Binding 0 (`FrameBlock`, 128 B) and Binding 1 (`TileDrawBlock`, 192 B) in `std140` layout.
pub const GLSL_UBO_BLOCKS: &str = r#"
layout(std140) uniform FrameBlock {
  vec2 viewport_size;
  float zoom;
  float pixel_ratio;
  vec2 sun_dir;
  float px_per_meter;
  float _pad_time;
  uint theme_mode;
  uint _pad0;
  float grain_strength;
  float vignette_strength;
  vec4 ocean_bg_color;
  vec4 ocean_color;
  vec4 lake_color;
  vec4 salt_lake_color;
  vec4 shallow_tint;
} frame;

layout(std140) uniform TileDrawBlock {
  mat4 tile_matrix;
  vec4 tile_coord;
  vec4 params0;
  vec4 params1;
  vec4 color_a;
  vec4 color_b;
  vec4 color_c;
  vec4 extra;
  vec4 _pad1;
} tile;
"#;

/// Shared instanced segment pulling (64 B `WorldLineSegment` as 4× `vec4` divisor-1 attributes).
pub const GLSL_LINE_PULL_HELPERS: &str = r#"
struct PulledLineVert {
  vec2 pos;
  vec2 extrude;
  vec2 dir;
  vec2 uv;
  vec4 fmeta;
  bool valid;
};

vec2 miter_extrude_dir(vec2 d_in, vec2 d_out, vec2 fallback_n, float max_miter) {
  if (dot(d_in, d_out) <= -0.25) return fallback_n;
  vec2 n1 = vec2(-d_in.y, d_in.x);
  vec2 n2 = vec2(-d_out.y, d_out.x);
  vec2 m = n1 + n2;
  float m_len = length(m);
  if (m_len < 1e-4) return fallback_n;
  vec2 mid = m / m_len;
  float denom = max(dot(mid, n1), 1.0 / max_miter);
  return mid * min(1.0 / denom, max_miter);
}

PulledLineVert pull_segment_vertex(
  vec4 p01,
  vec4 dist_meta,
  vec4 scalars_prev,
  vec4 next_flags,
  int vi
) {
  vec2 p0 = p01.xy;
  vec2 p1 = p01.zw;
  vec2 d = p1 - p0;
  float seg_len = length(d);
  if (seg_len <= 1e-6) {
    return PulledLineVert(vec2(0.0), vec2(0.0), vec2(1.0, 0.0), vec2(0.0), vec4(0.0), false);
  }
  vec2 dir = d / seg_len;
  vec2 n = vec2(-dir.y, dir.x);
  uint flags = uint(next_flags.z + 0.5);
  float max_miter = max(next_flags.w, 1.0);

  vec2 e0 = n;
  if ((flags & 1u) != 0u) {
    vec2 prev_v = p0 - scalars_prev.zw;
    float prev_len = length(prev_v);
    if (prev_len > 1e-6) e0 = miter_extrude_dir(prev_v / prev_len, dir, n, max_miter);
  }
  vec2 e1 = n;
  if ((flags & 2u) != 0u) {
    vec2 next_v = next_flags.xy - p1;
    float next_len = length(next_v);
    if (next_len > 1e-6) e1 = miter_extrude_dir(dir, next_v / next_len, n, max_miter);
  }

  bool is_end1 = (vi == 2) || (vi == 3) || (vi == 5);
  float side = ((vi == 1) || (vi == 4) || (vi == 5)) ? 1.0 : -1.0;
  vec2 pos = is_end1 ? p1 : p0;
  vec2 extrude = (is_end1 ? e1 : e0) * side;
  float dist = is_end1 ? dist_meta.y : dist_meta.x;
  float sa = scalars_prev.x;
  float sb = scalars_prev.y;
  if ((flags & 4u) != 0u) {
    uint pa = uint(scalars_prev.x + 0.5);
    uint pb = uint(scalars_prev.y + 0.5);
    uint qa = is_end1 ? ((pa >> 12u) & 4095u) : (pa & 4095u);
    uint qb = is_end1 ? ((pb >> 12u) & 4095u) : (pb & 4095u);
    sa = exp2(float(qa) * (16.0 / 4095.0));
    sb = float(qb) * (1.0 / 4095.0);
  }
  vec4 fmeta = vec4(dist_meta.z, dist_meta.w, sa, sb);
  return PulledLineVert(pos, extrude, dir, vec2(dist, side), fmeta, true);
}
"#;

/// Shared hydrology, rail, border, and two-pass road evaluators.
pub const GLSL_LINE_HELPERS: &str = r#"
const float TWO_PI = 6.28318530718;
const float TWO_PI_OVER_4096 = 0.0015339807878856412;
const float OPEN_TRACK_CENTRE_M = 1.70;
const float OPEN_TRACK_HALF_M = 1.35;

float station_tracks_shown(float px_per_meter) {
  return step(0.125, 3.4 * px_per_meter);
}

vec3 resolve_water_target_rgb(vec3 base_rgb, bool is_salt, bool is_fresh) {
  if (is_salt) {
    vec3 fallback = frame.lake_color.a > 0.01 ? frame.lake_color.rgb : base_rgb;
    return frame.salt_lake_color.a > 0.01 ? frame.salt_lake_color.rgb : fallback;
  }
  if (is_fresh) return frame.lake_color.a > 0.01 ? frame.lake_color.rgb : base_rgb;
  return frame.ocean_color.a > 0.01 ? frame.ocean_color.rgb : base_rgb;
}

vec3 line_octave_state(float s_oct, float z_phys) {
  float z_oct = floor(frame.zoom);
  float lock_oct = min(z_oct, z_phys);
  float s_lock = s_oct * exp2(lock_oct - z_oct);
  float scale_lock = exp2(frame.zoom - lock_oct);
  float frac_lock = frame.zoom < z_phys ? (frame.zoom - z_oct) : 0.0;
  return vec3(s_lock, scale_lock, frac_lock);
}

vec2 octave_offsets_px(float s_lock, float scale_lock, float period) {
  float half_p = period * 0.5;
  float u0 = (mod(s_lock + half_p, period) - half_p) * scale_lock;
  float u1 = (mod(s_lock, period) - half_p) * scale_lock;
  return vec2(u0, u1);
}

float eval_octave_tick(float s_oct, float z_phys, float period, float inner_px, float outer_px) {
  vec3 st = line_octave_state(s_oct, z_phys);
  vec2 u = octave_offsets_px(st.x, st.y, period);
  float m0 = 1.0 - smoothstep(inner_px, outer_px, abs(u.x));
  float odd_w = smoothstep(0.25, 0.92, st.z);
  float m1 = (1.0 - smoothstep(inner_px, outer_px, abs(u.y))) * odd_w;
  return max(m0, m1);
}

float eval_octave_dash(float s_oct, float z_phys, float period, float duty, float aa_px) {
  vec3 st = line_octave_state(s_oct, z_phys);
  vec2 u = octave_offsets_px(st.x, st.y, period);
  float half_len = period * duty * 0.5;
  float m0 = 1.0 - smoothstep(half_len - aa_px, half_len + aa_px, abs(u.x));
  float odd_w = smoothstep(0.25, 0.92, st.z);
  float odd_half = mix(half_len * 0.35, half_len, odd_w);
  float m1 = (1.0 - smoothstep(odd_half - aa_px, odd_half + aa_px, abs(u.y))) * odd_w;
  return max(m0, m1);
}

vec3 eval_rail_detail(float t, float tr_half_px, float s_oct) {
  float detail = smoothstep(1.1, 1.8, tr_half_px);
  float aa_r = clamp(0.6 / max(tr_half_px, 0.5), 0.02, 0.4);
  float rail_half = max(0.13, 0.6 / max(tr_half_px, 0.5));
  float twin = 1.0 - smoothstep(rail_half - aa_r, rail_half + aa_r, abs(t - 0.53));
  float core_t = 1.0 - smoothstep(0.7 - aa_r, 0.7 + aa_r, t);
  float rails = mix(core_t, twin, detail);
  vec3 st = line_octave_state(s_oct, 17.0);
  float eff_period = frame.zoom >= 17.0 ? (4.5 * st.y) : 4.5;
  float tie_half = max(0.85, eff_period * 0.16);
  float tie = eval_octave_tick(s_oct, 17.0, 4.5, tie_half - 0.45, tie_half + 0.45) *
              (1.0 - smoothstep(0.86 - aa_r, 0.86 + aa_r, t));
  float bed = 1.0 - smoothstep(1.0 - aa_r, 1.0 + aa_r, t);
  return vec3(bed, tie, rails);
}

struct LineEval {
  vec4 stroke;
  float aa;
};

float eval_muni_border_oct(float s_local, float scale_local, float y_px, float bar_half_y, float dot_r) {
  float u_oct = mod(s_local + 12.0, 24.0) - 12.0;
  float dash_dx = max(abs(u_oct * scale_local) - max(3.2 - bar_half_y, 0.0), 0.0);
  float dash_core = 1.0 - smoothstep(bar_half_y - 0.42, bar_half_y + 0.42, length(vec2(dash_dx, y_px)));
  float dot_dx = (abs(u_oct) - 9.0) * scale_local;
  float dot_core = 1.0 - smoothstep(dot_r - 0.42, dot_r + 0.42, length(vec2(dot_dx, y_px)));
  return max(dash_core, dot_core);
}

LineEval eval_border_line(
  float border_mode, vec4 stroke_col, vec4 accent_col,
  float abs_y, float s_oct, float line_half_w, float aa_y
) {
  vec3 halo_rgb = accent_col.a > 0.001 ? accent_col.rgb : vec3(0.97, 0.96, 0.93);
  float halo_base_a = accent_col.a > 0.001 ? accent_col.a : 0.48;
  float core_mask = 0.0;
  float halo_falloff = 0.0;

  if (border_mode > 2.5) {
    float half_px = max(line_half_w, 0.75);
    float y_px = abs_y * half_px;
    float bar_half_y = clamp(half_px * 0.38, 0.55, 1.05);
    float dot_r = clamp(bar_half_y * 1.28, 0.85, 1.45);
    vec3 st = line_octave_state(s_oct, 30.0);
    float m0 = eval_muni_border_oct(st.x, st.y, y_px, bar_half_y, dot_r);
    float m1 = eval_muni_border_oct(st.x * 2.0, st.y * 0.5, y_px, bar_half_y, dot_r);
    core_mask = mix(m0, m1, smoothstep(0.18, 0.88, st.z));
    halo_falloff = pow(max(1.0 - smoothstep(0.28, 1.0, abs_y), 0.0), 1.55) * (0.60 + 0.40 * core_mask);
  } else if (border_mode > 1.5) {
    float half_px = max(line_half_w, 0.75);
    float y_px = abs_y * half_px;
    float bar_half_y = clamp(half_px * 0.42, 0.65, 1.35);
    float dot_r = clamp(bar_half_y * 1.25, 0.95, 1.75);
    vec3 st = line_octave_state(s_oct, 30.0);
    vec2 u0 = octave_offsets_px(st.x, st.y, 20.0);
    float u_q = (mod(st.x * 2.0, 20.0) - 10.0) * (st.y * 0.5);
    float t_sub = smoothstep(0.25, 0.92, st.z);
    float dash0 = 1.0 - smoothstep(bar_half_y - 0.45, bar_half_y + 0.45, length(vec2(max(abs(u0.x) - max(4.5 - bar_half_y, 0.0), 0.0), y_px)));
    float mid_seg = mix(0.0, max(4.5 - bar_half_y, 0.0), t_sub);
    float mid_r = mix(dot_r, bar_half_y, t_sub);
    float mid_m = 1.0 - smoothstep(mid_r - 0.45, mid_r + 0.45, length(vec2(max(abs(u0.y) - mid_seg, 0.0), y_px)));
    float q_dot = (1.0 - smoothstep(dot_r - 0.45, dot_r + 0.45, length(vec2(u_q, y_px)))) * t_sub;
    core_mask = max(dash0, max(mid_m, q_dot));
    halo_falloff = pow(max(1.0 - smoothstep(0.30, 1.0, abs_y), 0.0), 1.45) * (0.65 + 0.35 * core_mask);
  } else {
    core_mask = 1.0 - smoothstep(0.38 - aa_y, 0.38 + aa_y, abs_y);
    halo_falloff = pow(max(1.0 - smoothstep(0.28, 1.0, abs_y), 0.0), 1.6);
  }

  float core_a = stroke_col.a * core_mask;
  float halo_a = halo_base_a * halo_falloff * (1.0 - core_mask);
  float out_a = core_a + halo_a;
  vec3 rgb = (stroke_col.rgb * core_a + halo_rgb * halo_a) / max(out_a, 0.0001);
  return LineEval(vec4(rgb, out_a), out_a >= 0.01 ? 1.0 : 0.0);
}

LineEval eval_rail_tunnel(vec4 stroke_col, vec4 accent_col, vec2 tunnel, float abs_y, float s_oct, float aa_y) {
  vec3 rail_dark = stroke_col.rgb;
  vec3 rail_light = accent_col.a > 0.001 ? accent_col.rgb : vec3(0.98, 0.99, 1.0);
  float s_px = s_oct * exp2(frame.zoom - floor(frame.zoom));
  float code = floor(tunnel.x + 0.5) - 1.0;
  float has_start = mod(code, 2.0);
  float has_end = step(1.5, code);
  float tick_len_px = 2.6;
  float start_tick = has_start * (1.0 - smoothstep(tick_len_px - 0.45, tick_len_px + 0.45, s_px));
  float end_tick = has_end * (1.0 - smoothstep(tick_len_px - 0.45, tick_len_px + 0.45, tunnel.y));
  float portal_tick = max(start_tick, end_tick) * (1.0 - smoothstep(0.92 - aa_y, 0.92 + aa_y, abs_y));
  float clear_start = mix(1.0, smoothstep(tick_len_px + 0.5, tick_len_px + 1.5, s_px), has_start);
  float clear_end = mix(1.0, smoothstep(tick_len_px + 0.5, tick_len_px + 1.5, tunnel.y), has_end);
  float tunnel_dash = eval_octave_dash(s_oct, 30.0, 9.0, 0.58, 0.45) * clear_start * clear_end;
  float dash_casing = tunnel_dash * (1.0 - smoothstep(0.38 - aa_y, 0.38 + aa_y, abs_y));
  float dash_core = tunnel_dash * (1.0 - smoothstep(0.25 - aa_y, 0.25 + aa_y, abs_y));
  float tunnel_mask = max(dash_casing, portal_tick);
  vec3 dash_col = mix(rail_dark, rail_light, 0.38);
  vec3 rgb = mix(mix(rail_light, dash_col, clamp(dash_core, 0.0, 1.0)), rail_dark, clamp(portal_tick, 0.0, 1.0));
  return LineEval(vec4(rgb, stroke_col.a), tunnel_mask);
}

LineEval eval_two_pass_road(
  vec3 casing_col, vec3 deck_col, float casing_mask, float deck_mask,
  float alpha, bool pass_casing, bool pass_deck
) {
  if (pass_casing) return LineEval(vec4(casing_col, alpha), casing_mask);
  if (pass_deck) return LineEval(vec4(deck_col, alpha), deck_mask);
  return LineEval(vec4(mix(casing_col, deck_col, clamp(deck_mask, 0.0, 1.0)), alpha), casing_mask);
}
"#;

/// `const` 27-style architectural city palette LUT + theme harmonization (zero switch branching).
pub const GLSL_CITY_PALETTE: &str = r#"
struct CityPalette {
  vec3 ground; vec3 block_col; vec3 plaza; vec3 flora;
  vec3 roof_a; vec3 roof_b; vec3 accent; vec3 water_col;
};

const CityPalette CITY_PALETTES[27] = CityPalette[27](
  CityPalette(vec3(0.92,0.89,0.83), vec3(0.87,0.83,0.76), vec3(0.94,0.91,0.85), vec3(0.50,0.64,0.42), vec3(0.76,0.44,0.31), vec3(0.88,0.81,0.70), vec3(0.85,0.68,0.40), vec3(0.27,0.53,0.73)),
  CityPalette(vec3(0.87,0.83,0.75), vec3(0.82,0.78,0.70), vec3(0.85,0.82,0.77), vec3(0.47,0.63,0.40), vec3(0.70,0.37,0.28), vec3(0.42,0.45,0.51), vec3(0.60,0.50,0.37), vec3(0.26,0.48,0.67)),
  CityPalette(vec3(0.85,0.83,0.77), vec3(0.77,0.74,0.68), vec3(0.81,0.77,0.70), vec3(0.43,0.57,0.41), vec3(0.54,0.40,0.29), vec3(0.66,0.31,0.25), vec3(0.51,0.57,0.44), vec3(0.22,0.44,0.63)),
  CityPalette(vec3(0.84,0.80,0.72), vec3(0.78,0.74,0.65), vec3(0.86,0.82,0.75), vec3(0.45,0.60,0.38), vec3(0.58,0.45,0.32), vec3(0.46,0.39,0.34), vec3(0.28,0.64,0.54), vec3(0.25,0.48,0.66)),
  CityPalette(vec3(0.93,0.87,0.73), vec3(0.88,0.81,0.66), vec3(0.94,0.88,0.76), vec3(0.35,0.62,0.38), vec3(0.82,0.68,0.48), vec3(0.87,0.79,0.64), vec3(0.18,0.56,0.71), vec3(0.22,0.55,0.72)),
  CityPalette(vec3(0.94,0.86,0.69), vec3(0.89,0.80,0.61), vec3(0.95,0.90,0.78), vec3(0.40,0.60,0.34), vec3(0.78,0.60,0.40), vec3(0.84,0.70,0.52), vec3(0.86,0.74,0.44), vec3(0.22,0.52,0.70)),
  CityPalette(vec3(0.91,0.84,0.71), vec3(0.86,0.77,0.63), vec3(0.93,0.86,0.74), vec3(0.42,0.62,0.36), vec3(0.76,0.45,0.32), vec3(0.82,0.60,0.38), vec3(0.85,0.53,0.34), vec3(0.24,0.54,0.68)),
  CityPalette(vec3(0.76,0.80,0.64), vec3(0.72,0.76,0.59), vec3(0.84,0.79,0.67), vec3(0.35,0.58,0.33), vec3(0.64,0.42,0.27), vec3(0.75,0.44,0.30), vec3(0.82,0.67,0.42), vec3(0.23,0.52,0.66)),
  CityPalette(vec3(0.89,0.88,0.83), vec3(0.84,0.82,0.77), vec3(0.91,0.89,0.85), vec3(0.44,0.62,0.42), vec3(0.36,0.42,0.50), vec3(0.31,0.35,0.41), vec3(0.74,0.24,0.20), vec3(0.26,0.51,0.68)),
  CityPalette(vec3(0.84,0.83,0.69), vec3(0.79,0.78,0.63), vec3(0.86,0.80,0.68), vec3(0.56,0.65,0.43), vec3(0.95,0.93,0.87), vec3(0.87,0.83,0.74), vec3(0.66,0.30,0.24), vec3(0.28,0.50,0.66)),
  CityPalette(vec3(0.86,0.72,0.58), vec3(0.80,0.65,0.50), vec3(0.88,0.76,0.63), vec3(0.42,0.58,0.34), vec3(0.73,0.42,0.28), vec3(0.79,0.55,0.36), vec3(0.82,0.63,0.32), vec3(0.26,0.50,0.65)),
  CityPalette(vec3(0.87,0.83,0.75), vec3(0.80,0.76,0.68), vec3(0.91,0.88,0.81), vec3(0.48,0.60,0.38), vec3(0.72,0.59,0.38), vec3(0.86,0.82,0.74), vec3(0.60,0.57,0.51), vec3(0.21,0.54,0.70)),
  CityPalette(vec3(0.86,0.79,0.62), vec3(0.81,0.75,0.58), vec3(0.90,0.83,0.67), vec3(0.49,0.63,0.39), vec3(0.68,0.51,0.32), vec3(0.55,0.41,0.27), vec3(0.76,0.56,0.34), vec3(0.25,0.49,0.67)),
  CityPalette(vec3(0.88,0.76,0.62), vec3(0.83,0.69,0.54), vec3(0.91,0.81,0.68), vec3(0.55,0.61,0.45), vec3(0.79,0.58,0.39), vec3(0.76,0.48,0.37), vec3(0.23,0.67,0.66), vec3(0.26,0.53,0.67)),
  CityPalette(vec3(0.88,0.87,0.82), vec3(0.82,0.80,0.75), vec3(0.93,0.91,0.87), vec3(0.32,0.61,0.36), vec3(0.89,0.85,0.78), vec3(0.75,0.38,0.30), vec3(0.27,0.60,0.49), vec3(0.23,0.54,0.70)),
  CityPalette(vec3(0.65,0.75,0.55), vec3(0.71,0.76,0.60), vec3(0.93,0.91,0.85), vec3(0.31,0.56,0.31), vec3(0.90,0.86,0.75), vec3(0.73,0.61,0.39), vec3(0.73,0.30,0.27), vec3(0.24,0.53,0.65)),
  CityPalette(vec3(0.77,0.77,0.68), vec3(0.73,0.72,0.65), vec3(0.85,0.83,0.78), vec3(0.46,0.61,0.37), vec3(0.75,0.61,0.37), vec3(0.45,0.47,0.52), vec3(0.84,0.68,0.33), vec3(0.26,0.50,0.68)),
  CityPalette(vec3(0.63,0.77,0.54), vec3(0.70,0.78,0.57), vec3(0.56,0.55,0.53), vec3(0.34,0.63,0.35), vec3(0.78,0.65,0.42), vec3(0.63,0.47,0.30), vec3(0.88,0.85,0.79), vec3(0.18,0.60,0.73)),
  CityPalette(vec3(0.58,0.60,0.64), vec3(0.52,0.54,0.59), vec3(0.68,0.69,0.72), vec3(0.38,0.50,0.40), vec3(0.45,0.47,0.52), vec3(0.35,0.37,0.42), vec3(0.88,0.56,0.22), vec3(0.21,0.46,0.63)),
  CityPalette(vec3(0.66,0.79,0.50), vec3(0.61,0.75,0.46), vec3(0.79,0.78,0.67), vec3(0.38,0.64,0.33), vec3(0.45,0.67,0.36), vec3(0.53,0.71,0.40), vec3(0.76,0.54,0.28), vec3(0.27,0.56,0.72)),
  CityPalette(vec3(0.33,0.53,0.35), vec3(0.38,0.58,0.38), vec3(0.55,0.70,0.46), vec3(0.25,0.48,0.30), vec3(0.78,0.59,0.34), vec3(0.68,0.49,0.28), vec3(0.88,0.82,0.55), vec3(0.23,0.54,0.64)),
  CityPalette(vec3(0.80,0.86,0.82), vec3(0.75,0.82,0.78), vec3(0.91,0.93,0.90), vec3(0.40,0.63,0.48), vec3(0.32,0.58,0.56), vec3(0.29,0.48,0.62), vec3(0.88,0.73,0.32), vec3(0.30,0.62,0.72)),
  CityPalette(vec3(0.68,0.82,0.77), vec3(0.60,0.77,0.72), vec3(0.86,0.89,0.84), vec3(0.26,0.58,0.48), vec3(0.84,0.51,0.52), vec3(0.26,0.63,0.59), vec3(0.93,0.78,0.68), vec3(0.16,0.52,0.65)),
  CityPalette(vec3(0.38,0.39,0.43), vec3(0.33,0.34,0.38), vec3(0.26,0.27,0.32), vec3(0.36,0.46,0.38), vec3(0.58,0.51,0.34), vec3(0.24,0.25,0.30), vec3(0.82,0.66,0.30), vec3(0.17,0.36,0.50)),
  CityPalette(vec3(0.84,0.77,0.57), vec3(0.79,0.71,0.50), vec3(0.89,0.81,0.58), vec3(0.48,0.57,0.35), vec3(0.75,0.52,0.23), vec3(0.56,0.37,0.20), vec3(0.88,0.69,0.26), vec3(0.32,0.52,0.56)),
  CityPalette(vec3(0.72,0.82,0.64), vec3(0.66,0.77,0.57), vec3(0.82,0.86,0.70), vec3(0.34,0.62,0.34), vec3(0.58,0.75,0.32), vec3(0.87,0.71,0.34), vec3(0.84,0.48,0.56), vec3(0.26,0.58,0.66)),
  CityPalette(vec3(0.74,0.75,0.76), vec3(0.68,0.70,0.72), vec3(0.80,0.81,0.82), vec3(0.42,0.56,0.45), vec3(0.74,0.54,0.30), vec3(0.34,0.46,0.58), vec3(0.86,0.69,0.32), vec3(0.22,0.47,0.64))
);

vec3 harmonize_city_theme(vec3 rgb, uint theme_mode) {
  if (theme_mode == 1u) {
    float lum = dot(rgb, vec3(0.299, 0.587, 0.114));
    vec3 sepia = vec3(lum * 1.08, lum * 0.92, lum * 0.65);
    return mix(mix(rgb, sepia, 0.56), vec3(0.93, 0.86, 0.69), 0.22);
  }
  if (theme_mode == 2u) {
    float lum = dot(rgb, vec3(0.299, 0.587, 0.114));
    return mix(rgb, vec3(lum), 0.10);
  }
  if (theme_mode >= 3u) return mix(rgb, rgb * vec3(1.02, 1.0, 0.96), 0.15);
  return rgb;
}
"#;
