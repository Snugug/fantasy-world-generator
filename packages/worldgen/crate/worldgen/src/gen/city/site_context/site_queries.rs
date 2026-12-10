//! Spatial water/river/envelope/elevation queries captured by `CitySiteContext`.

use super::clip_world_ring_to_local_box::{point_in_banded_ring, point_in_ring_with_bbox, RingBands};
use super::get_world_water_index::{LocalRiverRun, MeterRingWithBbox};
use super::river_polygons::{box_near_local_river_polys, point_in_local_river_polys, LocalRiverWaterPoly};
use crate::gen::city::geom_helpers::{dist_point_to_segment_sq, point_in_poly, Pt};

/// What the site context's water/envelope/elevation closures capture.
#[derive(Clone, Debug, Default)]
pub struct SiteQueries {
    pub(crate) full_box_dry_land: bool,
    pub(crate) has_landmass_polys: bool,
    pub(crate) landmass_rings: Vec<MeterRingWithBbox>,
    pub(crate) lake_rings: Vec<MeterRingWithBbox>,
    pub(crate) landmass_bands: Vec<Option<RingBands>>,
    pub(crate) lake_bands: Vec<Option<RingBands>>,
    pub(crate) local_river_runs: Vec<LocalRiverRun>,
    pub(crate) local_river_polys: Vec<LocalRiverWaterPoly>,
    /// `sampleElevation`'s plane: `e0 + dEdx * x + dEdy * y`.
    pub(crate) e0: f64,
    pub(crate) d_edx: f64,
    pub(crate) d_edy: f64,
    /// `isInsideEnvelope` (citySiteContextPushGateEntry): the final envelope, its box, `center` and
    /// the inscribed-circle fast path.
    pub(crate) envelope: Vec<Pt>,
    pub(crate) env_min_x: f64,
    pub(crate) env_min_y: f64,
    pub(crate) env_max_x: f64,
    pub(crate) env_max_y: f64,
    pub(crate) center: Pt,
    pub(crate) env_safe_r_sq: f64,
}

#[inline]
fn in_ring(x: f64, y: f64, item: &MeterRingWithBbox, bands: &Option<RingBands>) -> bool {
    match bands {
        Some(b) => point_in_banded_ring(x, y, item, b),
        None => point_in_ring_with_bbox(x, y, item),
    }
}

impl SiteQueries {
    pub fn is_in_ocean_or_lake(&self, x: f64, y: f64) -> bool {
        if self.full_box_dry_land {
            return false;
        }
        if self.has_landmass_polys {
            let mut inside_count = 0u32;
            for i in 0..self.landmass_rings.len() {
                if in_ring(x, y, &self.landmass_rings[i], &self.landmass_bands[i]) {
                    inside_count += 1;
                }
            }
            if inside_count % 2 == 0 {
                return true;
            }
        } else if self.sample_elevation(x, y) < 0.0 {
            return true;
        }
        for i in 0..self.lake_rings.len() {
            if in_ring(x, y, &self.lake_rings[i], &self.lake_bands[i]) {
                return true;
            }
        }
        false
    }

    pub fn is_in_river(&self, x: f64, y: f64, extra_margin_m: f64) -> bool {
        if !self.local_river_polys.is_empty() {
            if point_in_local_river_polys(&self.local_river_polys, x, y, extra_margin_m) {
                return true;
            }
            // If a point sits strictly inside a dry island hole of a river polygon, do not let
            // the underlying centerline tube override the dry island!
            for p in &self.local_river_polys {
                if p.islands.iter().any(|isl| point_in_ring_with_bbox(x, y, isl)) {
                    return false;
                }
            }
        }
        for run in &self.local_river_runs {
            // When exact `water_polygons` exist locally for this river, treat them as the geometric
            // source of truth so approximate centerline tubes never create phantom dry-land margins!
            if self.local_river_polys.iter().any(|p| p.river_id == run.river_id) {
                continue;
            }
            // Enforce a minimum 9 m urban stream half-width so headwater streams through cities
            // always clear building lots and receive clean street bridges instead of slicing through houses.
            let reach = run.half_width_m.max(9.0) + extra_margin_m;
            let [b_min_x, b_min_y, b_max_x, b_max_y] = run.bbox;
            if x < b_min_x - reach || x > b_max_x + reach || y < b_min_y - reach || y > b_max_y + reach {
                continue;
            }
            let reach_sq = reach * reach;
            for w in run.pts.windows(2) {
                let a = w[0];
                let b = w[1];
                if (x < a[0] - reach && x < b[0] - reach) || (x > a[0] + reach && x > b[0] + reach) {
                    continue;
                }
                if (y < a[1] - reach && y < b[1] - reach) || (y > a[1] + reach && y > b[1] + reach) {
                    continue;
                }
                if dist_point_to_segment_sq(x, y, a[0], a[1], b[0], b[1]) <= reach_sq {
                    return true;
                }
            }
        }
        false
    }

    /// Whether a box (local metres) comes within `extraMarginM` of any river's box: if not, no point in it is in a river.
    pub fn box_near_river(&self, min_x: f64, min_y: f64, max_x: f64, max_y: f64, extra_margin_m: f64) -> bool {
        if box_near_local_river_polys(&self.local_river_polys, min_x, min_y, max_x, max_y, extra_margin_m) {
            return true;
        }
        for run in &self.local_river_runs {
            // Enforce a minimum 9 m urban stream half-width so headwater streams through cities
            // always clear building lots and receive clean street bridges instead of slicing through houses.
            let reach = run.half_width_m.max(9.0) + extra_margin_m;
            let [b_min_x, b_min_y, b_max_x, b_max_y] = run.bbox;
            if max_x >= b_min_x - reach && min_x <= b_max_x + reach && max_y >= b_min_y - reach && min_y <= b_max_y + reach {
                return true;
            }
        }
        false
    }

    #[inline]
    pub fn is_in_water(&self, x: f64, y: f64, extra_margin_m: f64) -> bool {
        self.is_in_ocean_or_lake(x, y) || self.is_in_river(x, y, extra_margin_m)
    }

    #[inline]
    pub fn is_dry(&self, x: f64, y: f64, extra_margin_m: f64) -> bool {
        !self.is_in_water(x, y, extra_margin_m)
    }

    /// `isInsideEnvelope` (citySiteContextPushGateEntry).
    pub fn is_inside_envelope(&self, x: f64, y: f64) -> bool {
        let dx = x - self.center[0];
        let dy = y - self.center[1];
        if dx * dx + dy * dy <= self.env_safe_r_sq {
            return true;
        }
        x >= self.env_min_x
            && x <= self.env_max_x
            && y >= self.env_min_y
            && y <= self.env_max_y
            && point_in_poly(x, y, &self.envelope)
    }

    /// Finds the shortest perpendicular bank-to-bank crossing across a river near `mid` (local meters).
    /// Returns `Some((bank_a, bank_b, span_m))` oriented so `bank_a` is closer to `p_in` and `bank_b` to `p_out`.
    pub fn shortest_river_crossing(&self, p_in: Pt, p_out: Pt) -> Option<(Pt, Pt, f64)> {
        let mid: Pt = [(p_in[0] + p_out[0]) * 0.5, (p_in[1] + p_out[1]) * 0.5];
        if !self.is_in_river(mid[0], mid[1], 0.0) {
            return None;
        }
        // Sample 18 angles across [0, PI) up to 640 m to find the true shortest bank-to-bank
        // perpendicular span even across major lowland rivers (200..580 m, e.g. capital rivers).
        let mut best: Option<(Pt, Pt, f64)> = None;
        for step_a in 0..18 {
            let ang = (step_a as f64 / 18.0) * std::f64::consts::PI;
            let ux = ang.cos();
            let uy = ang.sin();
            let mut d_pos = None;
            let mut d_neg = None;
            for step in 1..=80 {
                let d = step as f64 * 8.0;
                if d_pos.is_none() {
                    let x = mid[0] + ux * d;
                    let y = mid[1] + uy * d;
                    if !self.is_in_river(x, y, 0.5) {
                        if self.is_in_ocean_or_lake(x, y) {
                            break;
                        }
                        d_pos = Some(d);
                    }
                }
                if d_neg.is_none() {
                    let x = mid[0] - ux * d;
                    let y = mid[1] - uy * d;
                    if !self.is_in_river(x, y, 0.5) {
                        if self.is_in_ocean_or_lake(x, y) {
                            break;
                        }
                        d_neg = Some(d);
                    }
                }
                if d_pos.is_some() && d_neg.is_some() {
                    break;
                }
            }
            if let (Some(dp), Some(dn)) = (d_pos, d_neg) {
                let span = dp + dn;
                if best.is_none_or(|(_, _, bs)| span < bs) {
                    let pa: Pt = [mid[0] + ux * dp, mid[1] + uy * dp];
                    let pb: Pt = [mid[0] - ux * dn, mid[1] - uy * dn];
                    let d_a_in = (pa[0] - p_in[0]).hypot(pa[1] - p_in[1]);
                    let d_b_in = (pb[0] - p_in[0]).hypot(pb[1] - p_in[1]);
                    if d_a_in <= d_b_in {
                        best = Some((pa, pb, span));
                    } else {
                        best = Some((pb, pa, span));
                    }
                }
            }
        }
        best
    }

    #[inline]
    pub fn sample_elevation(&self, x: f64, y: f64) -> f64 {
        self.e0 + self.d_edx * x + self.d_edy * y
    }
}
