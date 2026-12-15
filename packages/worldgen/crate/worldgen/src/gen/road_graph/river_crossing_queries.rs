//! Point/segment hydrography query methods (`bbox_has_hydro`, `segment_crosses_river`,
//! `query_river_water`) on `RiverCrossingIndex`.

use super::river_crossing_edge::{dist_point_to_seg_sq_and_proj_m, dist_point_to_seg_sq_m, dist_seg_to_seg_sq_m};
use super::river_crossing_index::{IndexedSeg, RiverCrossingIndex, RiverWaterHit, GRID_RES};
use crate::gen::det_math::det_cos;
use crate::gen::spline::Point2D;

const DEG_TO_RAD: f64 = std::f64::consts::PI / 180.0;

impl RiverCrossingIndex {
    /// Fast O(1)-grid early-exit check: true iff ANY grid bucket overlapping segment `(p0, p1)`
    /// padded by `pad_m + 120 m` contains at least one river segment or water polygon.
    #[inline]
    pub fn bbox_has_hydro(&self, p0: Point2D, p1: Point2D, pad_m: f64) -> bool {
        let mid_lat = (p0[1] + p1[1]) * 0.5;
        let cos_lat = det_cos(mid_lat * DEG_TO_RAD).max(0.15);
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

    /// Exact fast segment-vs-river-water test: collects overlapping segment/polygon candidates once
    /// from the `512×512` CSR grid, uses analytic segment-to-segment distance as a lossless
    /// early-reject filter, and runs exact `1..steps` probing only on the hitting subset.
    pub fn segment_crosses_river(&self, p0: Point2D, p1: Point2D, min_width_m: f64) -> bool {
        let mid_lat = (p0[1] + p1[1]) * 0.5;
        let cos_lat = det_cos(mid_lat * DEG_TO_RAD).max(0.15);
        let m_lat = self.m_per_deg_lat;
        let m_lon = m_lat * cos_lat;
        let d_lat = 12.0 / m_lat;
        let d_lon = d_lat / cos_lat;
        let q0 = p0[0].min(p1[0]) - d_lon;
        let q1 = p0[1].min(p1[1]) - d_lat;
        let q2 = p0[0].max(p1[0]) + d_lon;
        let q3 = p0[1].max(p1[1]) + d_lat;
        let gx0 = ((q0 - self.min_lon) * self.inv_dx).floor().clamp(0.0, (GRID_RES - 1) as f64) as usize;
        let gx1 = ((q2 - self.min_lon) * self.inv_dx).floor().clamp(0.0, (GRID_RES - 1) as f64) as usize;
        let gy0 = ((q1 - self.min_lat) * self.inv_dy).floor().clamp(0.0, (GRID_RES - 1) as f64) as usize;
        let gy1 = ((q3 - self.min_lat) * self.inv_dy).floor().clamp(0.0, (GRID_RES - 1) as f64) as usize;

        let mut cand_segs: Vec<u32> = Vec::new();
        let mut cand_polys: Vec<u32> = Vec::new();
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
        if cand_segs.is_empty() && cand_polys.is_empty() {
            return false;
        }
        cand_segs.sort_unstable();
        cand_segs.dedup();
        if cand_polys.is_empty() {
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
                let p_m_lon = m_lat * det_cos(py * DEG_TO_RAD).max(0.15);
                for &si in &cand_segs {
                    let seg = &self.segs[si as usize];
                    let half_w = seg.width_m * 0.5;
                    if dist_point_to_seg_sq_m(px, py, seg.a, seg.b, p_m_lon, m_lat) <= half_w * half_w {
                        return true;
                    }
                }
            }
            return false;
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
            let p_m_lon = m_lat * det_cos(py * DEG_TO_RAD).max(0.15);
            let mut in_dry_island_of: Option<u32> = None;
            for &pi in &cand_polys {
                let p = &self.polys[pi as usize];
                if p.outer.contains(px, py) {
                    if p.islands.iter().any(|isl| isl.contains(px, py)) {
                        in_dry_island_of = Some(p.river_id);
                    } else {
                        return true;
                    }
                }
            }
            for &si in &cand_segs {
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
        }
        false
    }

    /// Queries whether `(lon, lat)` lies inside a river `water_polygon` (outside dry island holes)
    /// or within a river/channel width tube (`half_w + margin_m`, minimum width `min_width_m`).
    pub fn query_river_water(&self, lon: f64, lat: f64, margin_m: f64, min_width_m: f64) -> Option<RiverWaterHit> {
        let gx_c = ((lon - self.min_lon) * self.inv_dx).floor().clamp(0.0, (GRID_RES - 1) as f64) as usize;
        let gy_c = ((lat - self.min_lat) * self.inv_dy).floor().clamp(0.0, (GRID_RES - 1) as f64) as usize;
        let ci = gy_c * GRID_RES + gx_c;

        if margin_m <= 35.0 && self.has_hydro_cell[ci] == 0 {
            return None;
        }

        let mut poly_river_id: Option<u32> = None;
        let mut in_dry_island_of: Option<u32> = None;
        for &pi in self.poly_bucket(ci) {
            let p = &self.polys[pi as usize];
            if !p.outer.contains(lon, lat) {
                continue;
            }
            let in_isl = p.islands.iter().any(|isl| isl.contains(lon, lat));
            if in_isl {
                in_dry_island_of = Some(p.river_id);
            } else {
                poly_river_id = Some(p.river_id);
                break;
            }
        }

        if margin_m <= 35.0 && poly_river_id.is_none() && self.seg_bucket(ci).is_empty() {
            return None;
        }

        let cos_lat = det_cos(lat * DEG_TO_RAD).max(0.15);
        let m_lon = self.m_per_deg_lat * cos_lat;
        let m_lat = self.m_per_deg_lat;

        let (gx0, gx1, gy0, gy1) = if margin_m <= 35.0 && poly_river_id.is_none() {
            (gx_c, gx_c, gy_c, gy_c)
        } else {
            let pad_m = margin_m.max(0.0) + 120.0;
            let d_lat = pad_m / m_lat;
            let d_lon = pad_m / m_lon;
            (
                (((lon - d_lon) - self.min_lon) * self.inv_dx).floor().clamp(0.0, (GRID_RES - 1) as f64) as usize,
                (((lon + d_lon) - self.min_lon) * self.inv_dx).floor().clamp(0.0, (GRID_RES - 1) as f64) as usize,
                (((lat - d_lat) - self.min_lat) * self.inv_dy).floor().clamp(0.0, (GRID_RES - 1) as f64) as usize,
                (((lat + d_lat) - self.min_lat) * self.inv_dy).floor().clamp(0.0, (GRID_RES - 1) as f64) as usize,
            )
        };

        let mut best_seg: Option<(f64, &IndexedSeg, Point2D)> = None;
        let inv_m_lon = 1.0 / m_lon;
        let inv_m_lat = 1.0 / m_lat;
        for gy in gy0..=gy1 {
            let row = gy * GRID_RES;
            for gx in gx0..=gx1 {
                let bucket = self.seg_bucket(row + gx);
                if bucket.is_empty() {
                    continue;
                }
                for &si in bucket {
                    let seg = &self.segs[si as usize];
                    let hit_by_poly = poly_river_id == Some(seg.river_id);
                    if !hit_by_poly {
                        if seg.width_m < min_width_m || in_dry_island_of == Some(seg.river_id) {
                            continue;
                        }
                        let max_r = seg.width_m * 0.5 + margin_m;
                        if max_r < 0.0 {
                            continue;
                        }
                        let r_lat = max_r * inv_m_lat;
                        if lat < seg.bb[1] - r_lat || lat > seg.bb[3] + r_lat {
                            continue;
                        }
                        let r_lon = max_r * inv_m_lon;
                        if lon < seg.bb[0] - r_lon || lon > seg.bb[2] + r_lon {
                            continue;
                        }
                        let (d2, proj) = dist_point_to_seg_sq_and_proj_m(lon, lat, seg.a, seg.b, m_lon, m_lat);
                        if d2 <= max_r * max_r && best_seg.is_none_or(|(bd2, _, _)| d2 < bd2) {
                            best_seg = Some((d2, seg, proj));
                        }
                    } else {
                        let (d2, proj) = dist_point_to_seg_sq_and_proj_m(lon, lat, seg.a, seg.b, m_lon, m_lat);
                        if best_seg.is_none_or(|(bd2, _, _)| d2 < bd2) {
                            best_seg = Some((d2, seg, proj));
                        }
                    }
                }
            }
        }

        if let Some((d2, seg, proj)) = best_seg {
            let eff_w = if poly_river_id == Some(seg.river_id) {
                seg.width_m.max(d2.sqrt() * 2.1)
            } else {
                seg.width_m
            };
            return Some(RiverWaterHit {
                river_id: seg.river_id,
                width_m: eff_w,
                tangent: seg.tangent,
                axis_pt: proj,
            });
        }
        if let Some(rid) = poly_river_id {
            return Some(RiverWaterHit {
                river_id: rid,
                width_m: 180.0,
                tangent: [1.0, 0.0],
                axis_pt: [lon, lat],
            });
        }
        None
    }
}
