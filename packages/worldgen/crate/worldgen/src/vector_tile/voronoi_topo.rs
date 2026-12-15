//! Voronoi topological edge extraction, ocean-shoreline vertex expansion, lake fill ownership,
//! and deterministic Chaikin interior chain smoothing for Rust/WASM vector tile compilation.
//! Mirrors `packages/tiles/src/world-geojson/{build-voronoi-topology,chaikin-helpers,lake-fill-owner}.ts`.

use crate::core::{GeoBounds, WorldState};
use rustc_hash::FxHashMap;

pub type Pt = [f64; 2];

pub struct VoronoiTopology {
    pub edge_u: Vec<i32>,
    pub edge_v: Vec<i32>,
    pub edge_left: Vec<i32>,
    pub edge_right: Vec<i32>,
    pub disp_lon: Vec<f64>,
    pub disp_lat: Vec<f64>,
    pub on_map_bound: Vec<u8>,
}

#[inline]
pub fn is_point_on_bounds(lon: f64, lat: f64, b: &GeoBounds, eps_lon: f64, eps_lat: f64) -> bool {
    (lon - b.min_lon).abs() <= eps_lon
        || (lon - b.max_lon).abs() <= eps_lon
        || (lat - b.min_lat).abs() <= eps_lat
        || (lat - b.max_lat).abs() <= eps_lat
}

pub fn build_voronoi_topology(state: &WorldState) -> VoronoiTopology {
    let bounds = &state.meta.bounds;
    let mesh = &state.mesh;
    let cells = &state.cells;
    let eps_lon = ((bounds.max_lon - bounds.min_lon) * 1e-4).max(1e-5);
    let eps_lat = ((bounds.max_lat - bounds.min_lat) * 1e-4).max(1e-5);

    let v_count = mesh.vertex_count as usize;
    let v_stride = (v_count + 1) as u64;
    let mut slot_other = vec![-1i32; v_count * 4];
    let mut slot_edge = vec![0i32; v_count * 4];
    let mut overflow: FxHashMap<u64, i32> = FxHashMap::default();

    let cap = (mesh.cell_count as usize * 3 + 256).max(64);
    let mut edge_u = Vec::with_capacity(cap);
    let mut edge_v = Vec::with_capacity(cap);
    let mut edge_left = Vec::with_capacity(cap);
    let mut edge_right = Vec::with_capacity(cap);

    let mut touches_dry_land = vec![0u8; v_count];
    let mut sum_water_lon = vec![0.0_f64; v_count];
    let mut sum_water_lat = vec![0.0_f64; v_count];
    let mut water_cnt = vec![0u16; v_count];
    let mut vids: Vec<usize> = Vec::with_capacity(16);

    for c in 0..mesh.cell_count as usize {
        let s = mesh.cell_vertex_offsets[c] as usize;
        let e = mesh.cell_vertex_offsets[c + 1] as usize;
        if e - s < 3 {
            continue;
        }
        vids.clear();
        for i in s..e {
            let vid = mesh.cell_vertex_ids[i] as usize;
            if vids.last().copied() != Some(vid) {
                vids.push(vid);
            }
        }
        while vids.len() >= 2 && vids[0] == *vids.last().unwrap() {
            vids.pop();
        }
        if vids.len() < 3 {
            continue;
        }

        let mut area2 = 0.0_f64;
        let vlen = vids.len();
        let mut j = vlen - 1;
        for i in 0..vlen {
            let vj = vids[j];
            let vi = vids[i];
            area2 += (mesh.vertex_lon[vj] as f64) * (mesh.vertex_lat[vi] as f64)
                - (mesh.vertex_lon[vi] as f64) * (mesh.vertex_lat[vj] as f64);
            j = i;
        }
        if area2 < 0.0 {
            vids.reverse();
        }

        let wid = cells.waterbody_id[c];
        let is_lake = wid >= 1;
        let is_dry_land = cells.elevation_meters[c] >= 0.0 && wid == -1;
        let is_ocean = !is_dry_land && !is_lake;
        let c_lon = mesh.cell_lon[c] as f64;
        let c_lat = mesh.cell_lat[c] as f64;

        for k in 0..vlen {
            let u = vids[k];
            let v = vids[(k + 1) % vlen];
            if u == v {
                continue;
            }
            let is_forward = u < v;
            let (u_min, u_max) = if is_forward { (u, v) } else { (v, u) };
            let u_max_i = u_max as i32;
            let base = u_min << 2;
            let mut ei = -1i32;
            for slot in 0..4 {
                let other = slot_other[base + slot];
                if other == u_max_i {
                    ei = slot_edge[base + slot];
                    break;
                }
                if other == -1 {
                    ei = edge_u.len() as i32;
                    slot_other[base + slot] = u_max_i;
                    slot_edge[base + slot] = ei;
                    edge_u.push(u_min as i32);
                    edge_v.push(u_max_i);
                    edge_left.push(-1);
                    edge_right.push(-1);
                    break;
                }
            }
            if ei == -1 {
                let u_key = u_min as u64 * v_stride + u_max as u64;
                ei = *overflow.entry(u_key).or_insert_with(|| {
                    let id = edge_u.len() as i32;
                    edge_u.push(u_min as i32);
                    edge_v.push(u_max_i);
                    edge_left.push(-1);
                    edge_right.push(-1);
                    id
                });
            }
            if is_forward {
                edge_left[ei as usize] = c as i32;
            } else {
                edge_right[ei as usize] = c as i32;
            }
            if is_dry_land || is_lake {
                touches_dry_land[u] = 1;
            } else if is_ocean {
                sum_water_lon[u] += c_lon;
                sum_water_lat[u] += c_lat;
                water_cnt[u] = water_cnt[u].saturating_add(1);
            }
        }
    }

    let mut disp_lon: Vec<f64> = mesh.vertex_lon.iter().map(|&x| x as f64).collect();
    let mut disp_lat: Vec<f64> = mesh.vertex_lat.iter().map(|&y| y as f64).collect();
    let mut on_map_bound = vec![0u8; v_count];

    for v in 0..v_count {
        let vx = disp_lon[v];
        let vy = disp_lat[v];
        if is_point_on_bounds(vx, vy, bounds, eps_lon, eps_lat) {
            on_map_bound[v] = 1;
            continue;
        }
        let wc = water_cnt[v];
        if touches_dry_land[v] == 1 && wc > 0 {
            let wx = sum_water_lon[v] / wc as f64;
            let wy = sum_water_lat[v] / wc as f64;
            disp_lon[v] = (vx + (wx - vx) * 0.36).clamp(bounds.min_lon, bounds.max_lon);
            disp_lat[v] = (vy + (wy - vy) * 0.36).clamp(bounds.min_lat, bounds.max_lat);
        }
    }

    VoronoiTopology { edge_u, edge_v, edge_left, edge_right, disp_lon, disp_lat, on_map_bound }
}

/// Exact port of `getLakeFillOwner(state)`.
pub fn get_lake_fill_owner(state: &WorldState) -> Vec<i32> {
    let mesh = &state.mesh;
    let cells = &state.cells;
    let n = mesh.cell_count as usize;
    let mut owner = vec![-1i32; n];
    if n == 0 {
        return owner;
    }
    let mut queue = Vec::with_capacity(n / 8);

    for c in 0..n {
        if cells.waterbody_id[c] == -1 && cells.elevation_meters[c] >= 0.0 {
            owner[c] = c as i32;
        }
    }
    for c in 0..n {
        if cells.waterbody_id[c] < 1 {
            continue;
        }
        let cx = mesh.cell_lon[c] as f64;
        let cy = mesh.cell_lat[c] as f64;
        let cos_lat = (cy * std::f64::consts::PI / 180.0).cos().max(0.15);
        let ns = mesh.cell_neighbor_offsets[c] as usize;
        let ne = mesh.cell_neighbor_offsets[c + 1] as usize;
        let mut best_land = -1i32;
        let mut best_d2 = f64::INFINITY;
        for i in ns..ne {
            let nb = mesh.cell_neighbor_ids[i] as usize;
            if owner[nb] != nb as i32 {
                continue;
            }
            let dx = (mesh.cell_lon[nb] as f64 - cx) * cos_lat;
            let dy = mesh.cell_lat[nb] as f64 - cy;
            let d2 = dx * dx + dy * dy;
            if d2 < best_d2 || (d2 == best_d2 && (best_land < 0 || (nb as i32) < best_land)) {
                best_d2 = d2;
                best_land = nb as i32;
            }
        }
        if best_land >= 0 {
            owner[c] = best_land;
            queue.push(c);
        }
    }

    let mut q_head = 0usize;
    while q_head < queue.len() {
        let ring_end = queue.len();
        for qi in q_head..ring_end {
            let cur = queue[qi];
            let src = owner[cur];
            let ns = mesh.cell_neighbor_offsets[cur] as usize;
            let ne = mesh.cell_neighbor_offsets[cur + 1] as usize;
            for i in ns..ne {
                let nb = mesh.cell_neighbor_ids[i] as usize;
                if cells.waterbody_id[nb] < 1 || owner[nb] != -1 {
                    continue;
                }
                let nx = mesh.cell_lon[nb] as f64;
                let ny = mesh.cell_lat[nb] as f64;
                let cos_lat = (ny * std::f64::consts::PI / 180.0).cos().max(0.15);
                let bns = mesh.cell_neighbor_offsets[nb] as usize;
                let bne = mesh.cell_neighbor_offsets[nb + 1] as usize;
                let mut best_owner = src;
                let mut best_d2 = f64::INFINITY;
                for j in bns..bne {
                    let adj = mesh.cell_neighbor_ids[j] as usize;
                    let cand = owner[adj];
                    if cand < 0 {
                        continue;
                    }
                    let cu = cand as usize;
                    let dx = (mesh.cell_lon[cu] as f64 - nx) * cos_lat;
                    let dy = mesh.cell_lat[cu] as f64 - ny;
                    let d2 = dx * dx + dy * dy;
                    if d2 < best_d2 || (d2 == best_d2 && cand < best_owner) {
                        best_d2 = d2;
                        best_owner = cand;
                    }
                }
                owner[nb] = best_owner;
                queue.push(nb);
            }
        }
        q_head = ring_end;
    }
    owner
}

#[inline]
pub fn vertex_pair_hash(va: i32, vb: i32, sub_idx: u32, seed: u32) -> f64 {
    let lo = (va.min(vb) as u32).wrapping_add(1);
    let hi = (va.max(vb) as u32).wrapping_add(1);
    let mut h = seed
        ^ lo.wrapping_mul(0x9e3779b1)
        ^ hi.wrapping_mul(0x85ebca77)
        ^ sub_idx.wrapping_add(17).wrapping_mul(0xc2b2ae35);
    h ^= h >> 15;
    h = h.wrapping_mul(0x2c1b3c6d);
    h ^= h >> 12;
    (h as f64) / 4294967296.0 - 0.5
}

pub fn chaikin_open_keep_endpoints(points: &[Pt], passes: usize) -> Vec<Pt> {
    if points.len() <= 2 || passes == 0 {
        return points.to_vec();
    }
    let mut cur = points.to_vec();
    for _ in 0..passes {
        let mut next = Vec::with_capacity(cur.len() * 2);
        next.push(cur[0]);
        let last = cur.len() - 1;
        for i in 0..last {
            let p0 = cur[i];
            let p1 = cur[i + 1];
            if i > 0 {
                next.push([0.75 * p0[0] + 0.25 * p1[0], 0.75 * p0[1] + 0.25 * p1[1]]);
            }
            if i + 1 < last {
                next.push([0.25 * p0[0] + 0.75 * p1[0], 0.25 * p0[1] + 0.75 * p1[1]]);
            }
        }
        next.push(cur[last]);
        cur = next;
    }
    cur
}

pub fn chaikin_closed_loop(points: &[Pt], passes: usize) -> Vec<Pt> {
    let mut m = points.len();
    if m >= 2 && (points[0][0] - points[m - 1][0]).abs() <= 1e-12 && (points[0][1] - points[m - 1][1]).abs() <= 1e-12 {
        m -= 1;
    }
    if m < 3 || passes == 0 {
        let mut copy = points[..m].to_vec();
        if let Some(&first) = copy.first() {
            copy.push(first);
        }
        return copy;
    }
    let mut cur = points[..m].to_vec();
    for _ in 0..passes {
        let len = cur.len();
        let mut next = Vec::with_capacity(len * 2 + 1);
        for i in 0..len {
            let p0 = cur[i];
            let p1 = cur[(i + 1) % len];
            next.push([0.75 * p0[0] + 0.25 * p1[0], 0.75 * p0[1] + 0.25 * p1[1]]);
            next.push([0.25 * p0[0] + 0.75 * p1[0], 0.25 * p0[1] + 0.75 * p1[1]]);
        }
        cur = next;
    }
    cur.push(cur[0]);
    cur
}
