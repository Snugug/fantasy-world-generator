// WebGPU Compute Terrain Tile Generator (`260x260` `r32float` elevation tile) for Contender A.
// Exact GPU port of `smooth_ground_elevation_from_ids` (`render_pixel.rs` + `ground_candidates_of.rs`)
// with SoA `cell_pos`/`cell_attrs`, CSR `ground_cand_offsets`/`ground_cand_ids`, and 64x64
// spatially-culled CSR triangle, volcano, and waterfall escarpment grids.
// Standalone compute shader (do NOT concatenate `common.wgsl`). <= 7 storage buffers (core limit 8).

struct TerrainComputeUniforms {
  bounds: vec4<f32>,      // (min_lon, min_lat, max_lon, max_lat)
  merc_volc: vec4<f32>,   // (nx_min, ny_south, inv_span_nx, inv_span_ny)
  merc_clamp: vec4<f32>,  // (nx_max, ny_north, aspect_ratio, rot_quarter_turns)
  tile_info: vec4<u32>,   // (tile_z, tile_x, tile_y, real_cell_count)
  scale_info: vec4<f32>,  // (decay_cutoff, inv_decay_scale, inv_grid_lon, inv_grid_lat)
  grid_bases0: vec4<u32>, // (tri_off_base, tri_ids_base, volc_off_base, volc_ids_base)
  grid_bases1: vec4<u32>, // (esc_off_base, esc_ids_base, esc_rec_base_vec4, flags)
};

@group(0) @binding(0) var<uniform> u: TerrainComputeUniforms;
@group(0) @binding(1) var out_elev: texture_storage_2d<r32float, write>;

@group(1) @binding(0) var<storage, read> cell_pos: array<vec2<f32>>;
@group(1) @binding(1) var<storage, read> cell_attrs: array<vec4<f32>>; // (base_elev, reach, grad_lon, grad_lat)
@group(1) @binding(2) var<storage, read> tri_indices: array<u32>;
@group(1) @binding(3) var<storage, read> ground_cand_offsets: array<u32>;
@group(1) @binding(4) var<storage, read> ground_cand_ids: array<u32>;
@group(1) @binding(5) var<storage, read> spatial_grid: array<u32>;
@group(1) @binding(6) var<storage, read> relief_records: array<vec4<f32>>;

const TILE_SIZE: u32 = 260u;
const PI: f32 = 3.14159265359;
const TWO_PI: f32 = 6.28318530718;
const RAD_TO_DEG: f32 = 57.29577951308;

fn unrotate_uv_cw(su: f32, sv: f32, rot: u32) -> vec2<f32> {
  switch (rot) {
    case 0u: { return vec2<f32>(su, sv); }
    case 1u: { return vec2<f32>(1.0 - sv, su); }
    case 2u: { return vec2<f32>(1.0 - su, 1.0 - sv); }
    default: { return vec2<f32>(sv, 1.0 - su); }
  }
}

// Exact `smooth_ground_elevation_from_ids` Renka-Shepard kernel with ascending-slack early exit
// and branchless coastal-shelf preservation (mathematically identical across all 3 land modes).
fn smooth_ground_elevation_from_ids(near: u32, q_pos: vec2<f32>) -> f32 {
  let near_pos = cell_pos[near];
  let near_elev = cell_attrs[near].x;
  let near_d = length(q_pos - near_pos) * 1.000001 + 1e-6;
  let c_start = ground_cand_offsets[near];
  let c_end = ground_cand_offsets[near + 1u];

  var w_sum = 0.0;
  var h_sum = 0.0;
  var land_w = 0.0;
  var land_h = 0.0;

  for (var k = c_start; k < c_end; k = k + 1u) {
    let cid = ground_cand_ids[k];
    let cp = cell_pos[cid];
    let ca = cell_attrs[cid]; // (h0, reach, gx, gy)
    let r = ca.y;
    if (length(cp - near_pos) - r * 1.000001 > near_d) { break; }
    let dv = q_pos - cp;
    let d2 = dot(dv, dv);
    if (d2 >= r * r) { continue; }
    let d = sqrt(d2);
    if (d < 1e-6) { return ca.x; }
    if (d >= r) { continue; }
    let t = (r - d) / (r * d);
    let w = t * t;
    let plane = ca.x + ca.z * dv.x + ca.w * dv.y;
    w_sum += w;
    h_sum += w * plane;
    if (ca.x >= 0.0) {
      land_w += w;
      land_h += w * max(plane, 0.0);
    }
  }

  if (w_sum <= 0.0) { return near_elev; }
  let raw = h_sum / w_sum;
  let land_share = land_w / w_sum;
  if (land_share <= 0.12) { return raw; }
  let land_avg = select(0.0, land_h / land_w, land_w > 0.0);
  let coastal_floor = select(0.0, land_avg * ((land_share - 0.36) / 0.64), land_share > 0.36);
  let shelf_blend = smoothstep(0.0, 1.0, (land_share - 0.12) / 0.08);
  return raw + (max(coastal_floor, raw) - raw) * shelf_blend;
}

// Evaluates one 4x vec4<f32> packed volcano relief record at canonical (cx, cy).
fn eval_volcano_record(base_v4: u32, cx: f32, cy: f32) -> f32 {
  let v0 = relief_records[base_v4];      // (cx, cy, outer_r, kind)
  let dx = cx - v0.x;
  let dy = cy - v0.y;
  if (dx * dx + dy * dy >= v0.z * v0.z) { return 0.0; }
  let v1 = relief_records[base_v4 + 1u]; // (base_r, inner_r, rim_h, dep_d)
  let v2 = relief_records[base_v4 + 2u]; // (aspect, cos_rot, sin_rot, wobble2)
  let v3 = relief_records[base_v4 + 3u]; // (wobble3, barranco_cnt, barranco_amp, dome_h)

  let rx = dx * v2.y + dy * v2.z;
  let ry = -dx * v2.z + dy * v2.y;
  let kind = i32(v0.w + 0.5);
  let r_base = max(v1.x, 1e-6);
  let r_inner = max(v1.y, 1e-6);
  let rim_h = v1.z;
  let dep_d = v1.w;
  let inv_aspect = 1.0 / max(v2.x, 1e-4);

  if (kind == 0) {
    let ey = ry * inv_aspect;
    let raw_r = length(vec2<f32>(rx, ey));
    let theta = select(0.0, atan2(ey, rx), raw_r > 1e-6);
    let r_eff = raw_r / (1.0 + 0.075 * cos(2.0 * theta + v2.w) + 0.045 * cos(3.0 * theta + v3.x));
    if (r_eff >= r_base) { return 0.0; }
    let rm_h = rim_h * (1.0 + 0.06 * cos(2.0 * theta + v3.x));
    if (r_eff > r_inner) {
      let u_c = (r_eff - r_inner) / max(r_base - r_inner, 1e-6);
      let cone = rm_h * pow(max(1.0 - u_c, 0.0), 1.62);
      let gully = v3.z * rm_h * sin(PI * u_c) * (1.0 - u_c) *
        (0.68 * sin(v3.y * theta + 0.55 * u_c) + 0.32 * cos((v3.y * 2.0 - 1.0) * theta + 0.9 * u_c));
      return max(0.0, cone + gully);
    }
    let t = r_eff / r_inner;
    let floor_h = max(40.0, rim_h - dep_d);
    var h = floor_h + (rm_h - floor_h) * smoothstep(0.28, 0.96, t);
    if (v3.w > 0.0 && t < 0.44) {
      let du = t / 0.44;
      h += v3.w * pow(max(1.0 - du * du, 0.0), 1.5);
    }
    return max(40.0, h);
  }
  if (kind == 1) {
    let ey = ry * inv_aspect;
    let raw_r = length(vec2<f32>(rx, ey));
    let theta = select(0.0, atan2(ey, rx), raw_r > 1e-6);
    let r_eff = raw_r / (1.0 + 0.065 * cos(2.0 * theta + v2.w) + 0.055 * cos(3.0 * theta + v3.x));
    if (r_eff >= r_base) { return 0.0; }
    let rm_h = rim_h * (1.0 + 0.11 * cos(2.0 * theta + v3.x));
    let floor_h = max(90.0, rim_h - dep_d);
    if (r_eff > r_inner) {
      let u_c = (r_eff - r_inner) / max(r_base - r_inner, 1e-6);
      let apron = rm_h * pow(max(1.0 - u_c, 0.0), 1.42);
      let gully = v3.z * rm_h * sin(PI * u_c) * (1.0 - u_c) * sin(v3.y * theta + 0.4 * u_c);
      return max(0.0, apron + gully);
    }
    let t = r_eff / r_inner;
    let wall = clamp(smoothstep(0.74, 0.98, t) + 0.08 * smoothstep(0.62, 0.76, t) * (1.0 - smoothstep(0.76, 0.92, t)), 0.0, 1.0);
    return floor_h + (rm_h - floor_h) * wall;
  }
  if (kind == 2) {
    let raw_r = length(vec2<f32>(rx, ry));
    if (raw_r >= r_base * 1.06) { return 0.0; }
    let pit_r = length(vec2<f32>(rx, ry * inv_aspect));
    if (pit_r > r_inner) {
      let u_s = clamp((raw_r - r_inner * v2.x) / max(1e-6, r_base - r_inner * v2.x), 0.0, 1.0);
      return rim_h * pow(max(1.0 - u_s * u_s, 0.0), 1.45);
    }
    let t = pit_r / r_inner;
    let wall_frac = 0.56 * smoothstep(0.76, 0.98, t) + 0.44 * smoothstep(0.42, 0.64, t);
    return max(60.0, rim_h - dep_d * (1.0 - wall_frac));
  }
  let abs_along = abs(rx);
  if (abs_along >= r_base) { return 0.0; }
  let u_l = abs_along / r_base;
  let env_l = pow(max(1.0 - u_l * u_l, 0.0), 1.45);
  let abs_across = abs(ry);
  let half_apron = r_base * v2.x;
  if (abs_across >= half_apron) { return 0.0; }
  if (abs_across > r_inner) {
    let u_w = (abs_across - r_inner) / max(half_apron - r_inner, 1e-6);
    let rampart = rim_h * 0.14 * exp(-pow(u_w / 0.14, 2.0));
    return max(0.0, (rim_h * pow(max(1.0 - u_w, 0.0), 1.48) + rampart) * env_l);
  }
  return max(0.0, (rim_h * 1.14 - dep_d * (1.0 - smoothstep(0.42, 0.96, abs_across / r_inner))) * env_l);
}

// Evaluates one 4x vec4<f32> packed waterfall escarpment record at (lon, lat).
fn eval_escarpment_delta(base_v4: u32, lon: f32, lat: f32) -> f32 {
  let e0 = relief_records[base_v4];      // (lon, lat, m_per_deg_lon, m_per_deg_lat)
  let e1 = relief_records[base_v4 + 1u]; // (fx, fy, px, py)
  let e2 = relief_records[base_v4 + 2u]; // (cliff_half_len_m, long_env_m, span_m, lat_half_w)
  let e3 = relief_records[base_v4 + 3u]; // (u_cliff, lip_curve_m, a_cliff, h_lip)

  let dx = (lon - e0.x) * e0.z;
  let dy = (lat - e0.y) * e0.w;
  let s = dx * e1.x + dy * e1.y;
  if (s <= -e2.x || s >= e2.y) { return 0.0; }
  let abs_t = abs(dx * e1.z + dy * e1.w);
  if (abs_t >= e2.w) { return 0.0; }

  let u_s = (s + e2.x) / max(e2.z, 1e-4);
  let lat_norm = abs_t / max(e2.w, 1e-4);
  let lat_fade = 1.0 - smoothstep(0.0, 1.0, lat_norm);
  let u_start = (e3.y * lat_norm * lat_norm) / max(e2.z, 1e-4);
  let step_t = smoothstep(0.0, 1.0, (u_s - u_start) / max(e3.x, 1e-4));
  return (-e3.z * step_t * (1.0 - u_s)) * lat_fade;
}

fn surface_elev_in_tri(ia: u32, ib: u32, ic: u32, w: vec3<f32>, pos: vec2<f32>) -> f32 {
  let cw = max(w, vec3<f32>(0.0));
  let nw = cw / max(cw.x + cw.y + cw.z, 1e-6);
  let aa = cell_attrs[ia]; let ab = cell_attrs[ib]; let ac = cell_attrs[ic];
  let da = pos - cell_pos[ia]; let db = pos - cell_pos[ib]; let dc = pos - cell_pos[ic];
  return nw.x * (aa.x + aa.z * da.x + aa.w * da.y)
       + nw.y * (ab.x + ab.z * db.x + ab.w * db.y)
       + nw.z * (ac.x + ac.z * dc.x + ac.w * dc.y);
}

@compute @workgroup_size(8, 8, 1)
fn cs_terrain_tile(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= TILE_SIZE || gid.y >= TILE_SIZE) { return; }
  let inv_scale = exp2(-f32(u.tile_info.x));
  let nx = (f32(u.tile_info.y) + (f32(gid.x) - 1.5) / 256.0) * inv_scale;
  let ny = clamp((f32(u.tile_info.z) + (f32(gid.y) - 1.5) / 256.0) * inv_scale, 1e-6, 1.0 - 1e-6);

  let lon = nx * 360.0 - 180.0;
  let lat = atan(sinh(PI - TWO_PI * ny)) * RAD_TO_DEG;

  let dist_out = length(vec2<f32>(
    max(0.0, max(u.bounds.x - lon, lon - u.bounds.z)),
    max(0.0, max(u.bounds.y - lat, lat - u.bounds.w))
  ));
  if (dist_out >= u.scale_info.x) {
    textureStore(out_elev, vec2<i32>(i32(gid.x), i32(gid.y)), vec4<f32>(-2400.0, 0.0, 0.0, 0.0));
    return;
  }

  let q_pos = vec2<f32>(clamp(lon, u.bounds.x, u.bounds.z), clamp(lat, u.bounds.y, u.bounds.w));
  let gx = u32(clamp(i32(floor((q_pos.x - u.bounds.x) * u.scale_info.z)), 0, 63));
  let gy = u32(clamp(i32(floor((q_pos.y - u.bounds.y) * u.scale_info.w)), 0, 63));
  let bin = gy * 64u + gx;
  let real_n = u.tile_info.w;

  // Locate containing Delaunay triangle via 64x64 CSR grid keeping best_ia/ib/ic in registers.
  let t_start = spatial_grid[u.grid_bases0.x + bin];
  let t_end = spatial_grid[u.grid_bases0.x + bin + 1u];
  var best_ia = 0u; var best_ib = 0u; var best_ic = 0u;
  var best_w = vec3<f32>(1.0, 0.0, 0.0);
  var found_tri = false;
  var near = 0xffffffffu;
  var near_d2 = 1e30;

  for (var k = t_start; k < t_end; k = k + 1u) {
    let ti = spatial_grid[u.grid_bases0.y + k];
    let ia = tri_indices[ti * 3u];
    let ib = tri_indices[ti * 3u + 1u];
    let ic = tri_indices[ti * 3u + 2u];
    let pa = cell_pos[ia]; let pb = cell_pos[ib]; let pc = cell_pos[ic];
    let v0 = pb - pa; let v1 = pc - pa; let v2 = q_pos - pa;
    let den = v0.x * v1.y - v1.x * v0.y;
    if (abs(den) > 1e-12) {
      let inv_den = 1.0 / den;
      let wb = (v2.x * v1.y - v1.x * v2.y) * inv_den;
      let wc = (v0.x * v2.y - v2.x * v0.y) * inv_den;
      let wa = 1.0 - wb - wc;
      if (wa >= -1e-5 && wb >= -1e-5 && wc >= -1e-5) {
        best_ia = ia; best_ib = ib; best_ic = ic;
        best_w = vec3<f32>(wa, wb, wc);
        found_tri = true;
        break;
      }
    }
    if (ia < real_n) { let d2 = dot(q_pos - pa, q_pos - pa); if (d2 < near_d2) { near_d2 = d2; near = ia; } }
    if (ib < real_n) { let d2 = dot(q_pos - pb, q_pos - pb); if (d2 < near_d2) { near_d2 = d2; near = ib; } }
    if (ic < real_n) { let d2 = dot(q_pos - pc, q_pos - pc); if (d2 < near_d2) { near_d2 = d2; near = ic; } }
  }

  if (found_tri) {
    near = 0xffffffffu; near_d2 = 1e30;
    if (best_ia < real_n) { let d2 = dot(q_pos - cell_pos[best_ia], q_pos - cell_pos[best_ia]); if (d2 < near_d2) { near_d2 = d2; near = best_ia; } }
    if (best_ib < real_n) { let d2 = dot(q_pos - cell_pos[best_ib], q_pos - cell_pos[best_ib]); if (d2 < near_d2) { near_d2 = d2; near = best_ib; } }
    if (best_ic < real_n) { let d2 = dot(q_pos - cell_pos[best_ic], q_pos - cell_pos[best_ic]); if (d2 < near_d2) { near_d2 = d2; near = best_ic; } }
  }

  // 1-step Voronoi refinement against leading candidates for exact nearest real cell.
  if (near < real_n) {
    let cs = ground_cand_offsets[near];
    let ce = min(cs + 12u, ground_cand_offsets[near + 1u]);
    for (var k = cs; k < ce; k = k + 1u) {
      let cid = ground_cand_ids[k];
      if (cid < real_n) {
        let dv = q_pos - cell_pos[cid];
        let d2 = dot(dv, dv);
        if (d2 < near_d2) { near_d2 = d2; near = cid; }
      }
    }
  }

  var elev = -2400.0;
  if (near < real_n) {
    elev = smooth_ground_elevation_from_ids(near, q_pos);
    // 64x64 spatially-culled CSR volcano relief (zero trig round-trip via direct nx, ny).
    if ((u.grid_bases1.w & 1u) != 0u) {
      let v_start = spatial_grid[u.grid_bases0.z + bin];
      let v_end = spatial_grid[u.grid_bases0.z + bin + 1u];
      if (v_start < v_end) {
        let su = (clamp(nx, u.merc_volc.x, u.merc_clamp.x) - u.merc_volc.x) * u.merc_volc.z;
        let sv = (clamp(ny, u.merc_clamp.y, u.merc_volc.y) - u.merc_volc.y) * u.merc_volc.w;
        let cuv = unrotate_uv_cw(su, sv, u32(u.merc_clamp.w + 0.5));
        let vcx = cuv.x * u.merc_clamp.z;
        for (var k = v_start; k < v_end; k = k + 1u) {
          let vid = spatial_grid[u.grid_bases0.w + k];
          elev += eval_volcano_record(vid * 4u, vcx, cuv.y);
        }
      }
    }
  } else if (found_tri) {
    elev = surface_elev_in_tri(best_ia, best_ib, best_ic, best_w, q_pos);
  }

  if (dist_out > 0.0) {
    let ratio = dist_out * u.scale_info.y;
    elev += (-2400.0 - elev) * (1.0 - exp(-(ratio * ratio)));
  } else if (u.tile_info.x >= 7u && elev >= 0.0 && (u.grid_bases1.w & 2u) != 0u) {
    let e_start = spatial_grid[u.grid_bases1.x + bin];
    let e_end = spatial_grid[u.grid_bases1.x + bin + 1u];
    var delta = 0.0;
    for (var k = e_start; k < e_end; k = k + 1u) {
      let eid = spatial_grid[u.grid_bases1.y + k];
      delta += eval_escarpment_delta(u.grid_bases1.z + eid * 4u, lon, lat);
    }
    if (delta < 0.0) {
      let adj = elev + delta;
      elev = select(adj, max(adj, 0.5), elev >= 0.5);
    }
  }

  textureStore(out_elev, vec2<i32>(i32(gid.x), i32(gid.y)), vec4<f32>(elev, 0.0, 0.0, 0.0));
}
