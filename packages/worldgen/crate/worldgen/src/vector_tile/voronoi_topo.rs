//! The Voronoi edges between cells (with ocean shoreline vertices expanded), which region fills
//! each lake cell, and deterministic Chaikin smoothing of the chains between regions: what the
//! biome and polity layers are traced from.

pub use super::lake_fill_owner::get_lake_fill_owner;
use crate::core::{GeoBounds, MeshGraph, WorldState};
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

/// The edges found so far (looked up by their two vertices), and what touches each vertex: dry land or
/// lake, and the ocean cells whose centres pull a shoreline vertex seaward.
struct TopologyBuilder {
    v_stride: u64,
    slot_other: Vec<i32>,
    slot_edge: Vec<i32>,
    overflow: FxHashMap<u64, i32>,
    edge_u: Vec<i32>,
    edge_v: Vec<i32>,
    edge_left: Vec<i32>,
    edge_right: Vec<i32>,
    touches_dry_land: Vec<u8>,
    sum_water_lon: Vec<f64>,
    sum_water_lat: Vec<f64>,
    water_cnt: Vec<u16>,
}

pub fn build_voronoi_topology(state: &WorldState) -> VoronoiTopology {
    let mesh = &state.mesh;
    let v_count = mesh.vertex_count as usize;
    let cap = (mesh.cell_count as usize * 3 + 256).max(64);
    let mut builder = TopologyBuilder {
        v_stride: (v_count + 1) as u64,
        slot_other: vec![-1i32; v_count * 4],
        slot_edge: vec![0i32; v_count * 4],
        overflow: FxHashMap::default(),
        edge_u: Vec::with_capacity(cap),
        edge_v: Vec::with_capacity(cap),
        edge_left: Vec::with_capacity(cap),
        edge_right: Vec::with_capacity(cap),
        touches_dry_land: vec![0u8; v_count],
        sum_water_lon: vec![0.0_f64; v_count],
        sum_water_lat: vec![0.0_f64; v_count],
        water_cnt: vec![0u16; v_count],
    };
    let mut vids: Vec<usize> = Vec::with_capacity(16);

    for c in 0..mesh.cell_count as usize {
        if !counter_clockwise_cell_ring(mesh, c, &mut vids) {
            continue;
        }
        builder.add_cell_edges(state, c, &vids);
    }
    builder.finish(state)
}

/// Fills `vids` with a cell's distinct corner vertices in counter-clockwise order; false if fewer than three.
fn counter_clockwise_cell_ring(mesh: &MeshGraph, c: usize, vids: &mut Vec<usize>) -> bool {
    let s = mesh.cell_vertex_offsets[c] as usize;
    let e = mesh.cell_vertex_offsets[c + 1] as usize;
    if e - s < 3 {
        return false;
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
        return false;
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
    true
}

impl TopologyBuilder {
    /// The index of the edge between two vertices (`u_min` < `u_max`), added if it is new.
    fn edge_index(&mut self, u_min: usize, u_max: usize) -> i32 {
        let Self { v_stride, slot_other, slot_edge, overflow, edge_u, edge_v, edge_left, edge_right, .. } = self;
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
            let u_key = u_min as u64 * *v_stride + u_max as u64;
            ei = *overflow.entry(u_key).or_insert_with(|| {
                let id = edge_u.len() as i32;
                edge_u.push(u_min as i32);
                edge_v.push(u_max_i);
                edge_left.push(-1);
                edge_right.push(-1);
                id
            });
        }
        ei
    }

    /// Records cell `c` on the left or right of each edge of its ring, and what it is at each corner vertex.
    fn add_cell_edges(&mut self, state: &WorldState, c: usize, vids: &[usize]) {
        let (mesh, cells) = (&state.mesh, &state.cells);
        let vlen = vids.len();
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
            let ei = self.edge_index(u_min, u_max);
            if is_forward {
                self.edge_left[ei as usize] = c as i32;
            } else {
                self.edge_right[ei as usize] = c as i32;
            }
            if is_dry_land || is_lake {
                self.touches_dry_land[u] = 1;
            } else if is_ocean {
                self.sum_water_lon[u] += c_lon;
                self.sum_water_lat[u] += c_lat;
                self.water_cnt[u] = self.water_cnt[u].saturating_add(1);
            }
        }
    }

    /// The finished topology, with every ocean shoreline vertex drawn part-way towards its ocean cells.
    fn finish(self, state: &WorldState) -> VoronoiTopology {
        let bounds = &state.meta.bounds;
        let mesh = &state.mesh;
        let eps_lon = ((bounds.max_lon - bounds.min_lon) * 1e-4).max(1e-5);
        let eps_lat = ((bounds.max_lat - bounds.min_lat) * 1e-4).max(1e-5);
        let v_count = mesh.vertex_count as usize;
        let Self { edge_u, edge_v, edge_left, edge_right, touches_dry_land, sum_water_lon, sum_water_lat, water_cnt, .. } = self;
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
