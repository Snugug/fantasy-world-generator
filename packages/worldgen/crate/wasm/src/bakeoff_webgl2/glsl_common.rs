//! Shared GLSL 300 es preludes for Candidate C: modular `std140` `FrameBlock` (128 B) and
//! `TileDrawBlock` (192 B) matching `bakeoff_runtime::uniforms`, trimmed per-stage cartographic
//! helpers, and `const vec3[27]` lookup tables for the 27-style architectural city palette.

pub const GLSL_HEADER: &str = "#version 300 es\nprecision highp float;\nprecision highp int;\n";

/// Binding 0 (`FrameBlock`, 128 B) in `std140` layout.
pub const GLSL_FRAME_BLOCK: &str = r#"
layout(std140) uniform FrameBlock {
  vec2 viewport_size;
  float zoom;
  float pixel_ratio;
  vec2 sun_dir;
  float px_per_meter;
  float time;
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
"#;

/// Binding 1 (`TileDrawBlock`, 192 B) in `std140` layout.
pub const GLSL_TILE_BLOCK: &str = r#"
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

/// Spatial frequency constant shared by water, gravel bar, and city surface pattern shaders.
pub const GLSL_TWO_PI_4096: &str = "\nconst float TWO_PI_OVER_4096 = 0.0015339807878856412;\n";

/// River/lake water target color resolver (requires `GLSL_FRAME_BLOCK`).
pub const GLSL_WATER_TARGET_HELPER: &str = r#"
vec3 resolve_water_target_rgb(vec3 base_rgb, bool is_salt, bool is_fresh) {
  if (is_salt) {
    vec3 fallback = frame.lake_color.a > 0.01 ? frame.lake_color.rgb : base_rgb;
    return frame.salt_lake_color.a > 0.01 ? frame.salt_lake_color.rgb : fallback;
  }
  if (is_fresh) {
    return frame.lake_color.a > 0.01 ? frame.lake_color.rgb : base_rgb;
  }
  return frame.ocean_color.a > 0.01 ? frame.ocean_color.rgb : base_rgb;
}
"#;

/// Open-track geometry constants and station-visibility gate shared by line vertex/fragment stages.
pub const GLSL_RAIL_CONSTS: &str = r#"
const float OPEN_TRACK_CENTRE_M = 1.70;
const float OPEN_TRACK_HALF_M = 1.35;

float station_tracks_shown(float px_per_meter) {
  return step(0.125, 3.4 * px_per_meter);
}
"#;

/// Twin-rail + sleeper + ballast procedural detail helper shared by macro and city rail shaders.
pub const GLSL_RAIL_DETAIL_HELPER: &str = r#"
vec3 eval_rail_detail(float t, float tr_half_px, float s_px) {
  float detail = smoothstep(1.1, 1.8, tr_half_px);
  float aa_r = clamp(0.6 / max(tr_half_px, 0.5), 0.02, 0.4);
  float rail_half = max(0.13, 0.6 / max(tr_half_px, 0.5));
  float twin = 1.0 - smoothstep(rail_half - aa_r, rail_half + aa_r, abs(t - 0.53));
  float core_t = 1.0 - smoothstep(0.7 - aa_r, 0.7 + aa_r, t);
  float rails = mix(core_t, twin, detail);
  float tie_period = max(4.5, 1.20 * tr_half_px);
  float tie_half = max(0.85, tie_period * 0.16);
  float tie_d = abs(mod(s_px, tie_period) - tie_period * 0.5);
  float tie = (1.0 - smoothstep(tie_half - 0.45, tie_half + 0.45, tie_d)) *
              (1.0 - smoothstep(0.86 - aa_r, 0.86 + aa_r, t));
  float bed = 1.0 - smoothstep(1.0 - aa_r, 1.0 + aa_r, t);
  return vec3(bed, tie, rails);
}
"#;

/// Macro-line helpers (borders, rail tunnels, two-pass roads) used only by `LINE_FS`.
pub const GLSL_MACRO_LINE_HELPERS: &str = r#"
struct LineEval {
  vec4 stroke;
  float aa;
};

LineEval eval_border_line(
  float border_mode,
  vec4 stroke_col,
  vec4 accent_col,
  float abs_y,
  float s_px,
  float line_half_w,
  float aa_y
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
    float u = mod(s_px + 3.2, 24.0);
    float dash_dx = max(abs(u - 3.2) - max(3.2 - bar_half_y, 0.0), 0.0);
    float dash_core = 1.0 - smoothstep(bar_half_y - 0.42, bar_half_y + 0.42, length(vec2(dash_dx, y_px)));
    float dot1 = 1.0 - smoothstep(dot_r - 0.42, dot_r + 0.42, length(vec2(u - 12.2, y_px)));
    float dot2 = 1.0 - smoothstep(dot_r - 0.42, dot_r + 0.42, length(vec2(u - 18.2, y_px)));
    core_mask = max(dash_core, max(dot1, dot2));
    halo_falloff = pow(max(1.0 - smoothstep(0.28, 1.0, abs_y), 0.0), 1.55) * (0.60 + 0.40 * core_mask);
  } else if (border_mode > 1.5) {
    float half_px = max(line_half_w, 0.75);
    float y_px = abs_y * half_px;
    float bar_half_y = clamp(half_px * 0.42, 0.65, 1.35);
    float dot_r = clamp(bar_half_y * 1.25, 0.95, 1.75);
    float u = mod(s_px + 4.5, 20.0);
    float dash_dx = max(abs(u - 4.5) - max(4.5 - bar_half_y, 0.0), 0.0);
    float dash_core = 1.0 - smoothstep(bar_half_y - 0.45, bar_half_y + 0.45, length(vec2(dash_dx, y_px)));
    float dot_core = 1.0 - smoothstep(dot_r - 0.45, dot_r + 0.45, length(vec2(u - 14.5, y_px)));
    core_mask = max(dash_core, dot_core);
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

LineEval eval_rail_tunnel(
  vec4 stroke_col,
  vec4 accent_col,
  vec2 tunnel,
  float abs_y,
  float s_px,
  float aa_y
) {
  vec3 rail_dark = stroke_col.rgb;
  vec3 rail_light = accent_col.a > 0.001 ? accent_col.rgb : vec3(0.98, 0.99, 1.0);
  float code = floor(tunnel.x + 0.5) - 1.0;
  float has_start = mod(code, 2.0);
  float has_end = step(1.5, code);
  float tick_len_px = 2.6;
  float start_tick = has_start * (1.0 - smoothstep(tick_len_px - 0.45, tick_len_px + 0.45, s_px));
  float end_tick = has_end * (1.0 - smoothstep(tick_len_px - 0.45, tick_len_px + 0.45, tunnel.y));
  float portal_tick = max(start_tick, end_tick) * (1.0 - smoothstep(0.92 - aa_y, 0.92 + aa_y, abs_y));

  float dash_px = 9.0;
  float dash_phase = mod(s_px - tick_len_px - 2.0, dash_px);
  float tunnel_dash = (1.0 - smoothstep(dash_px * 0.58 - 0.5, dash_px * 0.58 + 0.5, dash_phase)) *
                      smoothstep(0.0, 0.5, dash_phase);
  float dash_casing = tunnel_dash * (1.0 - smoothstep(0.38 - aa_y, 0.38 + aa_y, abs_y));
  float dash_core = tunnel_dash * (1.0 - smoothstep(0.25 - aa_y, 0.25 + aa_y, abs_y));
  float tunnel_mask = max(dash_casing, portal_tick);
  vec3 dash_col = mix(rail_dark, rail_light, 0.38);
  vec3 rgb = mix(mix(rail_light, dash_col, clamp(dash_core, 0.0, 1.0)), rail_dark, clamp(portal_tick, 0.0, 1.0));
  return LineEval(vec4(rgb, stroke_col.a), tunnel_mask);
}

LineEval eval_two_pass_road(
  vec3 casing_col,
  vec3 deck_col,
  float casing_mask,
  float deck_mask,
  float alpha,
  bool pass_casing,
  bool pass_deck
) {
  if (pass_casing) return LineEval(vec4(casing_col, alpha), casing_mask);
  if (pass_deck) return LineEval(vec4(deck_col, alpha), deck_mask);
  return LineEval(vec4(mix(casing_col, deck_col, clamp(deck_mask, 0.0, 1.0)), alpha), casing_mask);
}
"#;

/// 27-style architectural city palette via `const vec3[27]` lookup tables + theme harmonization.
pub const GLSL_CITY_PALETTE: &str = r#"
struct CityPalette {
  vec3 ground;
  vec3 block_col;
  vec3 plaza;
  vec3 flora;
  vec3 roof_a;
  vec3 roof_b;
  vec3 accent;
  vec3 water_col;
};

const vec3 CITY_GROUND[27] = vec3[27](
  vec3(0.92,0.89,0.83), vec3(0.87,0.83,0.75), vec3(0.85,0.83,0.77),
  vec3(0.84,0.80,0.72), vec3(0.93,0.87,0.73), vec3(0.94,0.86,0.69),
  vec3(0.91,0.84,0.71), vec3(0.76,0.80,0.64), vec3(0.89,0.88,0.83),
  vec3(0.84,0.83,0.69), vec3(0.86,0.72,0.58), vec3(0.87,0.83,0.75),
  vec3(0.86,0.79,0.62), vec3(0.88,0.76,0.62), vec3(0.88,0.87,0.82),
  vec3(0.65,0.75,0.55), vec3(0.77,0.77,0.68), vec3(0.63,0.77,0.54),
  vec3(0.58,0.60,0.64), vec3(0.66,0.79,0.50), vec3(0.33,0.53,0.35),
  vec3(0.80,0.86,0.82), vec3(0.68,0.82,0.77), vec3(0.38,0.39,0.43),
  vec3(0.84,0.77,0.57), vec3(0.72,0.82,0.64), vec3(0.74,0.75,0.76)
);
const vec3 CITY_BLOCK[27] = vec3[27](
  vec3(0.87,0.83,0.76), vec3(0.82,0.78,0.70), vec3(0.77,0.74,0.68),
  vec3(0.78,0.74,0.65), vec3(0.88,0.81,0.66), vec3(0.89,0.80,0.61),
  vec3(0.86,0.77,0.63), vec3(0.72,0.76,0.59), vec3(0.84,0.82,0.77),
  vec3(0.79,0.78,0.63), vec3(0.80,0.65,0.50), vec3(0.80,0.76,0.68),
  vec3(0.81,0.75,0.58), vec3(0.83,0.69,0.54), vec3(0.82,0.80,0.75),
  vec3(0.71,0.76,0.60), vec3(0.73,0.72,0.65), vec3(0.70,0.78,0.57),
  vec3(0.52,0.54,0.59), vec3(0.61,0.75,0.46), vec3(0.38,0.58,0.38),
  vec3(0.75,0.82,0.78), vec3(0.60,0.77,0.72), vec3(0.33,0.34,0.38),
  vec3(0.79,0.71,0.50), vec3(0.66,0.77,0.57), vec3(0.68,0.70,0.72)
);
const vec3 CITY_PLAZA[27] = vec3[27](
  vec3(0.94,0.91,0.85), vec3(0.85,0.82,0.77), vec3(0.81,0.77,0.70),
  vec3(0.86,0.82,0.75), vec3(0.94,0.88,0.76), vec3(0.95,0.90,0.78),
  vec3(0.93,0.86,0.74), vec3(0.84,0.79,0.67), vec3(0.91,0.89,0.85),
  vec3(0.86,0.80,0.68), vec3(0.88,0.76,0.63), vec3(0.91,0.88,0.81),
  vec3(0.90,0.83,0.67), vec3(0.91,0.81,0.68), vec3(0.93,0.91,0.87),
  vec3(0.93,0.91,0.85), vec3(0.85,0.83,0.78), vec3(0.56,0.55,0.53),
  vec3(0.68,0.69,0.72), vec3(0.79,0.78,0.67), vec3(0.55,0.70,0.46),
  vec3(0.91,0.93,0.90), vec3(0.86,0.89,0.84), vec3(0.26,0.27,0.32),
  vec3(0.89,0.81,0.58), vec3(0.82,0.86,0.70), vec3(0.80,0.81,0.82)
);
const vec3 CITY_FLORA[27] = vec3[27](
  vec3(0.50,0.64,0.42), vec3(0.47,0.63,0.40), vec3(0.43,0.57,0.41),
  vec3(0.45,0.60,0.38), vec3(0.35,0.62,0.38), vec3(0.40,0.60,0.34),
  vec3(0.42,0.62,0.36), vec3(0.35,0.58,0.33), vec3(0.44,0.62,0.42),
  vec3(0.56,0.65,0.43), vec3(0.42,0.58,0.34), vec3(0.48,0.60,0.38),
  vec3(0.49,0.63,0.39), vec3(0.55,0.61,0.45), vec3(0.32,0.61,0.36),
  vec3(0.31,0.56,0.31), vec3(0.46,0.61,0.37), vec3(0.34,0.63,0.35),
  vec3(0.38,0.50,0.40), vec3(0.38,0.64,0.33), vec3(0.25,0.48,0.30),
  vec3(0.40,0.63,0.48), vec3(0.26,0.58,0.48), vec3(0.36,0.46,0.38),
  vec3(0.48,0.57,0.35), vec3(0.34,0.62,0.34), vec3(0.42,0.56,0.45)
);
const vec3 CITY_ROOF_A[27] = vec3[27](
  vec3(0.76,0.44,0.31), vec3(0.70,0.37,0.28), vec3(0.54,0.40,0.29),
  vec3(0.58,0.45,0.32), vec3(0.82,0.68,0.48), vec3(0.78,0.60,0.40),
  vec3(0.76,0.45,0.32), vec3(0.64,0.42,0.27), vec3(0.36,0.42,0.50),
  vec3(0.95,0.93,0.87), vec3(0.73,0.42,0.28), vec3(0.72,0.59,0.38),
  vec3(0.68,0.51,0.32), vec3(0.79,0.58,0.39), vec3(0.89,0.85,0.78),
  vec3(0.90,0.86,0.75), vec3(0.75,0.61,0.37), vec3(0.78,0.65,0.42),
  vec3(0.45,0.47,0.52), vec3(0.45,0.67,0.36), vec3(0.78,0.59,0.34),
  vec3(0.32,0.58,0.56), vec3(0.84,0.51,0.52), vec3(0.58,0.51,0.34),
  vec3(0.75,0.52,0.23), vec3(0.58,0.75,0.32), vec3(0.74,0.54,0.30)
);
const vec3 CITY_ROOF_B[27] = vec3[27](
  vec3(0.88,0.81,0.70), vec3(0.42,0.45,0.51), vec3(0.66,0.31,0.25),
  vec3(0.46,0.39,0.34), vec3(0.87,0.79,0.64), vec3(0.84,0.70,0.52),
  vec3(0.82,0.60,0.38), vec3(0.75,0.44,0.30), vec3(0.31,0.35,0.41),
  vec3(0.87,0.83,0.74), vec3(0.79,0.55,0.36), vec3(0.86,0.82,0.74),
  vec3(0.55,0.41,0.27), vec3(0.76,0.48,0.37), vec3(0.75,0.38,0.30),
  vec3(0.73,0.61,0.39), vec3(0.45,0.47,0.52), vec3(0.63,0.47,0.30),
  vec3(0.35,0.37,0.42), vec3(0.53,0.71,0.40), vec3(0.68,0.49,0.28),
  vec3(0.29,0.48,0.62), vec3(0.26,0.63,0.59), vec3(0.24,0.25,0.30),
  vec3(0.56,0.37,0.20), vec3(0.87,0.71,0.34), vec3(0.34,0.46,0.58)
);
const vec3 CITY_ACCENT[27] = vec3[27](
  vec3(0.85,0.68,0.40), vec3(0.60,0.50,0.37), vec3(0.51,0.57,0.44),
  vec3(0.28,0.64,0.54), vec3(0.18,0.56,0.71), vec3(0.86,0.74,0.44),
  vec3(0.85,0.53,0.34), vec3(0.82,0.67,0.42), vec3(0.74,0.24,0.20),
  vec3(0.66,0.30,0.24), vec3(0.82,0.63,0.32), vec3(0.60,0.57,0.51),
  vec3(0.76,0.56,0.34), vec3(0.23,0.67,0.66), vec3(0.27,0.60,0.49),
  vec3(0.73,0.30,0.27), vec3(0.84,0.68,0.33), vec3(0.88,0.85,0.79),
  vec3(0.88,0.56,0.22), vec3(0.76,0.54,0.28), vec3(0.88,0.82,0.55),
  vec3(0.88,0.73,0.32), vec3(0.93,0.78,0.68), vec3(0.82,0.66,0.30),
  vec3(0.88,0.69,0.26), vec3(0.84,0.48,0.56), vec3(0.86,0.69,0.32)
);
const vec3 CITY_WATER[27] = vec3[27](
  vec3(0.27,0.53,0.73), vec3(0.26,0.48,0.67), vec3(0.22,0.44,0.63),
  vec3(0.25,0.48,0.66), vec3(0.22,0.55,0.72), vec3(0.22,0.52,0.70),
  vec3(0.24,0.54,0.68), vec3(0.23,0.52,0.66), vec3(0.26,0.51,0.68),
  vec3(0.28,0.50,0.66), vec3(0.26,0.50,0.65), vec3(0.21,0.54,0.70),
  vec3(0.25,0.49,0.67), vec3(0.26,0.53,0.67), vec3(0.23,0.54,0.70),
  vec3(0.24,0.53,0.65), vec3(0.26,0.50,0.68), vec3(0.18,0.60,0.73),
  vec3(0.21,0.46,0.63), vec3(0.27,0.56,0.72), vec3(0.23,0.54,0.64),
  vec3(0.30,0.62,0.72), vec3(0.16,0.52,0.65), vec3(0.17,0.36,0.50),
  vec3(0.32,0.52,0.56), vec3(0.26,0.58,0.66), vec3(0.22,0.47,0.64)
);

CityPalette get_city_palette(int s) {
  int i = clamp(s, 0, 26);
  return CityPalette(
    CITY_GROUND[i], CITY_BLOCK[i], CITY_PLAZA[i], CITY_FLORA[i],
    CITY_ROOF_A[i], CITY_ROOF_B[i], CITY_ACCENT[i], CITY_WATER[i]
  );
}

vec3 harmonize_city_theme(vec3 rgb, uint theme_mode) {
  if (theme_mode == 1u) {
    float lum = dot(rgb, vec3(0.299, 0.587, 0.114));
    vec3 sepia = vec3(lum * 1.08, lum * 0.92, lum * 0.65);
    vec3 warm = mix(rgb, sepia, 0.56);
    return mix(warm, vec3(0.93, 0.86, 0.69), 0.22);
  }
  if (theme_mode == 2u) {
    float lum = dot(rgb, vec3(0.299, 0.587, 0.114));
    return mix(rgb, vec3(lum), 0.10);
  }
  if (theme_mode >= 3u) {
    return mix(rgb, rgb * vec3(1.02, 1.0, 0.96), 0.15);
  }
  return rgb;
}
"#;
