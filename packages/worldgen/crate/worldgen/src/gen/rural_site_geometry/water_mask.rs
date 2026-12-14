//! Exact rendered water mask (`landmass_polygons`, lakes, `LocalRiverWaterPoly`, and tapered
//! `LocalRiverRun`) plus road/rail corridor clearance queries for `RuralSiteGeometry`.

use super::fence_material_for_style::to_world;
use super::synthesize_rural_site_geometry_args::RuralSiteGeometry;
use crate::core::local_meters_to_lon_lat;
use crate::gen::city::cadastral_fields::polygon_stats;
use crate::gen::city::geom_helpers::{dist_point_to_segment_sq, Pt};
use crate::gen::city::site_context::river_polygons::point_in_local_river_polys;

pub fn point_in_lon_lat_ring(lon: f64, lat: f64, ring: &[[f64; 2]]) -> bool {
    let mut inside = false;
    let n = ring.len();
    let mut j = n - 1;
    for i in 0..n {
        let xi = ring[i][0];
        let yi = ring[i][1];
        let xj = ring[j][0];
        let yj = ring[j][1];
        if (yi > lat) != (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi {
            inside = !inside;
        }
        j = i;
    }
    inside
}

/// A local land/lake ring with its edges pre-filtered to a latitude band around the site.
pub struct LonLatRingIndex<'a> {
    pub ring: &'a [[f64; 2]],
    lo: f64,
    hi: f64,
    edges: Vec<[f64; 4]>,
}

impl<'a> LonLatRingIndex<'a> {
    pub fn new(ring: &'a [[f64; 2]], lo: f64, hi: f64) -> Self {
        let n = ring.len();
        let mut edges: Vec<[f64; 4]> = Vec::new();
        let mut j = n - 1;
        for i in 0..n {
            let yi = ring[i][1];
            let yj = ring[j][1];
            let drop = (yi > hi && yj > hi) || (yi <= lo && yj <= lo);
            if !drop {
                edges.push([ring[i][0], yi, ring[j][0], yj]);
            }
            j = i;
        }
        LonLatRingIndex { ring, lo, hi, edges }
    }

    #[inline]
    pub fn contains(&self, lon: f64, lat: f64) -> bool {
        if !(lat >= self.lo && lat <= self.hi) {
            return point_in_lon_lat_ring(lon, lat, self.ring);
        }
        let mut inside = false;
        for e in &self.edges {
            let (xi, yi, xj, yj) = (e[0], e[1], e[2], e[3]);
            if (yi > lat) != (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi {
                inside = !inside;
            }
        }
        inside
    }
}

impl<'a> RuralSiteGeometry<'a> {
    pub fn is_on_landmass(&self, x: f64, y: f64) -> bool {
        if self.local_land_rings.is_empty() && self.local_lake_rings.is_empty() {
            return true;
        }
        let [lon, lat] = local_meters_to_lon_lat(self.site.lon, self.site.lat, x, y, self.planet_r);
        if !self.local_land_rings.is_empty() {
            let mut on_land = false;
            for ring in &self.local_land_rings {
                if ring.contains(lon, lat) {
                    on_land = true;
                    break;
                }
            }
            if !on_land {
                return false;
            }
        }
        for ring in &self.local_lake_rings {
            if ring.contains(lon, lat) {
                return false;
            }
        }
        true
    }

    /// True if `(x, y)` lies inside any rendered river water polygon (excluding habitable islands)
    /// OR within any uncovered tapered river/channel centerline segment.
    pub fn is_in_local_river(&self, x: f64, y: f64, margin_m: f64) -> bool {
        if point_in_local_river_polys(&self.local_river_polys, x, y, margin_m) {
            return true;
        }
        for run in &self.local_river_runs {
            let max_r = run.half_width_m.max(24.0) + margin_m;
            if x < run.bbox[0] - max_r
                || x > run.bbox[2] + max_r
                || y < run.bbox[1] - max_r
                || y > run.bbox[3] + max_r
            {
                continue;
            }
            for i in 0..run.pts.len().saturating_sub(1) {
                if run.seg_covered_by_poly.get(i).copied().unwrap_or(false) {
                    continue;
                }
                let a = run.pts[i];
                let b = run.pts[i + 1];
                let hw0 = run.half_widths_m.get(i).copied().unwrap_or(run.half_width_m);
                let hw1 = run.half_widths_m.get(i + 1).copied().unwrap_or(run.half_width_m);
                let hw = hw0.max(hw1) + margin_m;
                if dist_point_to_segment_sq(x, y, a[0], a[1], b[0], b[1]) < hw * hw {
                    return true;
                }
            }
        }
        false
    }

    pub fn is_local_dry(&self, x: f64, y: f64) -> bool {
        self.is_on_landmass(x, y) && !self.is_in_local_river(x, y, 2.5)
    }

    /// `isPolyDry(poly, checkRivers = true)`.
    pub fn is_poly_dry(&self, poly: &[Pt], check_rivers: bool) -> bool {
        if poly.len() < 3 {
            return false;
        }
        let check = |x: f64, y: f64| if check_rivers { self.is_local_dry(x, y) } else { self.is_on_landmass(x, y) };
        let st = polygon_stats(poly);
        if !check(st.cx, st.cy) {
            return false;
        }
        let n = poly.len();
        for i in 0..n {
            let a = poly[i];
            let b = poly[(i + 1) % n];
            if !check(a[0], a[1]) || !check((a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5) {
                return false;
            }
        }
        true
    }

    /// True if `(x, y)` is clear of every passing trunk road/rail corridor in `site_corridors`.
    pub fn is_clear_of_road_corridors(&self, x: f64, y: f64, extra_m: f64) -> bool {
        for s in &self.site_road_corridors {
            let r = s[4] + extra_m;
            if dist_point_to_segment_sq(x, y, s[0], s[1], s[2], s[3]) < r * r {
                return false;
            }
        }
        true
    }

    pub fn is_poly_clear_of_road_corridors(&self, poly: &[Pt], extra_m: f64) -> bool {
        if self.site_road_corridors.is_empty() || poly.len() < 3 {
            return true;
        }
        let st = polygon_stats(poly);
        if !self.is_clear_of_road_corridors(st.cx, st.cy, extra_m) {
            return false;
        }
        let n = poly.len();
        for i in 0..n {
            let a = poly[i];
            let b = poly[(i + 1) % n];
            if !self.is_clear_of_road_corridors(a[0], a[1], extra_m)
                || !self.is_clear_of_road_corridors((a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5, extra_m)
            {
                return false;
            }
        }
        true
    }

    /// Probes along canonical waterward `+y` in local site coordinates at `lx = 0` to measure the
    /// exact distance from the site center to the rendered river bank / ocean shore / salt-lake shore.
    pub fn measure_water_bank_y(&self, max_scan_y: f64) -> Option<f64> {
        self.measure_water_bank_span_at_x(0.0, max_scan_y).map(|(enter_y, _)| enter_y)
    }

    /// Probes along waterward `+y` at an arbitrary local longitudinal station `lx`, returning
    /// `(bank_enter_y, bank_exit_y)` so curved outer-bend millraces always reach the real bank and
    /// narrow-stream millraces never overshoot onto the opposite dry bank.
    pub fn measure_water_bank_span_at_x(&self, lx: f64, max_scan_y: f64) -> Option<(f64, f64)> {
        let mut ly = 4.0;
        let mut enter_y: Option<f64> = None;
        while ly <= max_scan_y {
            let [wx, wy] = to_world(lx, ly, self.cos_a, self.sin_a);
            let wet = !self.is_on_landmass(wx, wy) || self.is_in_local_river(wx, wy, 0.0);
            if wet {
                if enter_y.is_none() {
                    enter_y = Some(ly);
                }
            } else if let Some(ey) = enter_y {
                return Some((ey, ly));
            }
            ly += 2.0;
        }
        enter_y.map(|ey| (ey, max_scan_y))
    }
}
