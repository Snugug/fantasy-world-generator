//! Grouping closed rings into polygons (each outer ring with the holes inside it), and smoothing
//! the boundary chains between regions the same way from either side.

use super::voronoi_topo::{
    chaikin_closed_loop, chaikin_open_keep_endpoints, vertex_pair_hash, Pt, VoronoiTopology,
};
use crate::core::WorldState;

#[derive(Clone, Copy)]
pub(super) struct BoundaryEdge {
    pub u_min: i32,
    pub u_max: i32,
    pub c_left: i32,
    pub c_right: i32,
    pub reg_l: i32,
    pub reg_r: i32,
    pub min_reg: i32,
    pub max_reg: i32,
    pub is_smoothable: bool,
    pub is_land_border: bool,
}

pub(super) fn smooth_canonical_interior_chain(
    state: &WorldState,
    topo: &VoronoiTopology,
    vids: &[i32],
    edges: &[BoundaryEdge],
    is_closed_loop: bool,
    layer_seed: u32,
) -> Vec<Pt> {
    let bounds = &state.meta.bounds;
    let mesh = &state.mesh;
    let seg_count = vids.len().saturating_sub(1);
    if seg_count == 0 {
        return Vec::new();
    }
    let mut ctrl = Vec::with_capacity(seg_count * 4 + 1);
    for k in 0..seg_count {
        let va = vids[k];
        let vb = vids[k + 1];
        let e = edges[k];
        let ax = topo.disp_lon[va as usize];
        let ay = topo.disp_lat[va as usize];
        let bx = topo.disp_lon[vb as usize];
        let by = topo.disp_lat[vb as usize];
        ctrl.push([ax, ay]);

        let edge_len = crate::math::len2(bx - ax, by - ay);
        let mut mx = (ax + bx) * 0.5;
        let mut my = (ay + by) * 0.5;

        let jit = vertex_pair_hash(va, vb, 0, layer_seed);
        let target_cell = if jit >= 0.0 { e.c_left } else { e.c_right };
        if target_cell >= 0 && edge_len > 1e-9 {
            let tc = target_cell as usize;
            let tx = mesh.cell_lon[tc] as f64 - mx;
            let ty = mesh.cell_lat[tc] as f64 - my;
            let t_dist = crate::math::len2(tx, ty);
            if t_dist > 1e-9 {
                let mut amp = jit.abs() * 2.0;
                if !is_closed_loop && seg_count >= 2 && (k == 0 || k + 1 == seg_count) {
                    amp *= 0.65;
                }
                let mv = (0.22 * edge_len).min(0.28 * t_dist) * amp;
                mx = (mx + (tx / t_dist) * mv).clamp(bounds.min_lon, bounds.max_lon);
                my = (my + (ty / t_dist) * mv).clamp(bounds.min_lat, bounds.max_lat);
            }
        }

        let dx1 = mx - ax;
        let dy1 = my - ay;
        let j1 = vertex_pair_hash(va, vb, 1, layer_seed) * if !is_closed_loop && k == 0 { 0.05 } else { 0.09 };
        let q1x = ((ax + mx) * 0.5 - dy1 * j1).clamp(bounds.min_lon, bounds.max_lon);
        let q1y = ((ay + my) * 0.5 + dx1 * j1).clamp(bounds.min_lat, bounds.max_lat);

        let dx2 = bx - mx;
        let dy2 = by - my;
        let j2 =
            vertex_pair_hash(va, vb, 2, layer_seed) * if !is_closed_loop && k + 1 == seg_count { 0.05 } else { 0.09 };
        let q2x = ((mx + bx) * 0.5 - dy2 * j2).clamp(bounds.min_lon, bounds.max_lon);
        let q2y = ((my + by) * 0.5 + dx2 * j2).clamp(bounds.min_lat, bounds.max_lat);

        ctrl.push([q1x, q1y]);
        ctrl.push([mx, my]);
        ctrl.push([q2x, q2y]);
    }
    let last_vid = vids[seg_count] as usize;
    ctrl.push([topo.disp_lon[last_vid], topo.disp_lat[last_vid]]);
    if is_closed_loop {
        chaikin_closed_loop(&ctrl, 2)
    } else {
        chaikin_open_keep_endpoints(&ctrl, 2)
    }
}

pub fn signed_lon_lat_area(ring: &[Pt]) -> f64 {
    let n = ring.len();
    let mut area = 0.0;
    let mut j = n.saturating_sub(1);
    for i in 0..n {
        area += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
        j = i;
    }
    area * 0.5
}

fn point_in_ring(px: f64, py: f64, ring: &[Pt]) -> bool {
    let n = ring.len();
    let mut inside = false;
    let mut j = n.saturating_sub(1);
    for i in 0..n {
        let (xi, yi) = (ring[i][0], ring[i][1]);
        let (xj, yj) = (ring[j][0], ring[j][1]);
        if (yi > py) != (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi {
            inside = !inside;
        }
        j = i;
    }
    inside
}

fn normalize_closed_ring(raw: &[Pt], want_ccw: bool) -> Vec<Pt> {
    let mut ring = raw.to_vec();
    if ring.len() >= 2 && (ring[0][0] != ring[ring.len() - 1][0] || ring[0][1] != ring[ring.len() - 1][1]) {
        ring.push(ring[0]);
    }
    if (signed_lon_lat_area(&ring) > 0.0) != want_ccw {
        ring.reverse();
    }
    ring
}

/// A closed ring with its bounding box and unsigned area.
struct RingInfo<'a> {
    ring: &'a [Pt],
    min_x: f64,
    min_y: f64,
    max_x: f64,
    max_y: f64,
    abs_area: f64,
}

impl<'a> RingInfo<'a> {
    /// Measures a ring; none for one with too few points or no area.
    fn measure(ring: &'a [Pt]) -> Option<Self> {
        if ring.len() < 4 {
            return None;
        }
        let abs_area = signed_lon_lat_area(ring).abs();
        if abs_area < 1e-14 {
            return None;
        }
        let (mut min_x, mut min_y, mut max_x, mut max_y) =
            (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
        for &[x, y] in ring {
            min_x = min_x.min(x);
            min_y = min_y.min(y);
            max_x = max_x.max(x);
            max_y = max_y.max(y);
        }
        Some(RingInfo { ring, min_x, min_y, max_x, max_y, abs_area })
    }

    /// Whether the smaller ring `inner` lies inside this one: its box fits and two of three sample points are inside.
    fn contains(&self, inner: &RingInfo<'_>) -> bool {
        let outer = self;
        if outer.abs_area <= inner.abs_area
            || inner.min_x < outer.min_x
            || inner.max_x > outer.max_x
            || inner.min_y < outer.min_y
            || inner.max_y > outer.max_y
        {
            return false;
        }
        let open_len = (inner.ring.len() - 1).max(1);
        let idxs = [0usize, open_len / 3, (2 * open_len) / 3];
        let mut votes = 0;
        for idx in idxs {
            if point_in_ring(inner.ring[idx][0], inner.ring[idx][1], outer.ring) {
                votes += 1;
            }
        }
        votes >= 2
    }
}

/// For each ring (largest first) how many larger rings contain it, and the last even-depth one that does (-1 if none).
fn nesting_depths(infos: &[RingInfo<'_>]) -> (Vec<i32>, Vec<i32>) {
    let n = infos.len();
    let mut depths = vec![0i32; n];
    let mut smallest_even = vec![-1i32; n];
    for i in 0..n {
        let mut d = 0i32;
        let mut best_outer = -1i32;
        for j in 0..i {
            if infos[j].contains(&infos[i]) {
                d += 1;
                if (depths[j] & 1) == 0 {
                    best_outer = j as i32;
                }
            }
        }
        depths[i] = d;
        smallest_even[i] = best_outer;
    }
    (depths, smallest_even)
}

/// Groups closed rings into outer+hole polygons (exact port of `groupRingsIntoPolygons`).
pub fn group_rings_into_polygons(rings: &[Vec<Pt>]) -> Vec<Vec<Vec<Pt>>> {
    let mut infos: Vec<RingInfo<'_>> = Vec::with_capacity(rings.len());
    for ring in rings {
        if let Some(info) = RingInfo::measure(ring) {
            infos.push(info);
        }
    }
    if infos.is_empty() {
        return Vec::new();
    }
    if infos.len() == 1 {
        return vec![vec![normalize_closed_ring(infos[0].ring, true)]];
    }
    infos.sort_by(|a, b| b.abs_area.total_cmp(&a.abs_area));

    let n = infos.len();
    let (depths, smallest_even) = nesting_depths(&infos);

    let mut outer_poly_idx: Vec<usize> = vec![usize::MAX; n];
    let mut polygons: Vec<Vec<Vec<Pt>>> = Vec::new();
    for i in 0..n {
        if (depths[i] & 1) == 0 {
            outer_poly_idx[i] = polygons.len();
            polygons.push(vec![normalize_closed_ring(infos[i].ring, true)]);
        } else {
            let bo = smallest_even[i];
            if bo >= 0 {
                let pi = outer_poly_idx[bo as usize];
                polygons[pi].push(normalize_closed_ring(infos[i].ring, false));
            } else {
                polygons.push(vec![normalize_closed_ring(infos[i].ring, true)]);
            }
        }
    }
    polygons
}
