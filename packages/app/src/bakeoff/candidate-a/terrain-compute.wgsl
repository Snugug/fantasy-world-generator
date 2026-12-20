// Candidate A GPU Compute Shader: 260x260 RGBA32F Terrain Field Rasterization.
// Dispatched at @workgroup_size(8, 8) -> 33x33 workgroups per tile.
// Writes [elev, precip, temp, isLand] directly into per-tile rgba32float storage texture (zero CPU readback).

struct TerrainTileParams {
  bounds: vec4<f32>,         // (min_lon, min_lat, max_lon, max_lat)
  tile_coord: vec4<u32>,     // (z, x, y, 0)
  world_params: vec4<f32>,   // (decay_scale, avg_spacing, inv_span_lon, inv_span_lat)
  counts: vec4<u32>,         // (cell_count, real_cell_count, volcano_count, escarpment_count)
  volcano_proj: vec4<f32>,   // (nx_min, ny_south, inv_span_nx, inv_span_ny)
  volcano_extra: vec4<f32>,  // (aspect_ratio, 0, 0, 0)
};

struct CellRecord {
  a: vec4<f32>, // (lon, lat, elev, precip)
  b: vec4<f32>, // (temp, is_land, grad_x, grad_y)
};

struct VolcanoSpec {
  v0: vec4<f32>, // (cx, cy, outer_radius, kind_f)
  v1: vec4<f32>, // (base_radius, inner_radius, rim_height_m, depression_depth_m)
  v2: vec4<f32>, // (aspect, cos_rot, sin_rot, wobble_phase2)
  v3: vec4<f32>, // (wobble_phase3, barranco_count, barranco_amp, dome_height_m)
};

struct EscarpmentSpec {
  e0: vec4<f32>, // (lon, lat, m_per_deg_lon, m_per_deg_lat)
  e1: vec4<f32>, // (fx, fy, px, py)
  e2: vec4<f32>, // (cliff_half_len_m, long_env_m, span_m, lat_half_w)
  e3: vec4<f32>, // (u_cliff, lip_curve_m, a_cliff, h_lip)
};

@group(0) @binding(0) var<uniform> params: TerrainTileParams;
@group(0) @binding(1) var<storage, read> cells: array<CellRecord>;
@group(0) @binding(2) var<storage, read> tri_indices: array<u32>;
@group(0) @binding(3) var<storage, read> grid_offsets: array<u32>;
@group(0) @binding(4) var<storage, read> grid_tris: array<u32>;
@group(0) @binding(5) var<storage, read> volcanoes: array<VolcanoSpec>;
@group(0) @binding(6) var<storage, read> escarpments: array<EscarpmentSpec>;

@group(1) @binding(0) var out_tex: texture_storage_2d<rgba32float, write>;

const PI: f32 = 3.14159265359;
const RAD_TO_DEG: f32 = 57.2957795131;
const DEG_TO_RAD: f32 = 0.01745329252;
const ABYSS: vec4<f32> = vec4<f32>(-2400.0, 400.0, 12.0, 0.0);

fn smooth01(t: f32) -> f32 {
  let c = clamp(t, 0.0, 1.0);
  return c * c * (3.0 - 2.0 * c);
}

fn mercator_normalized(lon: f32, lat: f32) -> vec2<f32> {
  let nx = (lon + 180.0) / 360.0;
  let lat_r = clamp(lat, -85.051129, 85.051129) * DEG_TO_RAD;
  let ny = (1.0 - log(tan(lat_r) + 1.0 / cos(lat_r)) / PI) * 0.5;
  return vec2<f32>(nx, ny);
}

fn eval_volcano(v: VolcanoSpec, cx: f32, cy: f32) -> f32 {
  let dx = cx - v.v0.x;
  let dy = cy - v.v0.y;
  let outer_r = v.v0.z;
  if (dx * dx + dy * dy >= outer_r * outer_r) {
    return 0.0;
  }
  let rx = dx * v.v2.y + dy * v.v2.z;
  let ry = -dx * v.v2.z + dy * v.v2.y;
  let kind = i32(v.v0.w + 0.5);
  let r_base = max(v.v1.x, 1e-5);
  let r_inner = max(v.v1.y, 1e-6);
  let rim_h = v.v1.z;
  let dep_h = v.v1.w;
  let aspect = max(v.v2.x, 0.15);

  if (kind == 3) {
    let abs_along = abs(rx);
    if (abs_along >= r_base) { return 0.0; }
    let u_l = abs_along / r_base;
    let env_l = pow(max(0.0, 1.0 - u_l * u_l), 1.45);
    let abs_across = abs(ry);
    let half_apron = max(r_base * aspect, r_inner + 1e-5);
    if (abs_across >= half_apron) { return 0.0; }
    var prof = 0.0;
    if (abs_across > r_inner) {
      let u_w = (abs_across - r_inner) / (half_apron - r_inner);
      prof = rim_h * pow(max(0.0, 1.0 - u_w), 1.48) + rim_h * 0.14 * exp(-pow(u_w / 0.14, 2.0));
    } else {
      let scarp = smoothstep(0.42, 0.96, abs_across / r_inner);
      prof = rim_h * 1.14 - dep_h * (1.0 - scarp);
    }
    return max(0.0, prof * env_l);
  }

  let ex = rx;
  let ey = ry / aspect;
  let raw_r = length(vec2<f32>(ex, ey));
  let theta = select(0.0, atan2(ey, ex), raw_r > 1e-7);

  if (kind == 2) {
    let dist_raw = length(vec2<f32>(rx, ry));
    if (dist_raw >= r_base * 1.06) { return 0.0; }
    if (raw_r > r_inner) {
      let u = clamp((dist_raw - r_inner * aspect) / max(1e-5, r_base - r_inner * aspect), 0.0, 1.0);
      return rim_h * pow(max(0.0, 1.0 - u * u), 1.45);
    }
    let t = raw_r / r_inner;
    let wall_frac = 0.56 * smoothstep(0.76, 0.98, t) + 0.44 * smoothstep(0.42, 0.64, t);
    return max(60.0, rim_h - dep_h * (1.0 - wall_frac));
  }

  let w2 = cos(2.0 * theta + v.v2.w);
  let w3 = cos(3.0 * theta + v.v3.x);
  let wobble = select(1.0 + 0.075 * w2 + 0.045 * w3, 1.0 + 0.065 * w2 + 0.055 * w3, kind == 1);
  let r_eff = raw_r / max(wobble, 0.5);
  if (r_eff >= r_base) { return 0.0; }
  let rim_mod = select(1.0 + 0.06 * w3, 1.0 + 0.11 * w3, kind == 1);
  let local_rim = rim_h * rim_mod;

  if (r_eff > r_inner) {
    let u = (r_eff - r_inner) / max(r_base - r_inner, 1e-5);
    let p_exp = select(1.62, 1.42, kind == 1);
    let cone = local_rim * pow(max(0.0, 1.0 - u), p_exp);
    let gully_env = sin(PI * u) * (1.0 - u);
    let gully = v.v3.z * local_rim * gully_env * sin(v.v3.y * theta + 0.5 * u);
    return max(0.0, cone + gully);
  }

  let t = r_eff / r_inner;
  let floor_min = select(40.0, 90.0, kind == 1);
  let floor_h = max(floor_min, rim_h - dep_h);
  let wall = select(smoothstep(0.28, 0.96, t), smoothstep(0.74, 0.98, t), kind == 1);
  var h = floor_h + (local_rim - floor_h) * wall;
  if (v.v3.w > 0.0 && t < 0.44) {
    let du = t / 0.44;
    h += v.v3.w * pow(max(0.0, 1.0 - du * du), 1.5);
  }
  return max(floor_min, h);
}

fn eval_volcanoes(lon: f32, lat: f32) -> f32 {
  let n = params.counts.z;
  if (n == 0u) { return 0.0; }
  let q_lon = clamp(lon, params.bounds.x, params.bounds.z);
  let q_lat = clamp(lat, params.bounds.y, params.bounds.w);
  let m = mercator_normalized(q_lon, q_lat);
  let cx = (m.x - params.volcano_proj.x) * params.volcano_proj.z * params.volcano_extra.x;
  let cy = (m.y - params.volcano_proj.y) * params.volcano_proj.w;
  var total = 0.0;
  for (var i = 0u; i < n; i = i + 1u) {
    total += eval_volcano(volcanoes[i], cx, cy);
  }
  return total;
}

fn apply_escarpments(base_elev: f32, lon: f32, lat: f32) -> f32 {
  let n = params.counts.w;
  if (n == 0u || base_elev < 0.0) { return base_elev; }
  var delta = 0.0;
  for (var i = 0u; i < n; i = i + 1u) {
    let e = escarpments[i];
    let dx = (lon - e.e0.x) * e.e0.z;
    let dy = (lat - e.e0.y) * e.e0.w;
    let s = dx * e.e1.x + dy * e.e1.y;
    if (s <= -e.e2.x || s >= e.e2.y) { continue; }
    let abs_t = abs(dx * e.e1.z + dy * e.e1.w);
    if (abs_t >= e.e2.w) { continue; }
    let span = max(e.e2.z, 1e-4);
    let u = (s + e.e2.x) / span;
    let lat_norm = abs_t / max(e.e2.w, 1e-4);
    let lat_fade = 1.0 - smooth01(lat_norm);
    let u_start = (e.e3.y * lat_norm * lat_norm) / span;
    let step_t = smooth01((u - u_start) / max(e.e3.x, 1e-4));
    let h_target = e.e3.w - e.e3.z * step_t;
    let incision = min(0.0, h_target - base_elev);
    delta += incision * lat_fade;
  }
  if (delta == 0.0) { return base_elev; }
  let adj = base_elev + delta;
  return select(adj, max(adj, 0.5), base_elev >= 0.5);
}

fn surface_elev_in_tri(ca: CellRecord, cb: CellRecord, cc: CellRecord, wa_r: f32, wb_r: f32, wc_r: f32, lon: f32, lat: f32) -> f32 {
  let cwa = max(0.0, wa_r);
  let cwb = max(0.0, wb_r);
  let cwc = max(0.0, wc_r);
  let w_sum = max(1e-12, cwa + cwb + cwc);
  let wa = cwa / w_sum;
  let wb = cwb / w_sum;
  let wc = cwc / w_sum;

  let sa = wa * wa * (3.0 - 2.0 * wa);
  let sb = wb * wb * (3.0 - 2.0 * wb);
  let sc = wc * wc * (3.0 - 2.0 * wc);
  let s_sum = max(1e-12, sa + sb + sc);

  let ha = ca.a.z + ca.b.z * (lon - ca.a.x) + ca.b.w * (lat - ca.a.y);
  let hb = cb.a.z + cb.b.z * (lon - cb.a.x) + cb.b.w * (lat - cb.a.y);
  let hc = cc.a.z + cc.b.z * (lon - cc.a.x) + cc.b.w * (lat - cc.a.y);
  let raw_elev = (sa * ha + sb * hb + sc * hc) / s_sum;

  let la = select(0.0, 1.0, ca.a.z >= 0.0);
  let lb = select(0.0, 1.0, cb.a.z >= 0.0);
  let lc = select(0.0, 1.0, cc.a.z >= 0.0);
  let land_w = la * wa + lb * wb + lc * wc;
  if (land_w > 0.3) {
    let land_num = la * sa * max(0.0, ha) + lb * sb * max(0.0, hb) + lc * sc * max(0.0, hc);
    let land_den = la * sa + lb * sb + lc * sc;
    let land_avg = select(0.0, land_num / land_den, land_den > 1e-12);
    let floor_h = select(0.0, land_avg * ((land_w - 0.42) / 0.58), land_w > 0.42);
    let blend = smooth01((land_w - 0.3) / 0.16);
    return raw_elev + (max(floor_h, raw_elev) - raw_elev) * blend;
  }
  return raw_elev;
}

@compute @workgroup_size(8, 8)
fn cs_terrain(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= 260u || gid.y >= 260u) {
    return;
  }
  let scale = exp2(f32(params.tile_coord.x));
  let nx = (f32(params.tile_coord.y) + (f32(gid.x) - 1.5) / 256.0) / scale;
  let lon = nx * 360.0 - 180.0;
  let ny = clamp((f32(params.tile_coord.z) + (f32(gid.y) - 1.5) / 256.0) / scale, 1e-6, 1.0 - 1e-6);
  let n_merc = PI - 2.0 * PI * ny;
  let lat = atan(sinh(n_merc)) * RAD_TO_DEG;

  let dx_out = max(0.0, max(params.bounds.x - lon, lon - params.bounds.z));
  let dy_out = max(0.0, max(params.bounds.y - lat, lat - params.bounds.w));
  let dist_out = length(vec2<f32>(dx_out, dy_out));
  let decay_scale = max(params.world_params.x, 1e-4);
  if (dist_out >= decay_scale * 4.5) {
    textureStore(out_tex, vec2<i32>(gid.xy), ABYSS);
    return;
  }

  let gx = u32(clamp(floor((lon - params.bounds.x) * params.world_params.z * 64.0), 0.0, 63.0));
  let gy = u32(clamp(floor((lat - params.bounds.y) * params.world_params.w * 64.0), 0.0, 63.0));
  let bin = gy * 64u + gx;
  let g_start = grid_offsets[bin];
  let g_end = grid_offsets[bin + 1u];

  var found = false;
  var best_min_w = -1e9;
  var best_tri = 0u;
  var best_w = vec3<f32>(1.0, 0.0, 0.0);

  for (var k = g_start; k < g_end; k = k + 1u) {
    let ti = grid_tris[k];
    let ia = tri_indices[ti * 3u];
    let ib = tri_indices[ti * 3u + 1u];
    let ic = tri_indices[ti * 3u + 2u];
    let pa = cells[ia].a.xy;
    let pb = cells[ib].a.xy;
    let pc = cells[ic].a.xy;
    let v0 = pb - pa;
    let v1 = pc - pa;
    let den = v0.x * v1.y - v1.x * v0.y;
    if (abs(den) < 1e-12) { continue; }
    let inv_den = 1.0 / den;
    let v2 = vec2<f32>(lon, lat) - pa;
    let wb = (v2.x * v1.y - v1.x * v2.y) * inv_den;
    let wc = (v0.x * v2.y - v2.x * v0.y) * inv_den;
    let wa = 1.0 - wb - wc;
    let min_w = min(wa, min(wb, wc));
    if (min_w >= -1e-4) {
      best_tri = ti;
      best_w = vec3<f32>(wa, wb, wc);
      found = true;
      break;
    }
    if (min_w > best_min_w) {
      best_min_w = min_w;
      best_tri = ti;
      best_w = vec3<f32>(wa, wb, wc);
    }
  }

  if (!found && g_start == g_end) {
    textureStore(out_tex, vec2<i32>(gid.xy), ABYSS);
    return;
  }

  let ca = cells[tri_indices[best_tri * 3u]];
  let cb = cells[tri_indices[best_tri * 3u + 1u]];
  let cc = cells[tri_indices[best_tri * 3u + 2u]];
  var elev = surface_elev_in_tri(ca, cb, cc, best_w.x, best_w.y, best_w.z, lon, lat);
  elev += eval_volcanoes(lon, lat);

  let cw = max(best_w, vec3<f32>(0.0));
  let inv_w = 1.0 / max(cw.x + cw.y + cw.z, 1e-12);
  let w = cw * inv_w;
  var precip = w.x * ca.a.w + w.y * cb.a.w + w.z * cc.a.w;
  var temp = w.x * ca.b.x + w.y * cb.b.x + w.z * cc.b.x;
  let is_land = select(0.0, 1.0, dist_out <= params.world_params.y * 0.45 && elev >= 0.0);

  if (dist_out > 0.0) {
    let ratio = dist_out / decay_scale;
    let abyss_mix = 1.0 - exp(-(ratio * ratio));
    elev += (-2400.0 - elev) * abyss_mix;
    precip += (400.0 - precip) * abyss_mix;
    temp += (12.0 - temp) * abyss_mix;
  } else if (params.tile_coord.x >= 7u) {
    elev = apply_escarpments(elev, lon, lat);
  }

  textureStore(out_tex, vec2<i32>(gid.xy), vec4<f32>(elev, precip, temp, is_land));
}
