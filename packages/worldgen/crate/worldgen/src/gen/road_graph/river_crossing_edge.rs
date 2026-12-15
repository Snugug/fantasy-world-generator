//! Waterfall proximity, Voronoi half-edge hydrography cost, and segment distance helpers for
//! `RiverCrossingIndex`.

use super::river_crossing_index::{EdgeHydroCost, RiverCrossingIndex};
use crate::core::WorldState;
use crate::gen::det_math::det_cos;
use crate::gen::spline::Point2D;

const DEG_TO_RAD: f64 = std::f64::consts::PI / 180.0;

impl RiverCrossingIndex {
    pub fn near_waterfall(&self, lon: f64, lat: f64, pad_m: f64) -> bool {
        if self.waterfalls.is_empty() {
            return false;
        }
        let cos_lat = det_cos(lat * DEG_TO_RAD).max(0.15);
        let m_lon = self.m_per_deg_lat * cos_lat;
        for wf in &self.waterfalls {
            let r_m = wf.excl_m + pad_m;
            let dy = (lat - wf.lat) * self.m_per_deg_lat;
            if dy.abs() > r_m {
                continue;
            }
            let dx = (lon - wf.lon) * m_lon;
            if dx * dx + dy * dy <= r_m * r_m {
                return true;
            }
        }
        false
    }

    /// Exact point-to-segment distance check against every waterfall exclusion disk.
    pub fn segment_near_waterfall(&self, p0: Point2D, p1: Point2D, pad_m: f64) -> bool {
        if self.waterfalls.is_empty() {
            return false;
        }
        let mid_lat = (p0[1] + p1[1]) * 0.5;
        let cos_lat = det_cos(mid_lat * DEG_TO_RAD).max(0.15);
        let m_lat = self.m_per_deg_lat;
        let m_lon = m_lat * cos_lat;
        let min_y = p0[1].min(p1[1]);
        let max_y = p0[1].max(p1[1]);
        let min_x = p0[0].min(p1[0]);
        let max_x = p0[0].max(p1[0]);
        for wf in &self.waterfalls {
            let r_m = wf.excl_m + pad_m;
            let r_lat = r_m / m_lat;
            if wf.lat < min_y - r_lat || wf.lat > max_y + r_lat {
                continue;
            }
            let r_lon = r_m / m_lon;
            if wf.lon < min_x - r_lon || wf.lon > max_x + r_lon {
                continue;
            }
            if dist_point_to_seg_sq_m(wf.lon, wf.lat, p0, p1, m_lon, m_lat) <= r_m * r_m {
                return true;
            }
        }
        false
    }

    /// Cached per-mesh-half-edge `edge_hydro_cost` (O(1) lock-free on repeat visits, `Sync`).
    #[inline]
    pub fn edge_hydro_cost_cached(&self, state: &WorldState, u: usize, v: usize, half_edge_idx: usize) -> EdgeHydroCost {
        let cache = self.half_edge_hydro.get_or_init(|| {
            (0..state.mesh.cell_neighbor_ids.len()).map(|_| std::sync::OnceLock::new()).collect()
        });
        if let Some(slot) = cache.get(half_edge_idx) {
            if let Some(&hit) = slot.get() {
                return hit;
            }
        }
        let val = self.edge_hydro_cost(state, u, v);
        if let Some(slot) = cache.get(half_edge_idx) {
            let _ = slot.set(val);
        }
        let offs = &state.mesh.cell_neighbor_offsets;
        if v + 1 < offs.len() {
            let s0 = offs[v] as usize;
            let s1 = offs[v + 1] as usize;
            for th in s0..s1 {
                if state.mesh.cell_neighbor_ids[th] as usize == u {
                    if let Some(slot) = cache.get(th) {
                        let _ = slot.set(val);
                    }
                    break;
                }
            }
        }
        val
    }

    /// Computes hydrographic crossing cost for Voronoi half-edge `(u, v)`.
    pub fn edge_hydro_cost(&self, state: &WorldState, u: usize, v: usize) -> EdgeHydroCost {
        let p0: Point2D = [state.mesh.cell_lon[u] as f64, state.mesh.cell_lat[u] as f64];
        let p1: Point2D = [state.mesh.cell_lon[v] as f64, state.mesh.cell_lat[v] as f64];
        if self.segment_near_waterfall(p0, p1, 0.0) {
            return EdgeHydroCost { near_waterfall: true, ..Default::default() };
        }
        if !self.seg_bbox_hits_hydro(p0, p1, 0.0, 14.0) {
            return EdgeHydroCost::default();
        }
        let cos_lat = det_cos((p0[1] + p1[1]) * 0.5 * DEG_TO_RAD).max(0.15);
        let dx = (p1[0] - p0[0]) * self.m_per_deg_lat * cos_lat;
        let dy = (p1[1] - p0[1]) * self.m_per_deg_lat;
        let len_m = (dx * dx + dy * dy).sqrt();
        let steps = ((len_m / 90.0).ceil() as usize).clamp(4, 36);
        let mut in_wet = false;
        let mut cur_max_w = 0.0f64;
        let mut cost = EdgeHydroCost::default();
        for s in 1..steps {
            let t = s as f64 / steps as f64;
            let x = p0[0] + (p1[0] - p0[0]) * t;
            let y = p0[1] + (p1[1] - p0[1]) * t;
            if let Some(hit) = self.query_river_water(x, y, 0.0, 14.0) {
                if !in_wet {
                    in_wet = true;
                    cur_max_w = hit.width_m;
                } else {
                    cur_max_w = cur_max_w.max(hit.width_m);
                }
            } else if in_wet {
                cost.channel_count += 1;
                cost.max_width_m = cost.max_width_m.max(cur_max_w);
                cost.total_width_m += cur_max_w;
                in_wet = false;
                cur_max_w = 0.0;
            }
        }
        if in_wet {
            cost.channel_count += 1;
            cost.max_width_m = cost.max_width_m.max(cur_max_w);
            cost.total_width_m += cur_max_w;
        }
        cost
    }
}

#[inline]
pub(super) fn dist_point_to_seg_sq_and_proj_m(
    lon: f64,
    lat: f64,
    a: Point2D,
    b: Point2D,
    m_lon: f64,
    m_lat: f64,
) -> (f64, Point2D) {
    let abx = (b[0] - a[0]) * m_lon;
    let aby = (b[1] - a[1]) * m_lat;
    let apx = (lon - a[0]) * m_lon;
    let apy = (lat - a[1]) * m_lat;
    let ab2 = abx * abx + aby * aby;
    let t = if ab2 > 1e-6 { ((apx * abx + apy * aby) / ab2).clamp(0.0, 1.0) } else { 0.0 };
    let px = a[0] + (b[0] - a[0]) * t;
    let py = a[1] + (b[1] - a[1]) * t;
    let dx = (lon - px) * m_lon;
    let dy = (lat - py) * m_lat;
    (dx * dx + dy * dy, [px, py])
}

#[inline]
pub(super) fn dist_point_to_seg_sq_m(lon: f64, lat: f64, a: Point2D, b: Point2D, m_lon: f64, m_lat: f64) -> f64 {
    dist_point_to_seg_sq_and_proj_m(lon, lat, a, b, m_lon, m_lat).0
}

#[inline]
pub(super) fn dist_seg_to_seg_sq_m(a: Point2D, b: Point2D, c: Point2D, d: Point2D, m_lon: f64, m_lat: f64) -> f64 {
    let ax = a[0] * m_lon;
    let ay = a[1] * m_lat;
    let bx = b[0] * m_lon;
    let by = b[1] * m_lat;
    let cx = c[0] * m_lon;
    let cy = c[1] * m_lat;
    let dx = d[0] * m_lon;
    let dy = d[1] * m_lat;
    let ux = bx - ax;
    let uy = by - ay;
    let vx = dx - cx;
    let vy = dy - cy;
    let cross = ux * vy - uy * vx;
    if cross.abs() > 1e-9 {
        let qpx = cx - ax;
        let qpy = cy - ay;
        let t = (qpx * vy - qpy * vx) / cross;
        let u = (qpx * uy - qpy * ux) / cross;
        if (0.0..=1.0).contains(&t) && (0.0..=1.0).contains(&u) {
            return 0.0;
        }
    }
    let d1 = dist_point_to_seg_sq_m(a[0], a[1], c, d, m_lon, m_lat);
    let d2 = dist_point_to_seg_sq_m(b[0], b[1], c, d, m_lon, m_lat);
    let d3 = dist_point_to_seg_sq_m(c[0], c[1], a, b, m_lon, m_lat);
    let d4 = dist_point_to_seg_sq_m(d[0], d[1], a, b, m_lon, m_lat);
    d1.min(d2).min(d3).min(d4)
}
