//! Land clearance at (`OceanClearance`, `LandmassRingBox`, `are_mesh_neighbors_or_equal`, `clamp_floor`) for routes.

use crate::core::{MeshGraph, WorldState};
use std::cell::RefCell;

pub const DEG_TO_RAD: f64 = std::f64::consts::PI / 180.0;

pub fn are_mesh_neighbors_or_equal(mesh: &MeshGraph, a: usize, b: usize) -> bool {
    if a == b {
        return true;
    }
    let s = mesh.cell_neighbor_offsets[a] as usize;
    let e = mesh.cell_neighbor_offsets[a + 1] as usize;
    (s..e).any(|i| mesh.cell_neighbor_ids[i] as usize == b)
}

/// A coarse grid over the map saying how far every point of a square is, at least, from the
/// nearest cell centre that is not ocean (degrees).
#[derive(Clone, Debug)]
pub struct OceanClearance {
    pub min_lon: f64,
    pub min_lat: f64,
    pub inv_step_lon: f64,
    pub inv_step_lat: f64,
    pub size: usize,
    pub clear_deg: Vec<f32>,
    pub step_deg: f64,
    pub land_offsets: Vec<u32>,
    pub land_cells: Vec<u32>,
}

const OCEAN_CLEARANCE_MAX_RINGS: i64 = 6;

#[inline]
pub(crate) fn clamp_floor(v: f64, size: usize) -> i64 {
    f64::max(0.0, f64::min((size - 1) as f64, v.floor())) as i64
}

/// How far (lon, lat) is, at least, from the nearest cell centre that is not ocean, degrees.
pub fn land_clearance_at(state: &WorldState, clearance: &OceanClearance, lon: f64, lat: f64) -> f64 {
    let mesh = &state.mesh;
    let size = clearance.size as i64;
    let bx = clamp_floor((lon - clearance.min_lon) * clearance.inv_step_lon, clearance.size);
    let by = clamp_floor((lat - clearance.min_lat) * clearance.inv_step_lat, clearance.size);
    let mut best = f64::INFINITY;
    for ring in 0..=OCEAN_CLEARANCE_MAX_RINGS {
        for y in by - ring..=by + ring {
            if y < 0 || y >= size {
                continue;
            }
            let edge_row = y == by - ring || y == by + ring;
            let mut x = bx - ring;
            while x <= bx + ring {
                if x >= 0 && x < size {
                    let b = (y * size + x) as usize;
                    for k in clearance.land_offsets[b] as usize..clearance.land_offsets[b + 1] as usize {
                        let c = clearance.land_cells[k] as usize;
                        let dx = mesh.cell_lon[c] as f64 - lon;
                        let dy = mesh.cell_lat[c] as f64 - lat;
                        let d2 = dx * dx + dy * dy;
                        if d2 < best {
                            best = d2;
                        }
                    }
                }
                if ring == 0 {
                    break;
                }
                x += if edge_row { 1 } else { 2 * ring };
            }
        }
        let ruled_out = (ring - 1).max(0) as f64 * clearance.step_deg;
        if best <= ruled_out * ruled_out {
            return best.sqrt();
        }
        if ring == OCEAN_CLEARANCE_MAX_RINGS {
            return f64::min(best.sqrt(), ruled_out);
        }
    }
    0.0
}

pub const OCEAN_CLEARANCE_GRID: usize = 256;

#[derive(Clone, Copy, Debug)]
pub struct LandmassRingBox {
    /// Index of the ring in `state.landmassPolygons`.
    pub ring: usize,
    pub min_x: f64,
    pub min_y: f64,
    pub max_x: f64,
    pub max_y: f64,
}

/// Spatial index over `state.landmassPolygons`.
#[derive(Debug)]
pub struct LandmassPolygonIndex {
    pub empty: bool,
    pub ring_count: usize,
    pub rings: Vec<LandmassRingBox>,
    pub min_lon: f64,
    pub min_lat: f64,
    pub max_lon: f64,
    pub max_lat: f64,
    pub inv_step_lon: f64,
    pub inv_step_lat: f64,
    pub step_deg: f64,
    pub size: usize,
    pub edge_ax: Vec<f64>,
    pub edge_ay: Vec<f64>,
    pub edge_bx: Vec<f64>,
    pub edge_by: Vec<f64>,
    pub bucket_offsets: Vec<u32>,
    pub bucket_edges: Vec<u32>,
    /// 0 = strictly outside landmass, 1 = strictly inside landmass, 2 = contains coastline edge(s).
    pub bucket_status: Vec<u8>,
    /// `edgeStamp` and `stampTick` (per-call edge dedupe).
    pub edge_stamp: RefCell<(Vec<u32>, u32)>,
    pub plain_from: Vec<i32>,
    /// `bucket_edges` again, each entry with its edge's ends and the first bucket column the
    /// edge covers (the same in every row): what `is_inside_drawn_landmass` reads, in one place.
    pub bucket_entries: Vec<LandmassBucketEdge>,
}

/// An entry of `LandmassPolygonIndex::bucket_entries`.
#[derive(Clone, Copy, Debug)]
pub struct LandmassBucketEdge {
    pub ay: f64,
    pub by: f64,
    pub ax: f64,
    pub bx: f64,
    pub first_col: u32,
}

pub const LANDMASS_GRID_SIZE: usize = 128;

pub fn point_in_ring_2d(px: f64, py: f64, ring: &[[f64; 2]]) -> bool {
    let mut inside = false;
    let n = ring.len();
    if n == 0 {
        return false;
    }
    let mut j = n - 1;
    for i in 0..n {
        let xi = ring[i][0];
        let yi = ring[i][1];
        let xj = ring[j][0];
        let yj = ring[j][1];
        if (yi > py) != (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi {
            inside = !inside;
        }
        j = i;
    }
    inside
}

#[allow(clippy::too_many_arguments)]
pub fn segments_touch_or_cross_2d(ax: f64, ay: f64, bx: f64, by: f64, cx: f64, cy: f64, dx: f64, dy: f64) -> bool {
    
    if f64::max(ax, bx) < f64::min(cx, dx) || f64::max(cx, dx) < f64::min(ax, bx) {
        return false;
    }
    if f64::max(ay, by) < f64::min(cy, dy) || f64::max(cy, dy) < f64::min(ay, by) {
        return false;
    }
    let orient = |px: f64, py: f64, qx: f64, qy: f64, rx: f64, ry: f64| (qx - px) * (ry - py) - (qy - py) * (rx - px);
    let o1 = orient(ax, ay, bx, by, cx, cy);
    let o2 = orient(ax, ay, bx, by, dx, dy);
    let o3 = orient(cx, cy, dx, dy, ax, ay);
    let o4 = orient(cx, cy, dx, dy, bx, by);
    if ((o1 > 0.0 && o2 < 0.0) || (o1 < 0.0 && o2 > 0.0)) && ((o3 > 0.0 && o4 < 0.0) || (o3 < 0.0 && o4 > 0.0)) {
        return true;
    }
    let eps = 1e-12;
    let on_seg = |px: f64, py: f64, qx: f64, qy: f64, rx: f64, ry: f64| {
        rx >= f64::min(px, qx) - eps && rx <= f64::max(px, qx) + eps && ry >= f64::min(py, qy) - eps && ry <= f64::max(py, qy) + eps
    };
    if o1.abs() <= eps && on_seg(ax, ay, bx, by, cx, cy) {
        return true;
    }
    if o2.abs() <= eps && on_seg(ax, ay, bx, by, dx, dy) {
        return true;
    }
    if o3.abs() <= eps && on_seg(cx, cy, dx, dy, ax, ay) {
        return true;
    }
    if o4.abs() <= eps && on_seg(cx, cy, dx, dy, bx, by) {
        return true;
    }
    false
}
