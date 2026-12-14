//! Shoreline crossing, forward-cone raycast, and nearest-shore queries on `WaterBoundaryIndex`.

use super::terrain_surface::{closest_point_on_segment, segment_intersection};
use super::water_boundary_index::{EdgeRef, WaterBoundaryIndex};
use crate::core::{Waterbody, WorldState};
use crate::gen::spline::Point2D;

impl WaterBoundaryIndex {
    /// Exact segment crossing against indexed rendered shoreline edges for `mouth_wid`.
    /// Returns `(t, shore_pt, ring_idx, seg_idx, waterward_normal)`.
    pub fn exact_segment_crossing(
        &self,
        state: &WorldState,
        p_in: Point2D,
        p_out: Point2D,
        mouth_wid: i32,
    ) -> Option<(f64, Point2D, usize, usize, [f64; 2])> {
        let grp = self.group_for(mouth_wid)?;
        let (x0, x1, y0, y1) = self.cell_range(p_in, p_out);
        let mut best: Option<(f64, Point2D, EdgeRef)> = None;
        for gy in y0..=y1 {
            for gx in x0..=x1 {
                for &e in &grp.buckets[gy * self.cols + gx] {
                    if let Some((t, pt)) = segment_intersection(p_in, p_out, e.a, e.b) {
                        if best.is_none_or(|(bt, _, _)| t < bt) {
                            best = Some((t, pt, e));
                        }
                    }
                }
            }
        }
        best.map(|(t, pt, e)| {
            let wn = self.waterward_normal(state, e.a, e.b, pt, mouth_wid);
            (t, pt, e.ring_idx, e.seg_idx, wn)
        })
    }

    /// Scans polyline `pts[start_idx..]` forward and returns the FIRST exact crossing of the
    /// rendered shoreline for `mouth_wid`: `(seg_idx, t, shore_pt, ring_idx, edge_idx, waterward_normal)`.
    pub fn find_first_shoreline_crossing(
        &self,
        state: &WorldState,
        pts: &[Point2D],
        start_idx: usize,
        mouth_wid: i32,
    ) -> Option<(usize, f64, Point2D, usize, usize, [f64; 2])> {
        if pts.len() < 2 {
            return None;
        }
        let s0 = start_idx.min(pts.len() - 2);
        for i in s0..pts.len() - 1 {
            if let Some((t, pt, ri, si, wn)) = self.exact_segment_crossing(state, pts[i], pts[i + 1], mouth_wid) {
                return Some((i, t, pt, ri, si, wn));
            }
        }
        None
    }

    /// Forward-cone raycast from `origin` along unit direction `dir` up to `max_dist_m`.
    /// First tries exact ray-segment intersection; falls back ONLY to shoreline points strictly inside
    /// the forward cone `dot(unit(cand - origin), dir) >= min_cos` (never 90°/backwards jumps!).
    pub fn raycast_shoreline(
        &self,
        state: &WorldState,
        origin: Point2D,
        dir: [f64; 2],
        max_dist_m: f64,
        min_cos: f64,
        mouth_wid: i32,
    ) -> Option<(Point2D, usize, usize, [f64; 2], f64)> {
        let m_lon = self.m_per_deg_lon(origin[1]);
        let end_pt = [
            origin[0] + dir[0] * max_dist_m / m_lon,
            origin[1] + dir[1] * max_dist_m / self.m_per_deg_lat,
        ];
        if let Some((t, pt, ri, si, wn)) = self.exact_segment_crossing(state, origin, end_pt, mouth_wid) {
            return Some((pt, ri, si, wn, t * max_dist_m));
        }
        let grp = self.group_for(mouth_wid)?;
        let d_lon = max_dist_m / m_lon;
        let d_lat = max_dist_m / self.m_per_deg_lat;
        let (x0, x1, y0, y1) = self.cell_range(
            [origin[0] - d_lon, origin[1] - d_lat],
            [origin[0] + d_lon, origin[1] + d_lat],
        );
        let mut best: Option<(f64, Point2D, EdgeRef)> = None;
        for gy in y0..=y1 {
            for gx in x0..=x1 {
                for &e in &grp.buckets[gy * self.cols + gx] {
                    let near = closest_point_on_segment(origin, e.a, e.b);
                    let vx = (near[0] - origin[0]) * m_lon;
                    let vy = (near[1] - origin[1]) * self.m_per_deg_lat;
                    let d = (vx * vx + vy * vy).sqrt();
                    if d < 1.0 || d > max_dist_m {
                        continue;
                    }
                    let cos_a = (vx * dir[0] + vy * dir[1]) / d;
                    if cos_a >= min_cos && best.is_none_or(|(bd, _, _)| d < bd) {
                        best = Some((d, near, e));
                    }
                }
            }
        }
        best.map(|(d, pt, e)| {
            let wn = self.waterward_normal(state, e.a, e.b, pt, mouth_wid);
            (pt, e.ring_idx, e.seg_idx, wn, d)
        })
    }

    /// Nearest point on the rendered ring for `mouth_wid` within `max_dist_m`, plus waterward normal.
    pub fn nearest_ring_point_and_normal(
        &self,
        state: &WorldState,
        p: Point2D,
        max_dist_m: f64,
        mouth_wid: i32,
    ) -> Option<(Point2D, usize, usize, [f64; 2], f64)> {
        let grp = self.group_for(mouth_wid)?;
        let m_lon = self.m_per_deg_lon(p[1]);
        let m_lat = self.m_per_deg_lat;
        let d_lon = max_dist_m / m_lon;
        let d_lat = max_dist_m / m_lat;
        let min_x = p[0] - d_lon;
        let max_x = p[0] + d_lon;
        let min_y = p[1] - d_lat;
        let max_y = p[1] + d_lat;
        let max_d2 = max_dist_m * max_dist_m;
        let (x0, x1, y0, y1) = self.cell_range([min_x, min_y], [max_x, max_y]);
        let mut best: Option<(f64, Point2D, EdgeRef)> = None;
        for gy in y0..=y1 {
            for gx in x0..=x1 {
                for &e in &grp.buckets[gy * self.cols + gx] {
                    if e.a[0].max(e.b[0]) < min_x
                        || e.a[0].min(e.b[0]) > max_x
                        || e.a[1].max(e.b[1]) < min_y
                        || e.a[1].min(e.b[1]) > max_y
                    {
                        continue;
                    }
                    let near = closest_point_on_segment(p, e.a, e.b);
                    let dx = (near[0] - p[0]) * m_lon;
                    let dy = (near[1] - p[1]) * m_lat;
                    let d2 = dx * dx + dy * dy;
                    if d2 <= max_d2 && best.is_none_or(|(bd2, _, _)| d2 < bd2) {
                        best = Some((d2, near, e));
                    }
                }
            }
        }
        best.map(|(d2, pt, e)| {
            let wn = self.waterward_normal(state, e.a, e.b, pt, mouth_wid);
            (pt, e.ring_idx, e.seg_idx, wn, d2.sqrt())
        })
    }

    /// Fast early-exit predicate: true iff ANY indexed shoreline edge for `mouth_wid` passes within
    /// `max_dist_m` of `p`. Uses AABB rejection + squared metric distance (0 `cos()`, 0 `sqrt()`).
    pub fn has_shoreline_within(&self, p: Point2D, max_dist_m: f64, mouth_wid: i32) -> bool {
        let Some(grp) = self.group_for(mouth_wid) else { return false };
        let m_lon = self.m_per_deg_lon(p[1]);
        let m_lat = self.m_per_deg_lat;
        let d_lon = max_dist_m / m_lon;
        let d_lat = max_dist_m / m_lat;
        let min_x = p[0] - d_lon;
        let max_x = p[0] + d_lon;
        let min_y = p[1] - d_lat;
        let max_y = p[1] + d_lat;
        let max_d2 = max_dist_m * max_dist_m;
        let (x0, x1, y0, y1) = self.cell_range([min_x, min_y], [max_x, max_y]);
        for gy in y0..=y1 {
            for gx in x0..=x1 {
                for &e in &grp.buckets[gy * self.cols + gx] {
                    if e.a[0].max(e.b[0]) < min_x
                        || e.a[0].min(e.b[0]) > max_x
                        || e.a[1].max(e.b[1]) < min_y
                        || e.a[1].min(e.b[1]) > max_y
                    {
                        continue;
                    }
                    let near = closest_point_on_segment(p, e.a, e.b);
                    let dx = (near[0] - p[0]) * m_lon;
                    let dy = (near[1] - p[1]) * m_lat;
                    if dx * dx + dy * dy <= max_d2 {
                        return true;
                    }
                }
            }
        }
        false
    }
}

/// Builds a 2-ring Voronoi coastal mask (`1` iff cell is ocean or within 2 graph hops of ocean).
/// Lets hot meander loops skip coastline distance queries on 90% of interior continental cells.
pub fn build_near_ocean_mask(state: &WorldState) -> Vec<u8> {
    let mesh = &state.mesh;
    let cells = &state.cells;
    let n = mesh.cell_count as usize;
    let mut mask = vec![0u8; n];
    let mut ring1 = Vec::new();
    for c in 0..n {
        if cells.waterbody_id[c] == 0 {
            mask[c] = 1;
            let s = mesh.cell_neighbor_offsets[c] as usize;
            let e = mesh.cell_neighbor_offsets[c + 1] as usize;
            for i in s..e {
                let nb = mesh.cell_neighbor_ids[i] as usize;
                if mask[nb] == 0 {
                    mask[nb] = 1;
                    ring1.push(nb);
                }
            }
        }
    }
    for c in ring1 {
        let s = mesh.cell_neighbor_offsets[c] as usize;
        let e = mesh.cell_neighbor_offsets[c + 1] as usize;
        for i in s..e {
            mask[mesh.cell_neighbor_ids[i] as usize] = 1;
        }
    }
    mask
}

/// Resolves `mouth_target` (`0 = ocean, 1 = freshwater-lake, 2 = saltwater-lake`) from `waterbodies`.
pub fn mouth_target_for_waterbody(waterbodies: &[Waterbody], wid: i32) -> u8 {
    if wid <= 0 {
        return 0;
    }
    match waterbodies.iter().find(|w| w.id as i32 == wid).map(|w| w.kind) {
        Some(crate::core::WaterbodyKind::SaltwaterLake) => 2,
        Some(crate::core::WaterbodyKind::FreshwaterLake) => 1,
        _ => 0,
    }
}
