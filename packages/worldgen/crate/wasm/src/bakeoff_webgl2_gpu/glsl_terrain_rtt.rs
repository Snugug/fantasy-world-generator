//! GLSL 300 es fullscreen-quad RTT terrain elevation rasterizer (`260×260` `R32F` FBO) reading
//! `WorldTerrainGpuTables` packed into 5 immutable 2048-wide 2D `texStorage2D` data textures.

use super::glsl_terrain_relief::TERRAIN_RTT_RELIEF_GLSL;

pub const TERRAIN_RTT_VS: &str = r#"
void main() {
  vec2 pos = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
  gl_Position = vec4(pos, 0.0, 1.0);
}
"#;

const TERRAIN_RTT_PREAMBLE: &str = r#"
layout(std140) uniform TerrainRttBlock {
  vec4 bounds;          // (min_lon, min_lat, max_lon, max_lat)
  vec4 tri_grid;        // (tri_min_lon, tri_min_lat, inv_tri_lon, inv_tri_lat)
  vec4 scale_info;      // (decay_cutoff, inv_decay_scale, inv_grid_lon, inv_grid_lat)
  vec4 volc_t0;         // (aspect_ratio, rot, nx_min, ny_south)
  vec4 volc_t1;         // (inv_span_nx, inv_span_ny, union_min_x, union_max_x)
  vec4 volc_union_y;    // (union_min_y, union_max_y, bounds_min_nx, bounds_max_nx)
  vec4 bounds_ny;       // (bounds_min_ny, bounds_max_ny, 0.0, 0.0)
  vec4 tile_origin;     // (lon_c_hi, lat_c_hi, lon_c_lo, lat_c_lo)
  vec4 tile_steps;      // (dlon_step, dlat1_step, dlat2_step, nx_step)
  vec4 tile_merc;       // (nx_c_hi, ny_c_hi, nx_c_lo, ny_c_lo)
  uvec4 tile_info;      // (tile_z, tile_x, tile_y, real_cell_count)
  uvec4 grid_bases0;    // (cand_off_base, tri_idx_base, tri_off_base, tri_ids_base)
  uvec4 grid_bases1;    // (cell_off_base, cell_ids_base, volc_off_base, volc_ids_base)
  uvec4 grid_bases2;    // (esc_off_base, esc_ids_base, esc_hdr_v4_base, esc_prof_v4_base)
  uvec4 counts_flags;   // (volc_count, esc_count, land_mode_base, flags)
} rtt;

uniform sampler2D u_cellPosElev;   // RGBA32F: (lon, lat, elev, min_half_dist_sq)
uniform sampler2D u_cellGround;    // RGBA32F: (base_elev, grad_lon, grad_lat, reach)
uniform usampler2D u_candIds;      // R32UI:   ground_cand_ids
uniform usampler2D u_gridData;     // R32UI:   packed offsets, tri_indices, spatial grids
uniform sampler2D u_relief;        // RGBA32F: volcanoes (10 v4) | escarpments (5 v4) | profiles (9 v4)

layout(location = 0) out float outElev;

const float PI = 3.14159265359;
const float TWO_PI = 6.28318530718;
const float RAD_TO_DEG = 57.29577951308;

ivec2 dcoord(uint idx) { return ivec2(int(idx & 2047u), int(idx >> 11u)); }
vec4 fetch_pos_elev(uint i) { return texelFetch(u_cellPosElev, dcoord(i), 0); }
vec4 fetch_ground(uint i) { return texelFetch(u_cellGround, dcoord(i), 0); }
uint fetch_cand(uint i) { return texelFetch(u_candIds, dcoord(i), 0).r; }
uint fetch_grid(uint i) { return texelFetch(u_gridData, dcoord(i), 0).r; }
vec4 fetch_relief(uint i) { return texelFetch(u_relief, dcoord(i), 0); }
"#;

const TERRAIN_RTT_KERNEL: &str = r#"
float smooth_ground_elevation_from_ids(uint near, vec2 tile_ori, vec2 q_off) {
  vec2 near_pos = fetch_pos_elev(near).xy;
  float near_elev = fetch_ground(near).x;
  float near_d = length((tile_ori - near_pos) + q_off) * 1.000001 + 1e-6;
  uint c_start = fetch_grid(rtt.grid_bases0.x + near);
  uint c_end = fetch_grid(rtt.grid_bases0.x + near + 1u);

  float w_sum = 0.0; float h_sum = 0.0;
  float land_w = 0.0; float land_h = 0.0;
  for (uint k = c_start; k < c_end; k++) {
    uint cid = fetch_cand(k);
    vec2 cp = fetch_pos_elev(cid).xy;
    vec4 cg = fetch_ground(cid);
    float r = cg.w;
    if (length(cp - near_pos) - r * 1.000001 > near_d) break;
    vec2 dv = (tile_ori - cp) + q_off;
    float d2 = dot(dv, dv);
    if (d2 >= r * r) continue;
    float d = sqrt(d2);
    if (d < 1e-6) return cg.x;
    if (d >= r) continue;
    float t = (r - d) / (r * d);
    float w = t * t;
    float plane = cg.x + cg.y * dv.x + cg.z * dv.y;
    w_sum += w;
    h_sum += w * plane;
    if (cg.x >= 0.0) {
      land_w += w;
      land_h += w * max(plane, 0.0);
    }
  }
  if (w_sum <= 0.0) return near_elev;
  float raw = h_sum / w_sum;
  float land_share = land_w / w_sum;
  if (land_share <= 0.12) return raw;
  float land_avg = land_w > 0.0 ? (land_h / land_w) : 0.0;
  float coastal_floor = land_share > 0.36 ? land_avg * ((land_share - 0.36) / 0.64) : 0.0;
  float shelf_blend = smoothstep(0.0, 1.0, (land_share - 0.12) / 0.08);
  return raw + (max(coastal_floor, raw) - raw) * shelf_blend;
}

float surface_elev_in_tri(uint ia, uint ib, uint ic, vec3 w, vec2 tile_ori, vec2 pos_off) {
  vec3 cw = max(w, vec3(0.0));
  vec3 nw = cw / max(cw.x + cw.y + cw.z, 1e-6);
  vec4 pa = fetch_pos_elev(ia); vec4 pb = fetch_pos_elev(ib); vec4 pc = fetch_pos_elev(ic);
  vec4 ga = fetch_ground(ia); vec4 gb = fetch_ground(ib); vec4 gc = fetch_ground(ic);
  vec2 da = (tile_ori - pa.xy) + pos_off;
  vec2 db = (tile_ori - pb.xy) + pos_off;
  vec2 dc = (tile_ori - pc.xy) + pos_off;
  return nw.x * (pa.z + ga.y * da.x + ga.z * da.y)
       + nw.y * (pb.z + gb.y * db.x + gb.z * db.y)
       + nw.z * (pc.z + gc.y * dc.x + gc.z * dc.y);
}

void main() {
  ivec2 gid = ivec2(gl_FragCoord.xy);
  vec2 uv = vec2(gid) - vec2(130.0);
  float off_nx = rtt.tile_merc.z + uv.x * rtt.tile_steps.w;
  float off_ny = rtt.tile_merc.w + uv.y * rtt.tile_steps.w;
  float off_lon = rtt.tile_origin.z + uv.x * rtt.tile_steps.x;
  float off_lat = rtt.tile_info.x >= 10u
    ? (rtt.tile_origin.w + uv.y * (rtt.tile_steps.y + uv.y * rtt.tile_steps.z))
    : (atan(sinh(PI - TWO_PI * clamp(rtt.tile_merc.y + off_ny, 1e-6, 1.0 - 1e-6))) * RAD_TO_DEG - rtt.tile_origin.y);
  vec2 tile_ori = rtt.tile_origin.xy;
  vec2 pos_off = vec2(off_lon, off_lat);
  float lon = tile_ori.x + pos_off.x;
  float lat = tile_ori.y + pos_off.y;

  float dist_out = length(vec2(
    max(0.0, max((rtt.bounds.x - tile_ori.x) - pos_off.x, pos_off.x - (rtt.bounds.z - tile_ori.x))),
    max(0.0, max((rtt.bounds.y - tile_ori.y) - pos_off.y, pos_off.y - (rtt.bounds.w - tile_ori.y)))
  ));
  if (dist_out >= rtt.scale_info.x) {
    outElev = -2400.0;
    return;
  }

  vec2 q_off = clamp(pos_off, rtt.bounds.xy - tile_ori, rtt.bounds.zw - tile_ori);
  vec2 q_pos = tile_ori + q_off;
  int tgx = clamp(int(floor(((tile_ori.x - rtt.tri_grid.x) + pos_off.x) * rtt.tri_grid.z)), 0, 63);
  int tgy = clamp(int(floor(((tile_ori.y - rtt.tri_grid.y) + pos_off.y) * rtt.tri_grid.w)), 0, 63);
  uint tbin = uint(tgy * 64 + tgx);
  int bgx = clamp(int(floor(((tile_ori.x - rtt.bounds.x) + q_off.x) * rtt.scale_info.z)), 0, 63);
  int bgy = clamp(int(floor(((tile_ori.y - rtt.bounds.y) + q_off.y) * rtt.scale_info.w)), 0, 63);
  uint bbin = uint(bgy * 64 + bgx);
  uint real_n = rtt.tile_info.w;

  uint t_start = fetch_grid(rtt.grid_bases0.z + tbin);
  uint t_end = fetch_grid(rtt.grid_bases0.z + tbin + 1u);
  uint best_ia = 0u; uint best_ib = 0u; uint best_ic = 0u;
  vec3 best_w = vec3(1.0, 0.0, 0.0);
  bool found_tri = false;
  uint near = 0xffffffffu;
  float near_d2 = 1e30;

  for (uint k = t_start; k < t_end; k++) {
    uint ti = fetch_grid(rtt.grid_bases0.w + k);
    uint tb = rtt.grid_bases0.y + ti * 3u;
    uint ia = fetch_grid(tb);
    uint ib = fetch_grid(tb + 1u);
    uint ic = fetch_grid(tb + 2u);
    vec2 pa = fetch_pos_elev(ia).xy;
    vec2 pb = fetch_pos_elev(ib).xy;
    vec2 pc = fetch_pos_elev(ic).xy;
    vec2 v0 = pb - pa; vec2 v1 = pc - pa; vec2 v2 = (tile_ori - pa) + pos_off;
    float den = v0.x * v1.y - v1.x * v0.y;
    if (abs(den) > 1e-12) {
      float inv_d = 1.0 / den;
      float wb = (v2.x * v1.y - v1.x * v2.y) * inv_d;
      float wc = (v0.x * v2.y - v2.x * v0.y) * inv_d;
      float wa = 1.0 - wb - wc;
      if (wa >= -1e-5 && wb >= -1e-5 && wc >= -1e-5) {
        best_ia = ia; best_ib = ib; best_ic = ic;
        best_w = vec3(wa, wb, wc);
        found_tri = true;
        break;
      }
    }
    if (ia < real_n) { vec2 d = (tile_ori - pa) + q_off; float d2 = dot(d, d); if (d2 < near_d2) { near_d2 = d2; near = ia; } }
    if (ib < real_n) { vec2 d = (tile_ori - pb) + q_off; float d2 = dot(d, d); if (d2 < near_d2) { near_d2 = d2; near = ib; } }
    if (ic < real_n) { vec2 d = (tile_ori - pc) + q_off; float d2 = dot(d, d); if (d2 < near_d2) { near_d2 = d2; near = ic; } }
  }

  if (found_tri) {
    near = 0xffffffffu; near_d2 = 1e30;
    if (best_ia < real_n) { vec2 d = (tile_ori - fetch_pos_elev(best_ia).xy) + q_off; float d2 = dot(d, d); if (d2 < near_d2) { near_d2 = d2; near = best_ia; } }
    if (best_ib < real_n) { vec2 d = (tile_ori - fetch_pos_elev(best_ib).xy) + q_off; float d2 = dot(d, d); if (d2 < near_d2) { near_d2 = d2; near = best_ib; } }
    if (best_ic < real_n) { vec2 d = (tile_ori - fetch_pos_elev(best_ic).xy) + q_off; float d2 = dot(d, d); if (d2 < near_d2) { near_d2 = d2; near = best_ic; } }
  }

  if (near >= real_n) {
    for (int dy = -1; dy <= 1; dy++) {
      int cy = clamp(bgy + dy, 0, 63);
      for (int dx = -1; dx <= 1; dx++) {
        int cx = clamp(bgx + dx, 0, 63);
        uint cbin = uint(cy * 64 + cx);
        uint cs = fetch_grid(rtt.grid_bases1.x + cbin);
        uint ce = fetch_grid(rtt.grid_bases1.x + cbin + 1u);
        for (uint k = cs; k < ce; k++) {
          uint cid = fetch_grid(rtt.grid_bases1.y + k);
          vec2 d = (tile_ori - fetch_pos_elev(cid).xy) + q_off;
          float d2 = dot(d, d);
          if (d2 < near_d2) { near_d2 = d2; near = cid; }
        }
      }
    }
  }

  if (near < real_n && near_d2 >= fetch_pos_elev(near).w) {
    uint cs = fetch_grid(rtt.grid_bases0.x + near);
    uint ce = min(cs + 12u, fetch_grid(rtt.grid_bases0.x + near + 1u));
    for (uint k = cs; k < ce; k++) {
      uint cid = fetch_cand(k);
      if (cid < real_n) {
        vec2 d = (tile_ori - fetch_pos_elev(cid).xy) + q_off;
        float d2 = dot(d, d);
        if (d2 < near_d2) { near_d2 = d2; near = cid; }
      }
    }
  }

  float elev = -2400.0;
  if (near < real_n) {
    elev = smooth_ground_elevation_from_ids(near, tile_ori, q_off);
    if ((rtt.counts_flags.w & 1u) != 0u) {
      uint vs = fetch_grid(rtt.grid_bases1.z + bbin);
      uint ve = fetch_grid(rtt.grid_bases1.z + bbin + 1u);
      if (vs < ve) {
        float q_off_nx = clamp(off_nx, rtt.volc_union_y.z - rtt.tile_merc.x, rtt.volc_union_y.w - rtt.tile_merc.x);
        float q_off_ny = clamp(off_ny, rtt.bounds_ny.x - rtt.tile_merc.y, rtt.bounds_ny.y - rtt.tile_merc.y);
        float su = ((rtt.tile_merc.x - rtt.volc_t0.z) + q_off_nx) * rtt.volc_t1.x;
        float sv = ((rtt.tile_merc.y - rtt.volc_t0.w) + q_off_ny) * rtt.volc_t1.y;
        vec2 cuv = unrotate_uv_cw(su, sv, uint(rtt.volc_t0.y + 0.5));
        float vcx = cuv.x * rtt.volc_t0.x;
        if (vcx >= rtt.volc_t1.z && vcx <= rtt.volc_t1.w && cuv.y >= rtt.volc_union_y.x && cuv.y <= rtt.volc_union_y.y) {
          for (uint k = vs; k < ve; k++) {
            uint vid = fetch_grid(rtt.grid_bases1.w + k);
            elev += eval_volcano(vid * 10u, vcx, cuv.y);
          }
        }
      }
    }
  } else if (found_tri) {
    elev = surface_elev_in_tri(best_ia, best_ib, best_ic, best_w, tile_ori, pos_off);
  }

  if (dist_out > 0.0) {
    float ratio = dist_out * rtt.scale_info.y;
    elev += (-2400.0 - elev) * (1.0 - exp(-(ratio * ratio)));
  } else if (rtt.tile_info.x >= 7u && elev >= 0.0 && (rtt.counts_flags.w & 2u) != 0u) {
    uint es = fetch_grid(rtt.grid_bases2.x + bbin);
    uint ee = fetch_grid(rtt.grid_bases2.x + bbin + 1u);
    float delta = 0.0;
    for (uint k = es; k < ee; k++) {
      uint eid = fetch_grid(rtt.grid_bases2.y + k);
      delta += eval_escarpment(eid, tile_ori, pos_off);
    }
    if (delta < 0.0) {
      float adj = elev + delta;
      elev = elev >= 0.5 ? max(adj, 0.5) : adj;
    }
  }

  outElev = elev;
}
"#;

pub fn terrain_rtt_fs() -> String {
    format!("{TERRAIN_RTT_PREAMBLE}{TERRAIN_RTT_RELIEF_GLSL}{TERRAIN_RTT_KERNEL}")
}
