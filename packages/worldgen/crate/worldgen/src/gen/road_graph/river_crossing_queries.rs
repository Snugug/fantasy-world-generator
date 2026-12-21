//! Segment hydrography query methods (`bbox_has_hydro`, `segment_crosses_river`) on
//! `RiverCrossingIndex`.

use super::river_crossing_edge::{dist_point_to_seg_sq_m, dist_seg_to_seg_sq_m};
use super::river_crossing_index::{RiverCrossingIndex, GRID_RES};
use crate::gen::spline::Point2D;
use std::cell::RefCell;

const DEG_TO_RAD: f64 = std::f64::consts::PI / 180.0;

thread_local! {
    static SEG_CROSS_SCRATCH: RefCell<(Vec<u32>, Vec<u32>)> = const { RefCell::new((Vec::new(), Vec::new())) };
}

impl RiverCrossingIndex {
    /// Fast O(1)-grid early-exit check: true iff ANY grid bucket overlapping segment `(p0, p1)`
    /// padded by `pad_m + 120 m` contains at least one river segment or water polygon.
    #[inline]
    pub fn bbox_has_hydro(&self, p0: Point2D, p1: Point2D, pad_m: f64) -> bool {
        let mid_lat = (p0[1] + p1[1]) * 0.5;
        let cos_lat = f64::cos(mid_lat * DEG_TO_RAD).max(0.15);
        let pad_eff = pad_m.max(0.0) + 120.0;
        let d_lat = pad_eff / self.m_per_deg_lat;
        let d_lon = pad_eff / (self.m_per_deg_lat * cos_lat);
        let gx0 = (((p0[0].min(p1[0]) - d_lon) - self.min_lon) * self.inv_dx)
            .floor()
            .clamp(0.0, (GRID_RES - 1) as f64) as usize;
        let gx1 = (((p0[0].max(p1[0]) + d_lon) - self.min_lon) * self.inv_dx)
            .floor()
            .clamp(0.0, (GRID_RES - 1) as f64) as usize;
        let gy0 = (((p0[1].min(p1[1]) - d_lat) - self.min_lat) * self.inv_dy)
            .floor()
            .clamp(0.0, (GRID_RES - 1) as f64) as usize;
        let gy1 = (((p0[1].max(p1[1]) + d_lat) - self.min_lat) * self.inv_dy)
            .floor()
            .clamp(0.0, (GRID_RES - 1) as f64) as usize;
        for gy in gy0..=gy1 {
            let row = gy * GRID_RES;
            for gx in gx0..=gx1 {
                if self.has_hydro_cell[row + gx] != 0 {
                    return true;
                }
            }
        }
        false
    }

    /// Collects the river segments (`width >= min_width_m`) and water polygons whose boxes
    /// overlap the box `q = [min lon, min lat, max lon, max lat]`, from the grid cells under it.
    fn collect_candidates_in_box(&self, q: [f64; 4], min_width_m: f64, cand_segs: &mut Vec<u32>, cand_polys: &mut Vec<u32>) {
        let [q0, q1, q2, q3] = q;
        let gx0 = ((q0 - self.min_lon) * self.inv_dx).floor().clamp(0.0, (GRID_RES - 1) as f64) as usize;
        let gx1 = ((q2 - self.min_lon) * self.inv_dx).floor().clamp(0.0, (GRID_RES - 1) as f64) as usize;
        let gy0 = ((q1 - self.min_lat) * self.inv_dy).floor().clamp(0.0, (GRID_RES - 1) as f64) as usize;
        let gy1 = ((q3 - self.min_lat) * self.inv_dy).floor().clamp(0.0, (GRID_RES - 1) as f64) as usize;
        for gy in gy0..=gy1 {
            let row = gy * GRID_RES;
            for gx in gx0..=gx1 {
                let ci = row + gx;
                if self.has_hydro_cell[ci] == 0 {
                    continue;
                }
                for &si in self.seg_bucket(ci) {
                    let s = &self.segs[si as usize];
                    if s.width_m >= min_width_m
                        && s.bb[2] >= q0
                        && s.bb[0] <= q2
                        && s.bb[3] >= q1
                        && s.bb[1] <= q3
                    {
                        cand_segs.push(si);
                    }
                }
                for &pi in self.poly_bucket(ci) {
                    let bb = self.polys[pi as usize].outer.bb;
                    if bb[2] >= q0 && bb[0] <= q2 && bb[3] >= q1 && bb[1] <= q3 {
                        cand_polys.push(pi);
                    }
                }
            }
        }
    }

    /// Whether a probe point along `(p0, p1)` lies within the width tube of one of `cand_segs`
    /// (the case with no water polygon near).
    fn probes_hit_segment_tubes(&self, p0: Point2D, p1: Point2D, m_lon: f64, cand_segs: &mut Vec<u32>) -> bool {
        let m_lat = self.m_per_deg_lat;
        // Lossless analytic reject: a point on [p0, p1] can only lie within `half_w` of `s`
        // if the full segment [p0, p1] lies within `half_w * 1.02` (latitude cos tolerance).
        cand_segs.retain(|&si| {
            let s = &self.segs[si as usize];
            let r = s.width_m * 0.51;
            dist_seg_to_seg_sq_m(p0, p1, s.a, s.b, m_lon, m_lat) <= r * r
        });
        if cand_segs.is_empty() {
            return false;
        }
        let dx = (p1[0] - p0[0]) * m_lon;
        let dy = (p1[1] - p0[1]) * m_lat;
        let len_m = (dx * dx + dy * dy).sqrt();
        let steps = ((len_m / 12.0).ceil() as usize).clamp(3, 256);
        for s in 1..steps {
            let t = s as f64 / steps as f64;
            let px = p0[0] + (p1[0] - p0[0]) * t;
            let py = p0[1] + (p1[1] - p0[1]) * t;
            let p_m_lon = m_lat * f64::cos(py * DEG_TO_RAD).max(0.15);
            for &si in cand_segs.iter() {
                let seg = &self.segs[si as usize];
                let half_w = seg.width_m * 0.5;
                if dist_point_to_seg_sq_m(px, py, seg.a, seg.b, p_m_lon, m_lat) <= half_w * half_w {
                    return true;
                }
            }
        }
        false
    }

    /// Whether (px, py) is in the water of one of `cand_polys` (outside its dry islands) or
    /// within the width tube of one of `cand_segs` (unless on a dry island of that river).
    fn point_in_candidate_water(&self, px: f64, py: f64, cand_segs: &[u32], cand_polys: &[u32]) -> bool {
        let m_lat = self.m_per_deg_lat;
        let p_m_lon = m_lat * f64::cos(py * DEG_TO_RAD).max(0.15);
        let mut in_dry_island_of: Option<u32> = None;
        for &pi in cand_polys {
            let p = &self.polys[pi as usize];
            if p.outer.contains(px, py) {
                if p.islands.iter().any(|isl| isl.contains(px, py)) {
                    in_dry_island_of = Some(p.river_id);
                } else {
                    return true;
                }
            }
        }
        for &si in cand_segs {
            let seg = &self.segs[si as usize];
            if in_dry_island_of == Some(seg.river_id) {
                continue;
            }
            if px < seg.bb[0] || px > seg.bb[2] || py < seg.bb[1] || py > seg.bb[3] {
                continue;
            }
            let half_w = seg.width_m * 0.5;
            if dist_point_to_seg_sq_m(px, py, seg.a, seg.b, p_m_lon, m_lat) <= half_w * half_w {
                return true;
            }
        }
        false
    }

    /// Exact fast segment-vs-river-water test: collects overlapping segment/polygon candidates once
    /// from the `512×512` CSR grid, uses analytic segment-to-segment distance as a lossless
    /// early-reject filter, and runs exact `1..steps` probing only on the hitting subset.
    pub fn segment_crosses_river(&self, p0: Point2D, p1: Point2D, min_width_m: f64) -> bool {
        let mid_lat = (p0[1] + p1[1]) * 0.5;
        let cos_lat = f64::cos(mid_lat * DEG_TO_RAD).max(0.15);
        let m_lat = self.m_per_deg_lat;
        let m_lon = m_lat * cos_lat;
        let d_lat = 12.0 / m_lat;
        let d_lon = d_lat / cos_lat;
        let q0 = p0[0].min(p1[0]) - d_lon;
        let q1 = p0[1].min(p1[1]) - d_lat;
        let q2 = p0[0].max(p1[0]) + d_lon;
        let q3 = p0[1].max(p1[1]) + d_lat;

        SEG_CROSS_SCRATCH.with(|cell| {
            let mut scratch = cell.borrow_mut();
            let (cand_segs, cand_polys) = &mut *scratch;
            cand_segs.clear();
            cand_polys.clear();
            self.collect_candidates_in_box([q0, q1, q2, q3], min_width_m, cand_segs, cand_polys);
            if cand_segs.is_empty() && cand_polys.is_empty() {
                return false;
            }
            cand_segs.sort_unstable();
            cand_segs.dedup();
            if cand_polys.is_empty() {
                return self.probes_hit_segment_tubes(p0, p1, m_lon, cand_segs);
            }
            cand_polys.sort_unstable();
            cand_polys.dedup();
            let dx = (p1[0] - p0[0]) * m_lon;
            let dy = (p1[1] - p0[1]) * m_lat;
            let len_m = (dx * dx + dy * dy).sqrt();
            let steps = ((len_m / 12.0).ceil() as usize).clamp(3, 256);
            for s in 1..steps {
                let t = s as f64 / steps as f64;
                let px = p0[0] + (p1[0] - p0[0]) * t;
                let py = p0[1] + (p1[1] - p0[1]) * t;
                if self.point_in_candidate_water(px, py, cand_segs, cand_polys) {
                    return true;
                }
            }
            false
        })
    }
}
