//! Spatial water/river/envelope/elevation queries captured by `CitySiteContext`.

use super::bank_topology::BankMaskGrid;
use super::clip_world_ring_to_local_box::{point_in_banded_ring, point_in_ring_with_bbox, RingBands};
use super::get_world_water_index::{LocalRiverRun, MeterRingWithBbox};
use super::river_polygons::{box_near_local_river_polys, point_in_local_river_polys, LocalRiverWaterPoly};
use crate::gen::city::geom_helpers::{point_in_poly, Pt};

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
    pub(crate) bank_grid: Option<BankMaskGrid>,
    /// `sampleElevation`'s plane: `e0 + dEdx * x + dEdy * y`.
    pub(crate) e0: f64,
    pub(crate) d_edx: f64,
    pub(crate) d_edy: f64,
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
            if inside_count.is_multiple_of(2) {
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

    /// True if `(x, y)` lies inside river water (exact `water_polygons` + per-segment tapered
    /// `local_river_runs` for every segment NOT covered by a `water_polygon`).
    fn is_in_river_with_floor(&self, x: f64, y: f64, extra_margin_m: f64, min_half_w_m: f64) -> bool {
        if !self.local_river_polys.is_empty() {
            if point_in_local_river_polys(&self.local_river_polys, x, y, extra_margin_m) {
                return true;
            }
            for p in &self.local_river_polys {
                for (ii, isl) in p.islands.iter().enumerate() {
                    if p.island_habitable.get(ii).copied().unwrap_or(true) && point_in_ring_with_bbox(x, y, isl) {
                        return false;
                    }
                }
            }
        }
        for run in &self.local_river_runs {
            let max_hw = run.half_widths_m.iter().copied().fold(run.half_width_m, f64::max);
            let max_reach = max_hw.max(min_half_w_m) + extra_margin_m;
            let [b_min_x, b_min_y, b_max_x, b_max_y] = run.bbox;
            if x < b_min_x - max_reach || x > b_max_x + max_reach || y < b_min_y - max_reach || y > b_max_y + max_reach {
                continue;
            }
            for (si, w) in run.pts.windows(2).enumerate() {
                if run.seg_covered_by_poly.get(si).copied().unwrap_or(false) {
                    continue;
                }
                let a = w[0];
                let b = w[1];
                let hw0 = run.half_widths_m.get(si).copied().unwrap_or(run.half_width_m);
                let hw1 = run.half_widths_m.get(si + 1).copied().unwrap_or(hw0);
                let seg_max_r = hw0.max(hw1).max(min_half_w_m) + extra_margin_m;
                if (x < a[0] - seg_max_r && x < b[0] - seg_max_r)
                    || (x > a[0] + seg_max_r && x > b[0] + seg_max_r)
                    || (y < a[1] - seg_max_r && y < b[1] - seg_max_r)
                    || (y > a[1] + seg_max_r && y > b[1] + seg_max_r)
                {
                    continue;
                }
                let dx = b[0] - a[0];
                let dy = b[1] - a[1];
                let l2 = dx * dx + dy * dy;
                let t = if l2 > 1e-6 { (((x - a[0]) * dx + (y - a[1]) * dy) / l2).clamp(0.0, 1.0) } else { 0.0 };
                let px = a[0] + dx * t;
                let py = a[1] + dy * t;
                let reach = (hw0 + (hw1 - hw0) * t).max(min_half_w_m) + extra_margin_m;
                let d2 = (x - px) * (x - px) + (y - py) * (y - py);
                if d2 <= reach * reach {
                    return true;
                }
            }
        }
        false
    }

    pub fn is_in_river(&self, x: f64, y: f64, extra_margin_m: f64) -> bool {
        self.is_in_river_with_floor(x, y, extra_margin_m, 9.0)
    }

    /// Exact-width river test (no 9 m urban floor) for peri-urban riparian fields & stream clearance.
    pub fn is_in_river_exact(&self, x: f64, y: f64, extra_margin_m: f64) -> bool {
        self.is_in_river_with_floor(x, y, extra_margin_m, 3.0)
    }

    pub fn box_near_river(&self, min_x: f64, min_y: f64, max_x: f64, max_y: f64, extra_margin_m: f64) -> bool {
        if box_near_local_river_polys(&self.local_river_polys, min_x, min_y, max_x, max_y, extra_margin_m) {
            return true;
        }
        for run in &self.local_river_runs {
            let max_hw = run.half_widths_m.iter().copied().fold(run.half_width_m, f64::max);
            let reach = max_hw.max(9.0) + extra_margin_m;
            let [b_min_x, b_min_y, b_max_x, b_max_y] = run.bbox;
            if max_x >= b_min_x - reach && min_x <= b_max_x + reach && max_y >= b_min_y - reach && min_y <= b_max_y + reach {
                return true;
            }
        }
        false
    }

    pub fn mouth_blend_at(&self, x: f64, y: f64) -> f64 {
        let mut best_mb = 0.0f64;
        for p in &self.local_river_polys {
            if p.max_mouth_blend > best_mb && point_in_ring_with_bbox(x, y, &p.outer) {
                best_mb = p.max_mouth_blend;
            }
        }
        let mut best_d2 = (140.0f64).powi(2);
        for run in &self.local_river_runs {
            for (i, &pt) in run.pts.iter().enumerate() {
                let d2 = (x - pt[0]).powi(2) + (y - pt[1]).powi(2);
                if d2 < best_d2 {
                    best_d2 = d2;
                    let mb = run.mouth_blends.get(i).copied().unwrap_or(0.0);
                    best_mb = best_mb.max(mb);
                }
            }
        }
        best_mb
    }

    pub fn near_ocean_coast(&self, x: f64, y: f64, radius_m: f64) -> bool {
        if self.full_box_dry_land {
            return false;
        }
        if self.is_in_ocean_or_lake(x, y) {
            return true;
        }
        for k in 0..8 {
            let ang = (k as f64) * std::f64::consts::TAU / 8.0;
            if self.is_in_ocean_or_lake(x + ang.cos() * radius_m, y + ang.sin() * radius_m) {
                return true;
            }
        }
        false
    }

    #[inline]
    pub fn is_on_allowed_bank(&self, x: f64, y: f64) -> bool {
        self.bank_grid.as_ref().is_none_or(|g| g.is_on_allowed_bank(x, y))
    }

    #[inline]
    pub fn same_bank_as_center(&self, x: f64, y: f64) -> bool {
        self.bank_grid.as_ref().is_none_or(|g| g.same_component_as_center(x, y))
    }

    #[inline]
    pub fn is_single_bank_estuary(&self) -> bool {
        self.bank_grid.as_ref().is_some_and(|g| g.single_bank_estuary)
    }

    #[inline]
    pub fn is_in_water(&self, x: f64, y: f64, extra_margin_m: f64) -> bool {
        self.is_in_ocean_or_lake(x, y) || self.is_in_river(x, y, extra_margin_m)
    }

    #[inline]
    pub fn is_dry(&self, x: f64, y: f64, extra_margin_m: f64) -> bool {
        !self.is_in_water(x, y, extra_margin_m)
    }

    pub fn is_inside_envelope(&self, x: f64, y: f64) -> bool {
        if !self.is_on_allowed_bank(x, y) {
            return false;
        }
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

    #[inline]
    pub fn sample_elevation(&self, x: f64, y: f64) -> f64 {
        self.e0 + self.d_edx * x + self.d_edy * y
    }
}
