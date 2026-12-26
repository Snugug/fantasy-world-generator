//! Outlines of area landmarks: the boundary rings of a set of Voronoi cells (shared edges cancel,
//! holes kept) smoothed by one Chaikin pass, their bounding box, and their spherical area.

use crate::core::{GeoBounds, MeshGraph};
use rustc_hash::FxHashMap;

/// Directed boundary edges by start vertex, walked in the order the start vertices were first
/// added (a start vertex whose edges all went and came back counts as added anew).
#[derive(Default)]
struct BoundaryEdges {
    slots: Vec<(u32, Vec<u32>)>,
    live: Vec<bool>,
    slot_of: FxHashMap<u32, usize>,
    head: usize,
}

impl BoundaryEdges {
    fn remove(&mut self, u: u32) {
        if let Some(slot) = self.slot_of.remove(&u) {
            self.live[slot] = false;
        }
    }

    /// Adds edge `u -> v`, or cancels it against an existing `v -> u`.
    fn add_half_edge(&mut self, u: u32, v: u32) {
        if let Some(&slot) = self.slot_of.get(&v) {
            let rev = &mut self.slots[slot].1;
            if let Some(i) = rev.iter().position(|&x| x == u) {
                rev.remove(i);
                if rev.is_empty() {
                    self.remove(v);
                }
                return;
            }
        }
        match self.slot_of.get(&u) {
            Some(&slot) => self.slots[slot].1.push(v),
            None => {
                self.slot_of.insert(u, self.slots.len());
                self.slots.push((u, vec![v]));
                self.live.push(true);
            }
        }
    }

    /// Takes the last edge out of `u` (`None` when `u` has none left).
    fn pop_from(&mut self, u: u32) -> Option<u32> {
        let slot = *self.slot_of.get(&u)?;
        let next = self.slots[slot].1.pop();
        if self.slots[slot].1.is_empty() {
            self.remove(u);
        }
        next
    }

    /// The earliest-added start vertex that still has edges.
    fn first(&mut self) -> Option<u32> {
        while self.head < self.slots.len() && !self.live[self.head] {
            self.head += 1;
        }
        self.slots.get(self.head).map(|s| s.0)
    }
}

/// The vertex ring of cell `c`, counter-clockwise, without repeats (`None` when degenerate).
fn cell_ring(mesh: &MeshGraph, c: usize) -> Option<Vec<u32>> {
    let s = *mesh.cell_vertex_offsets.get(c)? as usize;
    let e = *mesh.cell_vertex_offsets.get(c + 1)? as usize;
    if e < s + 3 {
        return None;
    }
    let mut vids: Vec<u32> = Vec::with_capacity(e - s);
    for &vid in &mesh.cell_vertex_ids[s..e] {
        if vids.last() != Some(&vid) {
            vids.push(vid);
        }
    }
    while vids.len() >= 2 && vids[0] == vids[vids.len() - 1] {
        vids.pop();
    }
    if vids.len() < 3 {
        return None;
    }
    let (lon, lat) = (|v: u32| mesh.vertex_lon[v as usize] as f64, |v: u32| mesh.vertex_lat[v as usize] as f64);
    let mut area2 = 0.0;
    let mut j = vids.len() - 1;
    for i in 0..vids.len() {
        area2 += lon(vids[j]) * lat(vids[i]) - lon(vids[i]) * lat(vids[j]);
        j = i;
    }
    if area2 < 0.0 {
        vids.reverse();
    }
    Some(vids)
}

/// The closed vertex loops bounding `cell_ids`.
fn boundary_loops(mesh: &MeshGraph, cell_ids: &[u32]) -> Vec<Vec<u32>> {
    let mut edges = BoundaryEdges::default();
    for vids in cell_ids.iter().filter_map(|&c| cell_ring(mesh, c as usize)) {
        for k in 0..vids.len() {
            let (u, v) = (vids[k], vids[(k + 1) % vids.len()]);
            if u != v {
                edges.add_half_edge(u, v);
            }
        }
    }
    let mut loops = Vec::new();
    while let Some(start) = edges.first() {
        let Some(mut cur) = edges.pop_from(start) else {
            edges.remove(start);
            continue;
        };
        let mut lp = vec![start];
        let mut closed = false;
        for _ in 0..50_000 {
            if cur == start {
                closed = true;
                break;
            }
            lp.push(cur);
            match edges.pop_from(cur) {
                Some(next) => cur = next,
                None => break,
            }
        }
        if closed && lp.len() >= 3 {
            loops.push(lp);
        }
    }
    loops
}

/// One Chaikin pass over closed loop `lp`, clamped to `bounds`, as `[lon0, lat0, ...]`.
fn chaikin_ring(mesh: &MeshGraph, lp: &[u32], bounds: &GeoBounds) -> Vec<f64> {
    let clamp_lon = |x: f64| f64::max(bounds.min_lon, f64::min(bounds.max_lon, x));
    let clamp_lat = |y: f64| f64::max(bounds.min_lat, f64::min(bounds.max_lat, y));
    let mut flat = Vec::with_capacity(lp.len() * 4);
    for i in 0..lp.len() {
        let (a, b) = (lp[i] as usize, lp[(i + 1) % lp.len()] as usize);
        let (ax, ay) = (mesh.vertex_lon[a] as f64, mesh.vertex_lat[a] as f64);
        let (bx, by) = (mesh.vertex_lon[b] as f64, mesh.vertex_lat[b] as f64);
        flat.push(clamp_lon(0.75 * ax + 0.25 * bx));
        flat.push(clamp_lat(0.75 * ay + 0.25 * by));
        flat.push(clamp_lon(0.25 * ax + 0.75 * bx));
        flat.push(clamp_lat(0.25 * ay + 0.75 * by));
    }
    flat
}

/// Closed, once Chaikin-smoothed boundary rings `[lon0, lat0, ...]` of `cell_ids` (contiguous or
/// not; interior edges cancel and holes are kept), clamped to the map `bounds`.
pub fn cells_boundary_rings(mesh: &MeshGraph, cell_ids: &[u32], bounds: &GeoBounds) -> Vec<Vec<f64>> {
    if cell_ids.is_empty() {
        return Vec::new();
    }
    boundary_loops(mesh, cell_ids)
        .iter()
        .map(|lp| chaikin_ring(mesh, lp, bounds))
        .filter(|flat| flat.len() >= 6)
        .collect()
}

/// The bounding box of `rings` (`None` when they hold no point).
pub fn rings_bounds(rings: &[Vec<f64>]) -> Option<GeoBounds> {
    let mut b = GeoBounds { min_lon: f64::INFINITY, min_lat: f64::INFINITY, max_lon: f64::NEG_INFINITY, max_lat: f64::NEG_INFINITY };
    let mut has_point = false;
    for p in rings.iter().flat_map(|r| r.as_chunks::<2>().0) {
        let (x, y) = (p[0], p[1]);
        if x < b.min_lon {
            b.min_lon = x;
        }
        if x > b.max_lon {
            b.max_lon = x;
        }
        if y < b.min_lat {
            b.min_lat = y;
        }
        if y > b.max_lat {
            b.max_lat = y;
        }
        has_point = true;
    }
    has_point.then_some(b)
}

/// The spherical surface area (km²) enclosed by `rings`: counter-clockwise outer rings add and
/// clockwise holes subtract.
pub fn rings_area_km2(rings: &[Vec<f64>], planet_radius_meters: f64) -> f64 {
    if rings.is_empty() || planet_radius_meters <= 0.0 {
        return 0.0;
    }
    let r_km = planet_radius_meters / 1000.0;
    let deg2rad = std::f64::consts::PI / 180.0;
    let mut signed_total = 0.0;
    for ring in rings {
        let n = ring.len() / 2;
        if n < 3 {
            continue;
        }
        let mut ring_sum = 0.0;
        for i in 0..n {
            let j = (i + 1) % n;
            let (lon1, lat1) = (ring[i * 2] * deg2rad, ring[i * 2 + 1] * deg2rad);
            let (lon2, lat2) = (ring[j * 2] * deg2rad, ring[j * 2 + 1] * deg2rad);
            ring_sum += (lon2 - lon1) * (lat1.sin() + lat2.sin());
        }
        signed_total += -0.5 * r_km * r_km * ring_sum;
    }
    signed_total.abs()
}
