//! Lazy Voronoi topology & lake-fill-owner cache shared across all on-demand world polygon
//! overlays (`biomes`, `provinces`, `municipalities`, `religions`, `languages`, `cultures`,
//! `land-use`, `seismic-zones`). Mirrors `vector_tile::voronoi_topo` & `lake_fill_owner`.

use crate::core::{GeoBounds, MeshGraph, WorldState};
use rustc_hash::FxHashMap;

pub(super) type Pt = [f64; 2];

pub(super) struct OverlayVoronoi {
    pub edge_u: Vec<i32>,
    pub edge_v: Vec<i32>,
    pub edge_left: Vec<i32>,
    pub edge_right: Vec<i32>,
    pub disp_lon: Vec<f64>,
    pub disp_lat: Vec<f64>,
    pub on_map_bound: Vec<u8>,
    pub fill_owner: Vec<i32>,
}

impl OverlayVoronoi {
    pub(super) fn build(state: &WorldState) -> Self {
        let (topo, fill_owner) = rayon::join(|| build_voronoi_topology(state), || get_lake_fill_owner(state));
        Self {
            edge_u: topo.edge_u,
            edge_v: topo.edge_v,
            edge_left: topo.edge_left,
            edge_right: topo.edge_right,
            disp_lon: topo.disp_lon,
            disp_lat: topo.disp_lat,
            on_map_bound: topo.on_map_bound,
            fill_owner,
        }
    }
}

struct RawTopo {
    edge_u: Vec<i32>,
    edge_v: Vec<i32>,
    edge_left: Vec<i32>,
    edge_right: Vec<i32>,
    disp_lon: Vec<f64>,
    disp_lat: Vec<f64>,
    on_map_bound: Vec<u8>,
}

#[inline]
fn is_point_on_bounds(lon: f64, lat: f64, b: &GeoBounds, eps_lon: f64, eps_lat: f64) -> bool {
    (lon - b.min_lon).abs() <= eps_lon
        || (lon - b.max_lon).abs() <= eps_lon
        || (lat - b.min_lat).abs() <= eps_lat
        || (lat - b.max_lat).abs() <= eps_lat
}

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

fn build_voronoi_topology(state: &WorldState) -> RawTopo {
    let mesh = &state.mesh;
    let v_count = mesh.vertex_count as usize;
    let cap = (mesh.cell_count as usize * 3 + 256).max(64);
    let mut b = TopologyBuilder {
        v_stride: (v_count + 1) as u64,
        slot_other: vec![-1i32; v_count * 4],
        slot_edge: vec![0i32; v_count * 4],
        overflow: FxHashMap::default(),
        edge_u: Vec::with_capacity(cap),
        edge_v: Vec::with_capacity(cap),
        edge_left: Vec::with_capacity(cap),
        edge_right: Vec::with_capacity(cap),
        touches_dry_land: vec![0u8; v_count],
        sum_water_lon: vec![0.0; v_count],
        sum_water_lat: vec![0.0; v_count],
        water_cnt: vec![0u16; v_count],
    };
    let mut vids = Vec::with_capacity(16);
    for c in 0..mesh.cell_count as usize {
        if ccw_cell_ring(mesh, c, &mut vids) {
            b.add_cell_edges(state, c, &vids);
        }
    }
    b.finish(state)
}

fn ccw_cell_ring(mesh: &MeshGraph, c: usize, vids: &mut Vec<usize>) -> bool {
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
    let (mut area2, mut j) = (0.0_f64, vids.len() - 1);
    for (i, &vi) in vids.iter().enumerate() {
        let vj = vids[j];
        area2 += f64::from(mesh.vertex_lon[vj]) * f64::from(mesh.vertex_lat[vi])
            - f64::from(mesh.vertex_lon[vi]) * f64::from(mesh.vertex_lat[vj]);
        j = i;
    }
    if area2 < 0.0 {
        vids.reverse();
    }
    true
}

impl TopologyBuilder {
    fn edge_index(&mut self, u_min: usize, u_max: usize) -> i32 {
        let u_max_i = u_max as i32;
        let base = u_min << 2;
        for slot in 0..4 {
            let other = self.slot_other[base + slot];
            if other == u_max_i {
                return self.slot_edge[base + slot];
            }
            if other == -1 {
                let ei = self.edge_u.len() as i32;
                self.slot_other[base + slot] = u_max_i;
                self.slot_edge[base + slot] = ei;
                self.edge_u.push(u_min as i32);
                self.edge_v.push(u_max_i);
                self.edge_left.push(-1);
                self.edge_right.push(-1);
                return ei;
            }
        }
        let key = u_min as u64 * self.v_stride + u_max as u64;
        *self.overflow.entry(key).or_insert_with(|| {
            let id = self.edge_u.len() as i32;
            self.edge_u.push(u_min as i32);
            self.edge_v.push(u_max_i);
            self.edge_left.push(-1);
            self.edge_right.push(-1);
            id
        })
    }

    fn add_cell_edges(&mut self, state: &WorldState, c: usize, vids: &[usize]) {
        let (mesh, cells) = (&state.mesh, &state.cells);
        let wid = cells.waterbody_id[c];
        let is_lake = wid >= 1;
        let is_dry = cells.elevation_meters[c] >= 0.0 && wid == -1;
        let is_ocean = !is_dry && !is_lake;
        let (c_lon, c_lat) = (f64::from(mesh.cell_lon[c]), f64::from(mesh.cell_lat[c]));
        for k in 0..vids.len() {
            let (u, v) = (vids[k], vids[(k + 1) % vids.len()]);
            if u == v {
                continue;
            }
            let fwd = u < v;
            let ei = if fwd { self.edge_index(u, v) } else { self.edge_index(v, u) } as usize;
            if fwd { self.edge_left[ei] = c as i32; } else { self.edge_right[ei] = c as i32; }
            if is_dry || is_lake {
                self.touches_dry_land[u] = 1;
            } else if is_ocean {
                self.sum_water_lon[u] += c_lon;
                self.sum_water_lat[u] += c_lat;
                self.water_cnt[u] = self.water_cnt[u].saturating_add(1);
            }
        }
    }

    fn finish(self, state: &WorldState) -> RawTopo {
        let bounds = &state.meta.bounds;
        let mesh = &state.mesh;
        let eps_lon = ((bounds.max_lon - bounds.min_lon) * 1e-4).max(1e-5);
        let eps_lat = ((bounds.max_lat - bounds.min_lat) * 1e-4).max(1e-5);
        let v_count = mesh.vertex_count as usize;
        let mut disp_lon: Vec<f64> = mesh.vertex_lon.iter().map(|&x| f64::from(x)).collect();
        let mut disp_lat: Vec<f64> = mesh.vertex_lat.iter().map(|&y| f64::from(y)).collect();
        let mut on_map_bound = vec![0u8; v_count];
        for v in 0..v_count {
            let (vx, vy) = (disp_lon[v], disp_lat[v]);
            if is_point_on_bounds(vx, vy, bounds, eps_lon, eps_lat) {
                on_map_bound[v] = 1;
            } else if self.touches_dry_land[v] == 1 && self.water_cnt[v] > 0 {
                let inv = 1.0 / f64::from(self.water_cnt[v]);
                let (wx, wy) = (self.sum_water_lon[v] * inv, self.sum_water_lat[v] * inv);
                disp_lon[v] = (vx + (wx - vx) * 0.36).clamp(bounds.min_lon, bounds.max_lon);
                disp_lat[v] = (vy + (wy - vy) * 0.36).clamp(bounds.min_lat, bounds.max_lat);
            }
        }
        RawTopo {
            edge_u: self.edge_u,
            edge_v: self.edge_v,
            edge_left: self.edge_left,
            edge_right: self.edge_right,
            disp_lon,
            disp_lat,
            on_map_bound,
        }
    }
}

fn nearest_owner_among(mesh: &MeshGraph, owner: &[i32], c: usize, check_self: bool, fallback: i32) -> i32 {
    let (cx, cy) = (f64::from(mesh.cell_lon[c]), f64::from(mesh.cell_lat[c]));
    let cos_lat = (cy * std::f64::consts::PI / 180.0).cos().max(0.15);
    let (ns, ne) = (mesh.cell_neighbor_offsets[c] as usize, mesh.cell_neighbor_offsets[c + 1] as usize);
    let (mut best, mut best_d2) = (fallback, f64::INFINITY);
    for i in ns..ne {
        let nb = mesh.cell_neighbor_ids[i] as usize;
        let cand = owner[nb];
        if check_self && cand != nb as i32 || !check_self && cand < 0 {
            continue;
        }
        let cu = cand as usize;
        let dx = (f64::from(mesh.cell_lon[cu]) - cx) * cos_lat;
        let dy = f64::from(mesh.cell_lat[cu]) - cy;
        let d2 = dx * dx + dy * dy;
        if d2 < best_d2 || (d2 == best_d2 && (best < 0 || cand < best)) {
            best_d2 = d2;
            best = cand;
        }
    }
    best
}

fn get_lake_fill_owner(state: &WorldState) -> Vec<i32> {
    let (mesh, cells) = (&state.mesh, &state.cells);
    let n = mesh.cell_count as usize;
    let mut owner = vec![-1i32; n];
    let mut queue = Vec::with_capacity(n / 8);
    for c in 0..n {
        if cells.waterbody_id[c] == -1 && cells.elevation_meters[c] >= 0.0 {
            owner[c] = c as i32;
        }
    }
    for c in 0..n {
        if cells.waterbody_id[c] >= 1 {
            let land = nearest_owner_among(mesh, &owner, c, true, -1);
            if land >= 0 {
                owner[c] = land;
                queue.push(c);
            }
        }
    }
    let mut head = 0usize;
    while head < queue.len() {
        let end = queue.len();
        for qi in head..end {
            let cur = queue[qi];
            let src = owner[cur];
            let (ns, ne) = (mesh.cell_neighbor_offsets[cur] as usize, mesh.cell_neighbor_offsets[cur + 1] as usize);
            for i in ns..ne {
                let nb = mesh.cell_neighbor_ids[i] as usize;
                if cells.waterbody_id[nb] >= 1 && owner[nb] == -1 {
                    owner[nb] = nearest_owner_among(mesh, &owner, nb, false, src);
                    queue.push(nb);
                }
            }
        }
        head = end;
    }
    owner
}

#[inline]
pub(super) fn vertex_pair_hash(va: i32, vb: i32, sub_idx: u32, seed: u32) -> f64 {
    let lo = (va.min(vb) as u32).wrapping_add(1);
    let hi = (va.max(vb) as u32).wrapping_add(1);
    let mut h = seed
        ^ lo.wrapping_mul(0x9e3779b1)
        ^ hi.wrapping_mul(0x85ebca77)
        ^ sub_idx.wrapping_add(17).wrapping_mul(0xc2b2ae35);
    h ^= h >> 15;
    h = h.wrapping_mul(0x2c1b3c6d);
    h ^= h >> 12;
    (h as f64) / 4_294_967_296.0 - 0.5
}

pub(super) fn chaikin_open_keep_endpoints(points: &[Pt], passes: usize) -> Vec<Pt> {
    if points.len() <= 2 || passes == 0 {
        return points.to_vec();
    }
    let mut cur = points.to_vec();
    for _ in 0..passes {
        let mut next = Vec::with_capacity(cur.len() * 2);
        next.push(cur[0]);
        let last = cur.len() - 1;
        for i in 0..last {
            let (p0, p1) = (cur[i], cur[i + 1]);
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

pub(super) fn chaikin_closed_loop(points: &[Pt], passes: usize) -> Vec<Pt> {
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
            let (p0, p1) = (cur[i], cur[(i + 1) % len]);
            next.push([0.75 * p0[0] + 0.25 * p1[0], 0.75 * p0[1] + 0.25 * p1[1]]);
            next.push([0.25 * p0[0] + 0.75 * p1[0], 0.25 * p0[1] + 0.75 * p1[1]]);
        }
        cur = next;
    }
    cur.push(cur[0]);
    cur
}
