// Shared Idiomatic WebGPU WGSL Prelude for Issue #55 Rendering Bake-Off (Candidates A & B).
// Concatenate `common.wgsl + "\n" + <shader>.wgsl` directly — zero regex rewriting, zero GL shims.
// Native WebGPU conventions: clip Z in [0, 1], top-down framebuffer/texture UV (v = 0 at top).

struct FrameUniforms {
  viewport_size: vec2<f32>,   // offset 0   (CSS px)
  zoom: f32,                  // offset 8
  pixel_ratio: f32,           // offset 12
  sun_dir: vec2<f32>,         // offset 16
  px_per_meter: f32,          // offset 24
  time: f32,                  // offset 28
  theme_mode: u32,            // offset 32  (0 = clean-atlas, 1 = fantasy-parchment)
  _pad0: u32,                 // offset 36
  grain_strength: f32,        // offset 40
  vignette_strength: f32,     // offset 44
  ocean_bg_color: vec4<f32>,  // offset 48
  ocean_color: vec4<f32>,     // offset 64
  lake_color: vec4<f32>,      // offset 80
  salt_lake_color: vec4<f32>, // offset 96
  shallow_tint: vec4<f32>,    // offset 112
};

struct TileDrawUniforms {
  tile_matrix: mat4x4<f32>,   // offset 0..64   (maps tile [0..4096] or RTC chunk -> WebGPU NDC)
  tile_coord: vec4<f32>,      // offset 64..80  (x, y, z, layer_opacity)
  params0: vec4<f32>,         // offset 80..96  (layer-specific parameters)
  params1: vec4<f32>,         // offset 96..112 (layer-specific parameters)
  color_a: vec4<f32>,         // offset 112..128 (fillColor / strokeColor / textColor / waterColor)
  color_b: vec4<f32>,         // offset 128..144 (seaStrokeColor / haloColor / saltCoastColor / saltLakeColor)
  color_c: vec4<f32>,         // offset 144..160 (accentColor / extra)
  extra: vec4<f32>,           // offset 160..176 (texDim.xy, reserved, chunk_scale if > 0)
  _pad1: vec4<f32>,           // offset 176..192 (reserved)
};

// Semantic 4-channel MRT scene output:
//   aux.r = open ocean mask (1.0 ONLY on map-ocean; 0.0 on land, lakes, rivers, river-water)
//   aux.g = dry land mask (1.0 ONLY on dry land / solid structures; 0.0 on ocean, lakes, rivers)
//   aux.b = lake salinity mask (0.0 non-lake, 0.5 freshwater lake, 1.0 saltwater lake)
//   aux.a = map sheet mask (1.0 for base mask writers, 0.0 for overlays preserving aux)
struct MrtOut {
  @location(0) color: vec4<f32>,
  @location(1) aux: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(1) @binding(0) var<uniform> tile: TileDrawUniforms;

const TWO_PI: f32 = 6.28318530718;
const TWO_PI_OVER_4096: f32 = 0.0015339807878856412;
const OPEN_TRACK_CENTRE_M: f32 = 1.70;
const OPEN_TRACK_HALF_M: f32 = 1.35;

// Floored modulo matching GLSL `mod(x, y)` for negative inputs (WGSL `%` is truncated remainder).
fn mod_f32(x: f32, y: f32) -> f32 {
  return x - y * floor(x / y);
}

fn mod_vec2(x: vec2<f32>, y: f32) -> vec2<f32> {
  return x - y * floor(x / y);
}

// Whether open-line rails switch to street-level multi-track geometry (0.0 or 1.0, never faded).
fn station_tracks_shown(px_per_meter: f32) -> f32 {
  return step(0.125, 3.4 * px_per_meter);
}

// Resolves mouth blend target color (ocean, freshwater lake, or saltwater lake) from FrameUniforms.
fn resolve_water_target_rgb(base_rgb: vec3<f32>, is_salt: bool, is_fresh: bool) -> vec3<f32> {
  if (is_salt) {
    let fallback = select(base_rgb, frame.lake_color.rgb, frame.lake_color.a > 0.01);
    return select(fallback, frame.salt_lake_color.rgb, frame.salt_lake_color.a > 0.01);
  }
  if (is_fresh) {
    return select(base_rgb, frame.lake_color.rgb, frame.lake_color.a > 0.01);
  }
  return select(base_rgb, frame.ocean_color.rgb, frame.ocean_color.a > 0.01);
}

// Evaluates physical single-track cross-section: returns vec3(bed_mask, tie_val, rail_val).
// Shared by macro `line.wgsl`/`line_pull.wgsl` and urban `city_line.wgsl`/`city_line_pull.wgsl`.
fn eval_rail_detail(t: f32, tr_half_px: f32, s_px: f32) -> vec3<f32> {
  let detail = smoothstep(1.1, 1.8, tr_half_px);
  let aa_r = clamp(0.6 / max(tr_half_px, 0.5), 0.02, 0.4);
  let rail_half = max(0.13, 0.6 / max(tr_half_px, 0.5));
  let twin = 1.0 - smoothstep(rail_half - aa_r, rail_half + aa_r, abs(t - 0.53));
  let core_t = 1.0 - smoothstep(0.7 - aa_r, 0.7 + aa_r, t);
  let rails = mix(core_t, twin, detail);
  let tie_period = max(4.5, 1.20 * tr_half_px);
  let tie_half = max(0.85, tie_period * 0.16);
  let tie_d = abs(mod_f32(s_px, tie_period) - tie_period * 0.5);
  let tie = (1.0 - smoothstep(tie_half - 0.45, tie_half + 0.45, tie_d)) * (1.0 - smoothstep(0.86 - aa_r, 0.86 + aa_r, t));
  let bed = 1.0 - smoothstep(1.0 - aa_r, 1.0 + aa_r, t);
  return vec3<f32>(bed, tie, rails);
}

struct LineEval {
  stroke: vec4<f32>,
  aa: f32,
};

// 3-tier administrative border evaluator (mode 1: solid + halo, 2: dash-dot, 3: dash-double-dot).
fn eval_border_line(
  border_mode: f32,
  stroke_col: vec4<f32>,
  accent_col: vec4<f32>,
  abs_y: f32,
  s_px: f32,
  line_half_w: f32,
  aa_y: f32,
) -> LineEval {
  let halo_rgb = select(vec3<f32>(0.97, 0.96, 0.93), accent_col.rgb, accent_col.a > 0.001);
  let halo_base_a = select(0.48, accent_col.a, accent_col.a > 0.001);
  var core_mask = 0.0;
  var halo_falloff = 0.0;

  if (border_mode > 2.5) {
    let half_px = max(line_half_w, 0.75);
    let y_px = abs_y * half_px;
    let bar_half_y = clamp(half_px * 0.38, 0.55, 1.05);
    let dot_r = clamp(bar_half_y * 1.28, 0.85, 1.45);
    let u = mod_f32(s_px + 3.2, 24.0);
    let dash_dx = max(abs(u - 3.2) - max(3.2 - bar_half_y, 0.0), 0.0);
    let dash_core = 1.0 - smoothstep(bar_half_y - 0.42, bar_half_y + 0.42, length(vec2<f32>(dash_dx, y_px)));
    let dot1 = 1.0 - smoothstep(dot_r - 0.42, dot_r + 0.42, length(vec2<f32>(u - 12.2, y_px)));
    let dot2 = 1.0 - smoothstep(dot_r - 0.42, dot_r + 0.42, length(vec2<f32>(u - 18.2, y_px)));
    core_mask = max(dash_core, max(dot1, dot2));
    halo_falloff = pow(max(1.0 - smoothstep(0.28, 1.0, abs_y), 0.0), 1.55) * (0.60 + 0.40 * core_mask);
  } else if (border_mode > 1.5) {
    let half_px = max(line_half_w, 0.75);
    let y_px = abs_y * half_px;
    let bar_half_y = clamp(half_px * 0.42, 0.65, 1.35);
    let dot_r = clamp(bar_half_y * 1.25, 0.95, 1.75);
    let u = mod_f32(s_px + 4.5, 20.0);
    let dash_dx = max(abs(u - 4.5) - max(4.5 - bar_half_y, 0.0), 0.0);
    let dash_core = 1.0 - smoothstep(bar_half_y - 0.45, bar_half_y + 0.45, length(vec2<f32>(dash_dx, y_px)));
    let dot_core = 1.0 - smoothstep(dot_r - 0.45, dot_r + 0.45, length(vec2<f32>(u - 14.5, y_px)));
    core_mask = max(dash_core, dot_core);
    halo_falloff = pow(max(1.0 - smoothstep(0.30, 1.0, abs_y), 0.0), 1.45) * (0.65 + 0.35 * core_mask);
  } else {
    core_mask = 1.0 - smoothstep(0.38 - aa_y, 0.38 + aa_y, abs_y);
    halo_falloff = pow(max(1.0 - smoothstep(0.28, 1.0, abs_y), 0.0), 1.6);
  }

  let core_a = stroke_col.a * core_mask;
  let halo_a = halo_base_a * halo_falloff * (1.0 - core_mask);
  let out_a = core_a + halo_a;
  let rgb = (stroke_col.rgb * core_a + halo_rgb * halo_a) / max(out_a, 0.0001);
  return LineEval(vec4<f32>(rgb, out_a), select(0.0, 1.0, out_a >= 0.01));
}

// Railway tunnel dashed core + portal ticks (drawn in Pass 6 or single-pass fallback).
fn eval_rail_tunnel(
  stroke_col: vec4<f32>,
  accent_col: vec4<f32>,
  tunnel: vec2<f32>,
  abs_y: f32,
  s_px: f32,
  aa_y: f32,
) -> LineEval {
  let rail_dark = stroke_col.rgb;
  let rail_light = select(vec3<f32>(0.98, 0.99, 1.0), accent_col.rgb, accent_col.a > 0.001);
  let code = floor(tunnel.x + 0.5) - 1.0;
  let has_start = mod_f32(code, 2.0);
  let has_end = step(1.5, code);
  let tick_len_px = 2.6;
  let start_tick = has_start * (1.0 - smoothstep(tick_len_px - 0.45, tick_len_px + 0.45, s_px));
  let end_tick = has_end * (1.0 - smoothstep(tick_len_px - 0.45, tick_len_px + 0.45, tunnel.y));
  let portal_tick = max(start_tick, end_tick) * (1.0 - smoothstep(0.92 - aa_y, 0.92 + aa_y, abs_y));

  let dash_px = 9.0;
  let dash_phase = mod_f32(s_px - tick_len_px - 2.0, dash_px);
  let tunnel_dash = (1.0 - smoothstep(dash_px * 0.58 - 0.5, dash_px * 0.58 + 0.5, dash_phase)) * smoothstep(0.0, 0.5, dash_phase);
  let dash_casing = tunnel_dash * (1.0 - smoothstep(0.38 - aa_y, 0.38 + aa_y, abs_y));
  let dash_core = tunnel_dash * (1.0 - smoothstep(0.25 - aa_y, 0.25 + aa_y, abs_y));
  let tunnel_mask = max(dash_casing, portal_tick);
  let dash_col = mix(rail_dark, rail_light, 0.38);
  let rgb = mix(mix(rail_light, dash_col, clamp(dash_core, 0.0, 1.0)), rail_dark, clamp(portal_tick, 0.0, 1.0));
  return LineEval(vec4<f32>(rgb, stroke_col.a), tunnel_mask);
}

// Selects casing, deck, or combined RGB & mask for 2-pass road/bridge compositing.
fn eval_two_pass_road(
  casing_col: vec3<f32>,
  deck_col: vec3<f32>,
  casing_mask: f32,
  deck_mask: f32,
  alpha: f32,
  pass_casing: bool,
  pass_deck: bool,
) -> LineEval {
  if (pass_casing) {
    return LineEval(vec4<f32>(casing_col, alpha), casing_mask);
  }
  if (pass_deck) {
    return LineEval(vec4<f32>(deck_col, alpha), deck_mask);
  }
  return LineEval(vec4<f32>(mix(casing_col, deck_col, clamp(deck_mask, 0.0, 1.0)), alpha), casing_mask);
}

// Packed 64-byte segment record for direct vertex-pulling shaders (`line_pull.wgsl`, `city_line_pull.wgsl`).
// Exact match to `bakeoff_tiles::line_extrude::append_run_as_clipped_segments` (16 x f32).
struct WorldLineSegment {
  p01: vec4<f32>,          // (x0, y0, x1, y1)
  dist_meta: vec4<f32>,    // (dist0, dist1, fid, cat)
  scalars_prev: vec4<f32>, // (scalar_a, scalar_b, join_prev_x, join_prev_y)
  next_flags: vec4<f32>,   // (join_next_x, join_next_y, flags, max_miter)
};

struct PulledLineVert {
  pos: vec2<f32>,
  extrude: vec2<f32>,
  dir: vec2<f32>,
  uv: vec2<f32>,
  fmeta: vec4<f32>,
  valid: bool,
};

fn miter_extrude_dir(d_in: vec2<f32>, d_out: vec2<f32>, fallback_n: vec2<f32>, max_miter: f32) -> vec2<f32> {
  if (dot(d_in, d_out) <= -0.25) {
    return fallback_n;
  }
  let n1 = vec2<f32>(-d_in.y, d_in.x);
  let n2 = vec2<f32>(-d_out.y, d_out.x);
  let m = n1 + n2;
  let m_len = length(m);
  if (m_len < 1e-4) {
    return fallback_n;
  }
  let mid = m / m_len;
  let denom = max(dot(mid, n1), 1.0 / max_miter);
  return mid * min(1.0 / denom, max_miter);
}

// Pulls vertex `vi` (0..6) of a 2-triangle extruded segment quad with clamped miter joins.
fn pull_segment_vertex(seg: WorldLineSegment, vi: u32) -> PulledLineVert {
  let p0 = seg.p01.xy;
  let p1 = seg.p01.zw;
  let d = p1 - p0;
  let seg_len = length(d);
  if (seg_len <= 1e-6) {
    return PulledLineVert(vec2<f32>(0.0), vec2<f32>(0.0), vec2<f32>(1.0, 0.0), vec2<f32>(0.0), vec4<f32>(0.0), false);
  }
  let dir = d / seg_len;
  let n = vec2<f32>(-dir.y, dir.x);
  let flags = u32(seg.next_flags.z + 0.5);
  let max_miter = max(seg.next_flags.w, 1.0);

  var e0 = n;
  if ((flags & 1u) != 0u) {
    let prev_v = p0 - seg.scalars_prev.zw;
    let prev_len = length(prev_v);
    if (prev_len > 1e-6) {
      e0 = miter_extrude_dir(prev_v / prev_len, dir, n, max_miter);
    }
  }
  var e1 = n;
  if ((flags & 2u) != 0u) {
    let next_v = seg.next_flags.xy - p1;
    let next_len = length(next_v);
    if (next_len > 1e-6) {
      e1 = miter_extrude_dir(dir, next_v / next_len, n, max_miter);
    }
  }

  let is_end1 = (vi == 2u) || (vi == 3u) || (vi == 5u);
  let side = select(-1.0, 1.0, (vi == 1u) || (vi == 4u) || (vi == 5u));
  let pos = select(p0, p1, is_end1);
  let extrude = select(e0, e1, is_end1) * side;
  let dist = select(seg.dist_meta.x, seg.dist_meta.y, is_end1);
  let fmeta = vec4<f32>(seg.dist_meta.z, seg.dist_meta.w, seg.scalars_prev.x, seg.scalars_prev.y);
  return PulledLineVert(pos, extrude, dir, vec2<f32>(dist, side), fmeta, true);
}

struct CityPalette {
  ground: vec3<f32>,
  block_col: vec3<f32>,
  plaza: vec3<f32>,
  flora: vec3<f32>,
  roof_a: vec3<f32>,
  roof_b: vec3<f32>,
  accent: vec3<f32>,
  water_col: vec3<f32>,
};

// Constant 27-style architectural palette table (eliminates 27-case switch bytecode).
const CITY_PALETTES: array<CityPalette, 27> = array<CityPalette, 27>(
  CityPalette(vec3<f32>(0.92,0.89,0.83), vec3<f32>(0.87,0.83,0.76), vec3<f32>(0.94,0.91,0.85), vec3<f32>(0.50,0.64,0.42), vec3<f32>(0.76,0.44,0.31), vec3<f32>(0.88,0.81,0.70), vec3<f32>(0.85,0.68,0.40), vec3<f32>(0.27,0.53,0.73)),
  CityPalette(vec3<f32>(0.87,0.83,0.75), vec3<f32>(0.82,0.78,0.70), vec3<f32>(0.85,0.82,0.77), vec3<f32>(0.47,0.63,0.40), vec3<f32>(0.70,0.37,0.28), vec3<f32>(0.42,0.45,0.51), vec3<f32>(0.60,0.50,0.37), vec3<f32>(0.26,0.48,0.67)),
  CityPalette(vec3<f32>(0.85,0.83,0.77), vec3<f32>(0.77,0.74,0.68), vec3<f32>(0.81,0.77,0.70), vec3<f32>(0.43,0.57,0.41), vec3<f32>(0.54,0.40,0.29), vec3<f32>(0.66,0.31,0.25), vec3<f32>(0.51,0.57,0.44), vec3<f32>(0.22,0.44,0.63)),
  CityPalette(vec3<f32>(0.84,0.80,0.72), vec3<f32>(0.78,0.74,0.65), vec3<f32>(0.86,0.82,0.75), vec3<f32>(0.45,0.60,0.38), vec3<f32>(0.58,0.45,0.32), vec3<f32>(0.46,0.39,0.34), vec3<f32>(0.28,0.64,0.54), vec3<f32>(0.25,0.48,0.66)),
  CityPalette(vec3<f32>(0.93,0.87,0.73), vec3<f32>(0.88,0.81,0.66), vec3<f32>(0.94,0.88,0.76), vec3<f32>(0.35,0.62,0.38), vec3<f32>(0.82,0.68,0.48), vec3<f32>(0.87,0.79,0.64), vec3<f32>(0.18,0.56,0.71), vec3<f32>(0.22,0.55,0.72)),
  CityPalette(vec3<f32>(0.94,0.86,0.69), vec3<f32>(0.89,0.80,0.61), vec3<f32>(0.95,0.90,0.78), vec3<f32>(0.40,0.60,0.34), vec3<f32>(0.78,0.60,0.40), vec3<f32>(0.84,0.70,0.52), vec3<f32>(0.86,0.74,0.44), vec3<f32>(0.22,0.52,0.70)),
  CityPalette(vec3<f32>(0.91,0.84,0.71), vec3<f32>(0.86,0.77,0.63), vec3<f32>(0.93,0.86,0.74), vec3<f32>(0.42,0.62,0.36), vec3<f32>(0.76,0.45,0.32), vec3<f32>(0.82,0.60,0.38), vec3<f32>(0.85,0.53,0.34), vec3<f32>(0.24,0.54,0.68)),
  CityPalette(vec3<f32>(0.76,0.80,0.64), vec3<f32>(0.72,0.76,0.59), vec3<f32>(0.84,0.79,0.67), vec3<f32>(0.35,0.58,0.33), vec3<f32>(0.64,0.42,0.27), vec3<f32>(0.75,0.44,0.30), vec3<f32>(0.82,0.67,0.42), vec3<f32>(0.23,0.52,0.66)),
  CityPalette(vec3<f32>(0.89,0.88,0.83), vec3<f32>(0.84,0.82,0.77), vec3<f32>(0.91,0.89,0.85), vec3<f32>(0.44,0.62,0.42), vec3<f32>(0.36,0.42,0.50), vec3<f32>(0.31,0.35,0.41), vec3<f32>(0.74,0.24,0.20), vec3<f32>(0.26,0.51,0.68)),
  CityPalette(vec3<f32>(0.84,0.83,0.69), vec3<f32>(0.79,0.78,0.63), vec3<f32>(0.86,0.80,0.68), vec3<f32>(0.56,0.65,0.43), vec3<f32>(0.95,0.93,0.87), vec3<f32>(0.87,0.83,0.74), vec3<f32>(0.66,0.30,0.24), vec3<f32>(0.28,0.50,0.66)),
  CityPalette(vec3<f32>(0.86,0.72,0.58), vec3<f32>(0.80,0.65,0.50), vec3<f32>(0.88,0.76,0.63), vec3<f32>(0.42,0.58,0.34), vec3<f32>(0.73,0.42,0.28), vec3<f32>(0.79,0.55,0.36), vec3<f32>(0.82,0.63,0.32), vec3<f32>(0.26,0.50,0.65)),
  CityPalette(vec3<f32>(0.87,0.83,0.75), vec3<f32>(0.80,0.76,0.68), vec3<f32>(0.91,0.88,0.81), vec3<f32>(0.48,0.60,0.38), vec3<f32>(0.72,0.59,0.38), vec3<f32>(0.86,0.82,0.74), vec3<f32>(0.60,0.57,0.51), vec3<f32>(0.21,0.54,0.70)),
  CityPalette(vec3<f32>(0.86,0.79,0.62), vec3<f32>(0.81,0.75,0.58), vec3<f32>(0.90,0.83,0.67), vec3<f32>(0.49,0.63,0.39), vec3<f32>(0.68,0.51,0.32), vec3<f32>(0.55,0.41,0.27), vec3<f32>(0.76,0.56,0.34), vec3<f32>(0.25,0.49,0.67)),
  CityPalette(vec3<f32>(0.88,0.76,0.62), vec3<f32>(0.83,0.69,0.54), vec3<f32>(0.91,0.81,0.68), vec3<f32>(0.55,0.61,0.45), vec3<f32>(0.79,0.58,0.39), vec3<f32>(0.76,0.48,0.37), vec3<f32>(0.23,0.67,0.66), vec3<f32>(0.26,0.53,0.67)),
  CityPalette(vec3<f32>(0.88,0.87,0.82), vec3<f32>(0.82,0.80,0.75), vec3<f32>(0.93,0.91,0.87), vec3<f32>(0.32,0.61,0.36), vec3<f32>(0.89,0.85,0.78), vec3<f32>(0.75,0.38,0.30), vec3<f32>(0.27,0.60,0.49), vec3<f32>(0.23,0.54,0.70)),
  CityPalette(vec3<f32>(0.65,0.75,0.55), vec3<f32>(0.71,0.76,0.60), vec3<f32>(0.93,0.91,0.85), vec3<f32>(0.31,0.56,0.31), vec3<f32>(0.90,0.86,0.75), vec3<f32>(0.73,0.61,0.39), vec3<f32>(0.73,0.30,0.27), vec3<f32>(0.24,0.53,0.65)),
  CityPalette(vec3<f32>(0.77,0.77,0.68), vec3<f32>(0.73,0.72,0.65), vec3<f32>(0.85,0.83,0.78), vec3<f32>(0.46,0.61,0.37), vec3<f32>(0.75,0.61,0.37), vec3<f32>(0.45,0.47,0.52), vec3<f32>(0.84,0.68,0.33), vec3<f32>(0.26,0.50,0.68)),
  CityPalette(vec3<f32>(0.63,0.77,0.54), vec3<f32>(0.70,0.78,0.57), vec3<f32>(0.56,0.55,0.53), vec3<f32>(0.34,0.63,0.35), vec3<f32>(0.78,0.65,0.42), vec3<f32>(0.63,0.47,0.30), vec3<f32>(0.88,0.85,0.79), vec3<f32>(0.18,0.60,0.73)),
  CityPalette(vec3<f32>(0.58,0.60,0.64), vec3<f32>(0.52,0.54,0.59), vec3<f32>(0.68,0.69,0.72), vec3<f32>(0.38,0.50,0.40), vec3<f32>(0.45,0.47,0.52), vec3<f32>(0.35,0.37,0.42), vec3<f32>(0.88,0.56,0.22), vec3<f32>(0.21,0.46,0.63)),
  CityPalette(vec3<f32>(0.66,0.79,0.50), vec3<f32>(0.61,0.75,0.46), vec3<f32>(0.79,0.78,0.67), vec3<f32>(0.38,0.64,0.33), vec3<f32>(0.45,0.67,0.36), vec3<f32>(0.53,0.71,0.40), vec3<f32>(0.76,0.54,0.28), vec3<f32>(0.27,0.56,0.72)),
  CityPalette(vec3<f32>(0.33,0.53,0.35), vec3<f32>(0.38,0.58,0.38), vec3<f32>(0.55,0.70,0.46), vec3<f32>(0.25,0.48,0.30), vec3<f32>(0.78,0.59,0.34), vec3<f32>(0.68,0.49,0.28), vec3<f32>(0.88,0.82,0.55), vec3<f32>(0.23,0.54,0.64)),
  CityPalette(vec3<f32>(0.80,0.86,0.82), vec3<f32>(0.75,0.82,0.78), vec3<f32>(0.91,0.93,0.90), vec3<f32>(0.40,0.63,0.48), vec3<f32>(0.32,0.58,0.56), vec3<f32>(0.29,0.48,0.62), vec3<f32>(0.88,0.73,0.32), vec3<f32>(0.30,0.62,0.72)),
  CityPalette(vec3<f32>(0.68,0.82,0.77), vec3<f32>(0.60,0.77,0.72), vec3<f32>(0.86,0.89,0.84), vec3<f32>(0.26,0.58,0.48), vec3<f32>(0.84,0.51,0.52), vec3<f32>(0.26,0.63,0.59), vec3<f32>(0.93,0.78,0.68), vec3<f32>(0.16,0.52,0.65)),
  CityPalette(vec3<f32>(0.38,0.39,0.43), vec3<f32>(0.33,0.34,0.38), vec3<f32>(0.26,0.27,0.32), vec3<f32>(0.36,0.46,0.38), vec3<f32>(0.58,0.51,0.34), vec3<f32>(0.24,0.25,0.30), vec3<f32>(0.82,0.66,0.30), vec3<f32>(0.17,0.36,0.50)),
  CityPalette(vec3<f32>(0.84,0.77,0.57), vec3<f32>(0.79,0.71,0.50), vec3<f32>(0.89,0.81,0.58), vec3<f32>(0.48,0.57,0.35), vec3<f32>(0.75,0.52,0.23), vec3<f32>(0.56,0.37,0.20), vec3<f32>(0.88,0.69,0.26), vec3<f32>(0.32,0.52,0.56)),
  CityPalette(vec3<f32>(0.72,0.82,0.64), vec3<f32>(0.66,0.77,0.57), vec3<f32>(0.82,0.86,0.70), vec3<f32>(0.34,0.62,0.34), vec3<f32>(0.58,0.75,0.32), vec3<f32>(0.87,0.71,0.34), vec3<f32>(0.84,0.48,0.56), vec3<f32>(0.26,0.58,0.66)),
  CityPalette(vec3<f32>(0.74,0.75,0.76), vec3<f32>(0.68,0.70,0.72), vec3<f32>(0.80,0.81,0.82), vec3<f32>(0.42,0.56,0.45), vec3<f32>(0.74,0.54,0.30), vec3<f32>(0.34,0.46,0.58), vec3<f32>(0.86,0.69,0.32), vec3<f32>(0.22,0.47,0.64))
);
var<private> CITY_PALETTE_LUT: array<CityPalette, 27> = CITY_PALETTES;

fn get_city_palette(s: i32) -> CityPalette {
  return CITY_PALETTE_LUT[u32(clamp(s, 0, 26))];
}

fn harmonize_city_theme(rgb: vec3<f32>, theme_mode: u32) -> vec3<f32> {
  if (theme_mode == 1u) {
    let lum = dot(rgb, vec3<f32>(0.299, 0.587, 0.114));
    let sepia = vec3<f32>(lum * 1.08, lum * 0.92, lum * 0.65);
    return mix(mix(rgb, sepia, 0.56), vec3<f32>(0.93, 0.86, 0.69), 0.22);
  }
  if (theme_mode == 2u) {
    let lum = dot(rgb, vec3<f32>(0.299, 0.587, 0.114));
    return mix(rgb, vec3<f32>(lum), 0.10);
  }
  if (theme_mode >= 3u) {
    return mix(rgb, rgb * vec3<f32>(1.02, 1.0, 0.96), 0.15);
  }
  return rgb;
}
