//! Find nearest drawn coast point (`DrawnCoastPoint`, `segment_crosses_drawn_coast`, `find_nearest_drawn_coast_point`) for routes.

use super::land_clearance_at::{clamp_floor, segments_touch_or_cross_2d, LandmassPolygonIndex, OceanClearance};
use super::ocean_clearance_grid::build_ocean_clearance;
use super::landmass_index_of::is_inside_drawn_landmass;
use crate::core::{GeoBounds, WorldState};
use crate::gen::road_graph::{get_route_spatial_cache, RouteSpatialCache};
use crate::gen::spline::Point2D;
use std::cell::RefCell;
use std::sync::Arc;

pub fn segment_crosses_drawn_coast(idx: &LandmassPolygonIndex, ax: f64, ay: f64, bx: f64, by: f64) -> bool {
    if idx.empty {
        return false;
    }
    let size = idx.size;
    let clamp_b = |v: f64| -> usize {
        if v < 0.0 {
            0
        } else if v >= size as f64 {
            size - 1
        } else {
            v as usize
        }
    };
    let pad = 1e-6;
    let x0 = clamp_b(((f64::min(ax, bx) - pad - idx.min_lon) * idx.inv_step_lon).floor());
    let x1 = clamp_b(((f64::max(ax, bx) + pad - idx.min_lon) * idx.inv_step_lon).floor());
    let y0 = clamp_b(((f64::min(ay, by) - pad - idx.min_lat) * idx.inv_step_lat).floor());
    let y1 = clamp_b(((f64::max(ay, by) + pad - idx.min_lat) * idx.inv_step_lat).floor());
    for by_cell in y0..=y1 {
        let row = by_cell * size;
        for bx_cell in x0..=x1 {
            let b = row + bx_cell;
            for k in idx.bucket_offsets[b] as usize..idx.bucket_offsets[b + 1] as usize {
                let ei = idx.bucket_edges[k] as usize;
                if segments_touch_or_cross_2d(ax, ay, bx, by, idx.edge_ax[ei], idx.edge_ay[ei], idx.edge_bx[ei], idx.edge_by[ei]) {
                    return true;
                }
            }
        }
    }
    false
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct DrawnCoastPoint {
    pub pt: Point2D,
    pub outward_normal: Point2D,
    pub dist_deg: f64,
}

/// Tells the map frame's own edges (which landmass rings clipped at the bounds run along) from
/// real coast.
struct MapFrame<'a> {
    bounds: &'a GeoBounds,
    eps_bound_lon: f64,
    eps_bound_lat: f64,
}

impl MapFrame<'_> {
    fn is_map_frame_edge(&self, ax: f64, ay: f64, ex: f64, ey: f64) -> bool {
        let (bounds, eps_bound_lon, eps_bound_lat) = (self.bounds, self.eps_bound_lon, self.eps_bound_lat);
        ((ax - bounds.min_lon).abs() <= eps_bound_lon && (ex - bounds.min_lon).abs() <= eps_bound_lon)
            || ((ax - bounds.max_lon).abs() <= eps_bound_lon && (ex - bounds.max_lon).abs() <= eps_bound_lon)
            || ((ay - bounds.min_lat).abs() <= eps_bound_lat && (ey - bounds.min_lat).abs() <= eps_bound_lat)
            || ((ay - bounds.max_lat).abs() <= eps_bound_lat && (ey - bounds.max_lat).abs() <= eps_bound_lat)
    }
}

/// The nearest point found so far on a coast edge, with the squared distance (degrees) to it.
struct NearestCoastEdge {
    d2: f64,
    cx: f64,
    cy: f64,
    /// -1 until an edge is found.
    edge_idx: i64,
}

impl NearestCoastEdge {
    /// Takes any coast edge of bucket `b` that passes nearer to (lon, lat) than the best so far.
    fn consider_bucket(&mut self, idx: &LandmassPolygonIndex, frame: &MapFrame, b: usize, lon: f64, lat: f64) {
        for k in idx.bucket_offsets[b] as usize..idx.bucket_offsets[b + 1] as usize {
            let ei = idx.bucket_edges[k] as usize;
            let ax = idx.edge_ax[ei];
            let ay = idx.edge_ay[ei];
            let ex = idx.edge_bx[ei];
            let ey = idx.edge_by[ei];
            if frame.is_map_frame_edge(ax, ay, ex, ey) {
                continue;
            }
            let dx = ex - ax;
            let dy = ey - ay;
            let l2 = dx * dx + dy * dy;
            let t = if l2 > 1e-18 { f64::max(0.0, f64::min(1.0, ((lon - ax) * dx + (lat - ay) * dy) / l2)) } else { 0.0 };
            let cx = ax + dx * t;
            let cy = ay + dy * t;
            let d2 = (lon - cx) * (lon - cx) + (lat - cy) * (lat - cy);
            if d2 < self.d2 {
                self.d2 = d2;
                self.cx = cx;
                self.cy = cy;
                self.edge_idx = ei as i64;
            }
        }
    }

    /// Searches the buckets ring by ring outward from (lon, lat) until no nearer edge can exist.
    fn search_rings(&mut self, idx: &LandmassPolygonIndex, frame: &MapFrame, lon: f64, lat: f64, max_radius_deg: f64) {
        let size = idx.size as i64;
        let bx = clamp_floor((lon - idx.min_lon) * idx.inv_step_lon, idx.size);
        let by = clamp_floor((lat - idx.min_lat) * idx.inv_step_lat, idx.size);
        let max_rings = f64::min(size as f64, (max_radius_deg / f64::max(1e-6, idx.step_deg)).ceil() + 2.0);
        let mut ring: i64 = 0;
        while (ring as f64) <= max_rings {
            for y in by - ring..=by + ring {
                if y < 0 || y >= size {
                    continue;
                }
                let edge_row = y == by - ring || y == by + ring;
                let mut x = bx - ring;
                while x <= bx + ring {
                    if x >= 0 && x < size {
                        self.consider_bucket(idx, frame, (y * size + x) as usize, lon, lat);
                    }
                    if ring == 0 {
                        break;
                    }
                    x += if edge_row { 1 } else { 2 * ring };
                }
            }
            let ruled_out = (ring - 1).max(0) as f64 * idx.step_deg;
            if self.edge_idx >= 0 && self.d2 <= ruled_out * ruled_out {
                break;
            }
            ring += 1;
        }
    }

    /// The unit normal of the found edge pointing away from the drawn landmass (toward
    /// (lon, lat) when the landmass side cannot be told).
    fn outward_normal(&self, idx: &LandmassPolygonIndex, lon: f64, lat: f64) -> Point2D {
        let (best_cx, best_cy) = (self.cx, self.cy);
        let bi = self.edge_idx as usize;
        let dx = idx.edge_bx[bi] - idx.edge_ax[bi];
        let dy = idx.edge_by[bi] - idx.edge_ay[bi];
        let len = {
            let h = crate::math::len2(dx, dy);
            if h != 0.0 && !h.is_nan() {
                h
            } else {
                1.0
            }
        };
        let mut nx = -dy / len;
        let mut ny = dx / len;
        let probe = 1.5e-4;
        let pos_in = is_inside_drawn_landmass(idx, best_cx + nx * probe, best_cy + ny * probe);
        let neg_in = is_inside_drawn_landmass(idx, best_cx - nx * probe, best_cy - ny * probe);
        if pos_in && !neg_in {
            nx = -nx;
            ny = -ny;
        } else if pos_in == neg_in && nx * (best_cx - lon) + ny * (best_cy - lat) < 0.0 {
            nx = -nx;
            ny = -ny;
        }
        [nx, ny]
    }
}

pub fn find_nearest_drawn_coast_point(
    idx: &LandmassPolygonIndex,
    lon: f64,
    lat: f64,
    max_radius_deg: f64,
    bounds: &GeoBounds,
) -> Option<DrawnCoastPoint> {
    if idx.empty {
        return None;
    }
    let frame = MapFrame {
        bounds,
        eps_bound_lon: f64::max(1e-5, (bounds.max_lon - bounds.min_lon) * 1e-4),
        eps_bound_lat: f64::max(1e-5, (bounds.max_lat - bounds.min_lat) * 1e-4),
    };
    let mut best = NearestCoastEdge { d2: max_radius_deg * max_radius_deg, cx: 0.0, cy: 0.0, edge_idx: -1 };
    best.search_rings(idx, &frame, lon, lat, max_radius_deg);
    if best.edge_idx < 0 {
        return None;
    }
    let outward_normal = best.outward_normal(idx, lon, lat);
    Some(DrawnCoastPoint { pt: [best.cx, best.cy], outward_normal, dist_deg: best.d2.sqrt() })
}

thread_local! {
    /// This thread's handle on the grid, keyed by the route spatial cache object that owns it.
    static OCEAN_CLEARANCE_CACHE: RefCell<Option<(Arc<RouteSpatialCache>, Arc<OceanClearance>)>> = const { RefCell::new(None) };
}

pub(crate) fn clear_ocean_clearance_tls() {
    OCEAN_CLEARANCE_CACHE.with(|c| *c.borrow_mut() = None);
}

/// The world's ocean clearance grid. It is built once per world and shared by every thread
/// through the route spatial cache; each thread keeps a handle so later calls take no lock.
pub fn ocean_clearance_of(state: &WorldState) -> Arc<OceanClearance> {
    let owner = get_route_spatial_cache(state);
    if let Some(had) = OCEAN_CLEARANCE_CACHE.with(|c| c.borrow().as_ref().filter(|(o, _)| Arc::ptr_eq(o, &owner)).map(|(_, v)| v.clone())) {
        return had;
    }
    let shared = owner.ocean_clearance.get_or_init(|| Arc::new(build_ocean_clearance(state))).clone();
    OCEAN_CLEARANCE_CACHE.with(|c| *c.borrow_mut() = Some((owner, shared.clone())));
    shared
}
