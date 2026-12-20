//! Point hydrography query (`query_river_water`) on `RiverCrossingIndex`.

use super::river_crossing_edge::dist_point_to_seg_sq_and_proj_m;
use super::river_crossing_index::{IndexedSeg, RiverCrossingIndex, RiverWaterHit, GRID_RES};
use crate::gen::spline::Point2D;

const DEG_TO_RAD: f64 = std::f64::consts::PI / 180.0;

/// A point being tested for river water, and the nearest river segment found for it so far.
struct WaterProbe<'a> {
    lon: f64,
    lat: f64,
    margin_m: f64,
    min_width_m: f64,
    m_lon: f64,
    m_lat: f64,
    inv_m_lon: f64,
    inv_m_lat: f64,
    /// The river whose water polygon holds the point.
    poly_river_id: Option<u32>,
    /// The river on one of whose dry islands the point stands.
    in_dry_island_of: Option<u32>,
    /// `(squared distance, segment, nearest point on it)`.
    best_seg: Option<(f64, &'a IndexedSeg, Point2D)>,
}

impl<'a> WaterProbe<'a> {
    /// Takes `seg` when it is nearer than the best so far and either belongs to the river whose
    /// polygon holds the point, or is wide enough and has the point within its width tube.
    fn consider(&mut self, seg: &'a IndexedSeg) {
        let (lon, lat, margin_m) = (self.lon, self.lat, self.margin_m);
        let (m_lon, m_lat) = (self.m_lon, self.m_lat);
        let hit_by_poly = self.poly_river_id == Some(seg.river_id);
        if !hit_by_poly {
            if seg.width_m < self.min_width_m || self.in_dry_island_of == Some(seg.river_id) {
                return;
            }
            let max_r = seg.width_m * 0.5 + margin_m;
            if max_r < 0.0 {
                return;
            }
            let r_lat = max_r * self.inv_m_lat;
            if lat < seg.bb[1] - r_lat || lat > seg.bb[3] + r_lat {
                return;
            }
            let r_lon = max_r * self.inv_m_lon;
            if lon < seg.bb[0] - r_lon || lon > seg.bb[2] + r_lon {
                return;
            }
            let (d2, proj) = dist_point_to_seg_sq_and_proj_m(lon, lat, seg.a, seg.b, m_lon, m_lat);
            if d2 <= max_r * max_r && self.best_seg.is_none_or(|(bd2, _, _)| d2 < bd2) {
                self.best_seg = Some((d2, seg, proj));
            }
        } else {
            let (d2, proj) = dist_point_to_seg_sq_and_proj_m(lon, lat, seg.a, seg.b, m_lon, m_lat);
            if self.best_seg.is_none_or(|(bd2, _, _)| d2 < bd2) {
                self.best_seg = Some((d2, seg, proj));
            }
        }
    }

    /// The grid cells `(gx0, gx1, gy0, gy1)` to search: the point's own cell `(gx_c, gy_c)` for
    /// a small margin outside any polygon, otherwise all within `margin + 120 m`.
    fn search_window(&self, idx: &RiverCrossingIndex, gx_c: usize, gy_c: usize) -> (usize, usize, usize, usize) {
        let (lon, lat, margin_m, m_lon, m_lat) = (self.lon, self.lat, self.margin_m, self.m_lon, self.m_lat);
        if margin_m <= 35.0 && self.poly_river_id.is_none() {
            (gx_c, gx_c, gy_c, gy_c)
        } else {
            let pad_m = margin_m.max(0.0) + 120.0;
            let d_lat = pad_m / m_lat;
            let d_lon = pad_m / m_lon;
            (
                (((lon - d_lon) - idx.min_lon) * idx.inv_dx).floor().clamp(0.0, (GRID_RES - 1) as f64) as usize,
                (((lon + d_lon) - idx.min_lon) * idx.inv_dx).floor().clamp(0.0, (GRID_RES - 1) as f64) as usize,
                (((lat - d_lat) - idx.min_lat) * idx.inv_dy).floor().clamp(0.0, (GRID_RES - 1) as f64) as usize,
                (((lat + d_lat) - idx.min_lat) * idx.inv_dy).floor().clamp(0.0, (GRID_RES - 1) as f64) as usize,
            )
        }
    }

    /// The water found for the point, if any.
    fn hit(&self) -> Option<RiverWaterHit> {
        if let Some((d2, seg, proj)) = self.best_seg {
            let eff_w = if self.poly_river_id == Some(seg.river_id) {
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
        if let Some(rid) = self.poly_river_id {
            return Some(RiverWaterHit {
                river_id: rid,
                width_m: 180.0,
                tangent: [1.0, 0.0],
                axis_pt: [self.lon, self.lat],
            });
        }
        None
    }
}

impl RiverCrossingIndex {
    /// Among the water polygons of grid cell `ci` holding `(lon, lat)`: the river of the first
    /// whose water the point is in, and the river of the last (before it) on whose dry island it
    /// stands.
    fn water_polygon_at(&self, ci: usize, lon: f64, lat: f64) -> (Option<u32>, Option<u32>) {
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
        (poly_river_id, in_dry_island_of)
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

        let (poly_river_id, in_dry_island_of) = self.water_polygon_at(ci, lon, lat);

        if margin_m <= 35.0 && poly_river_id.is_none() && self.seg_bucket(ci).is_empty() {
            return None;
        }

        let cos_lat = f64::cos(lat * DEG_TO_RAD).max(0.15);
        let m_lon = self.m_per_deg_lat * cos_lat;
        let m_lat = self.m_per_deg_lat;
        let mut probe = WaterProbe {
            lon,
            lat,
            margin_m,
            min_width_m,
            m_lon,
            m_lat,
            inv_m_lon: 1.0 / m_lon,
            inv_m_lat: 1.0 / m_lat,
            poly_river_id,
            in_dry_island_of,
            best_seg: None,
        };
        let (gx0, gx1, gy0, gy1) = probe.search_window(self, gx_c, gy_c);

        for gy in gy0..=gy1 {
            let row = gy * GRID_RES;
            for gx in gx0..=gx1 {
                let bucket = self.seg_bucket(row + gx);
                if bucket.is_empty() {
                    continue;
                }
                for &si in bucket {
                    probe.consider(&self.segs[si as usize]);
                }
            }
        }
        probe.hit()
    }
}
