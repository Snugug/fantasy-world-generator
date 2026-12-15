//! Port of packages/generator/src/city/peri-urban/collect-passing-routes.ts.

use super::build_peri_urban_belt_args::{PeriUrbanBelt, SECTORS};
use super::split_poly_across_segments::CorridorSeg;
use crate::core::{
    lon_lat_to_local_meters, CityStreetTier, LandRouteSurface, RouteMedium, SettlementScaleBand, SettlementTerrainFeature,
};
use crate::gen::city::station_layout::on_station_footprint;
use crate::gen::rural_economy::resolve_agrarian_regime;
use fmg_js::math;
use rustc_hash::FxHashSet;
use std::f64::consts::PI;

fn sample_sector(arr: &[f64; SECTORS], ang: f64) -> f64 {
    let mut a = ang % (PI * 2.0);
    if a < 0.0 {
        a += PI * 2.0;
    }
    let f = (a / (PI * 2.0)) * SECTORS as f64;
    let i0 = f.floor() as usize % SECTORS;
    let i1 = (i0 + 1) % SECTORS;
    let t = f - f.floor();
    arr[i0] * (1.0 - t) + arr[i1] * t
}

impl PeriUrbanBelt<'_, '_> {
    /// Part of `buildPeriUrbanBelt`: `cellId`, `tempC`, `precip`, `flux`, `elev`, `hasBluffs` and what goes with them.
    pub fn collect_passing_routes_part(&mut self) {
        let ctx = self.ctx;
        let state = self.state;
        let settlement = self.settlement;
        let center = self.center;
        let cell_id = settlement.cell_id as usize;
        self.cell_id = cell_id;
        self.temp_c = state.cells.temp_mean_c.get(cell_id).map_or(12.0, |v| *v as f64);
        self.precip = state.cells.precip_mm.get(cell_id).map_or(700.0, |v| *v as f64);
        self.flux = state.cells.runoff_flux.get(cell_id).map_or(0.0, |v| *v as f64);
        self.elev = state.cells.elevation_meters.get(cell_id).map_or(100.0, |v| *v as f64);
        self.has_bluffs = settlement.physical_form.terrain_features.contains(&SettlementTerrainFeature::Bluffs);
        let approx_slope = if self.has_bluffs {
            0.055
        } else if self.elev > 900.0 {
            0.038
        } else {
            0.012
        };
        self.regime = resolve_agrarian_regime(self.style, self.biome, self.precip, self.flux, approx_slope);
        // 1. Measure both the built-up urban perimeter AND continuous outer wall circuit across 72 angular sectors
        let wall_segs = self.measure_urban_sector_radii();
        let mean_urban_r = self.mean_urban_r;
        // Undulating organic outer agrarian apron depth (wider around big cities, irregular silhouette)
        self.ph1 = self.rng.range(0.0, PI * 2.0);
        self.ph2 = self.rng.range(0.0, PI * 2.0);
        self.ph3 = self.rng.range(0.0, PI * 2.0);
        let base_depth = match self.scale_band {
            SettlementScaleBand::Metropolis => fmg_js::max(640.0, mean_urban_r * 0.82),
            SettlementScaleBand::City => fmg_js::max(540.0, mean_urban_r * 0.88),
            SettlementScaleBand::Town => fmg_js::max(440.0, mean_urban_r * 0.96),
            _ => fmg_js::max(320.0, mean_urban_r * 1.15),
        };
        self.base_depth = base_depth;
        // 2. Collect ALL road, rail, and river corridor segments that naturally bound fields
        let mut corridor_segs: Vec<CorridorSeg> = Vec::new();
        let mut road_segs: Vec<[f64; 4]> = Vec::new();
        let mut river_segs: Vec<[f64; 4]> = Vec::new();
        let mut rail_lines: Vec<Vec<[f64; 4]>> = Vec::new();
        for road in &ctx.incoming_roads {
            let clear = fmg_js::max(8.0, road.width_m * 0.9 + 4.0);
            for i in 0..road.pts.len().saturating_sub(1) {
                let a = road.pts[i];
                let b = road.pts[i + 1];
                corridor_segs.push([a[0], a[1], b[0], b[1], clear]);
                road_segs.push([a[0], a[1], b[0], b[1]]);
            }
        }
        for rail in &ctx.deflected_rail_corridors {
            let mut line_segs: Vec<[f64; 4]> = Vec::new();
            for i in 0..rail.len().saturating_sub(1) {
                let a = rail[i];
                let b = rail[i + 1];
                line_segs.push([a[0], a[1], b[0], b[1]]);
            }
            if !line_segs.is_empty() {
                rail_lines.push(line_segs);
            }
        }
        // Project ANY regional land/rail route in state.routes passing within the peri-urban apron
        let apron_scan_r = fmg_js::min(7600.0, mean_urban_r + base_depth * 1.65 + 450.0);
        let planet_r = state.meta.planet_radius_meters;
        let seen_incoming_route_ids: FxHashSet<u32> = ctx.incoming_roads.iter().map(|r| r.route_id).collect();
        let rad_to_deg_local = 180.0 / PI;
        let cos_lat_local = fmg_js::max(0.05, math::cos((settlement.lat * PI) / 180.0));
        let scan_pad_lat = (apron_scan_r / planet_r) * rad_to_deg_local;
        let scan_pad_lon = (apron_scan_r / (planet_r * cos_lat_local)) * rad_to_deg_local;
        let min_scan_lon = settlement.lon - scan_pad_lon;
        let max_scan_lon = settlement.lon + scan_pad_lon;
        let min_scan_lat = settlement.lat - scan_pad_lat;
        let max_scan_lat = settlement.lat + scan_pad_lat;
        // collectPassingRoutes
        let settlement_id = settlement.id as i64;
        for rt in &state.routes {
            if rt.medium != RouteMedium::Land && rt.medium != RouteMedium::Rail {
                continue;
            }
            // Skip routes already represented cleanly by deflectedRailCorridors when anchored on this city
            if rt.medium == RouteMedium::Rail
                && (rt.from_settlement_id as i64 == settlement_id || rt.to_settlement_id as i64 == settlement_id)
            {
                continue;
            }
            let coords = &rt.coordinates;
            if coords.len() < 4 {
                continue;
            }
            let is_land = rt.medium == RouteMedium::Land;
            let clear = if is_land {
                match rt.surface {
                    Some(LandRouteSurface::PavedRoad) => 15.0,
                    Some(LandRouteSurface::UnpavedRoad) => 11.0,
                    _ => 8.5,
                }
            } else {
                7.0
            };
            let mut extra_rail_segs: Vec<[f64; 4]> = Vec::new();
            let mut k = 0;
            while k + 3 < coords.len() {
                let lon0 = coords[k] as f64;
                let lat0 = coords[k + 1] as f64;
                let lon1 = coords[k + 2] as f64;
                let lat1 = coords[k + 3] as f64;
                k += 2;
                if (lon0 < min_scan_lon && lon1 < min_scan_lon)
                    || (lon0 > max_scan_lon && lon1 > max_scan_lon)
                    || (lat0 < min_scan_lat && lat1 < min_scan_lat)
                    || (lat0 > max_scan_lat && lat1 > max_scan_lat)
                {
                    continue;
                }
                let p0 = lon_lat_to_local_meters(settlement.lon, settlement.lat, lon0, lat0, planet_r);
                let p1 = lon_lat_to_local_meters(settlement.lon, settlement.lat, lon1, lat1, planet_r);
                // Avoid duplicating inner incomingRoad segments that already sit inside clipBoundM
                if is_land
                    && seen_incoming_route_ids.contains(&rt.id)
                    && fmg_js::max_n(&[p0[0].abs(), p0[1].abs(), p1[0].abs(), p1[1].abs()]) < mean_urban_r + 120.0
                {
                    continue;
                }
                if is_land {
                    corridor_segs.push([p0[0], p0[1], p1[0], p1[1], clear]);
                    road_segs.push([p0[0], p0[1], p1[0], p1[1]]);
                } else {
                    extra_rail_segs.push([p0[0], p0[1], p1[0], p1[1]]);
                }
            }
            if !extra_rail_segs.is_empty() {
                rail_lines.push(extra_rail_segs);
            }
        }
        for river in &ctx.local_river_runs {
            for i in 0..river.pts.len().saturating_sub(1) {
                let a = river.pts[i];
                let b = river.pts[i + 1];
                let hw0 = river.half_widths_m.get(i).copied().unwrap_or(river.half_width_m);
                let hw1 = river.half_widths_m.get(i + 1).copied().unwrap_or(hw0);
                // Unified riparian clearance: `split_clear >= dry_margin (4.5) + inset (2.5) + 3.0`
                // using real stream half-width (eliminating the ~200 m blank field trench!).
                let clear = hw0.max(hw1).max(3.0) + 10.5;
                corridor_segs.push([a[0], a[1], b[0], b[1], clear]);
                river_segs.push([a[0], a[1], b[0], b[1]]);
            }
        }
        // Keep outer urban arterials, secondary bypasses, bridges, and rail spurs clear too
        for st in &self.streets.raw_lines {
            if st.rail_crossing.is_some()
                || !matches!(
                    st.tier,
                    CityStreetTier::Arterial | CityStreetTier::Secondary | CityStreetTier::Bridge | CityStreetTier::RailSpur
                )
            {
                continue;
            }
            let clear = if st.tier == CityStreetTier::RailSpur {
                7.0
            } else {
                fmg_js::max(7.5, st.width_m * 0.8 + 3.5)
            };
            let mut spur_segs: Vec<[f64; 4]> = Vec::new();
            for i in 0..st.pts.len().saturating_sub(1) {
                let a = st.pts[i];
                let b = st.pts[i + 1];
                // Only push outer-edge secondary/bridge/rail-spur segments into exterior corridors so inner streets don't bloat work
                if st.tier == CityStreetTier::Secondary {
                    let ra = math::hypot2(a[0] - center[0], a[1] - center[1]);
                    let rb = math::hypot2(b[0] - center[0], b[1] - center[1]);
                    if fmg_js::max(ra, rb) < mean_urban_r * 0.85 {
                        continue;
                    }
                }
                if st.tier == CityStreetTier::RailSpur {
                    spur_segs.push([a[0], a[1], b[0], b[1]]);
                } else {
                    // Never let rail-station yard/forecourt roads split underlying farmland ground polygons (Rail-OFF continuity!).
                    let mx = (a[0] + b[0]) * 0.5;
                    let my = (a[1] + b[1]) * 0.5;
                    if on_station_footprint(ctx.station.as_ref(), mx, my, 24.0, false) {
                        continue;
                    }
                    corridor_segs.push([a[0], a[1], b[0], b[1], clear]);
                    road_segs.push([a[0], a[1], b[0], b[1]]);
                }
            }
            if !spur_segs.is_empty() {
                rail_lines.push(spur_segs);
            }
        }
        self.wall_segs = wall_segs;
        self.corridor_segs = corridor_segs;
        self.road_segs = road_segs;
        self.river_segs = river_segs;
        self.rail_lines = rail_lines;
        // 3. Generate concentric jittered Voronoi seeds filling the entire organic apron
        self.cell_spacing = fmg_js::max(105.0, fmg_js::min(230.0, base_depth / 3.15));
        self.ring_count = fmg_js::max(2.0, fmg_js::min(4.0, fmg_js::round(base_depth / self.cell_spacing)));
        // Inner guard ring (inside the urban core) so inner field cells meet the town organically
        self.inner_guard_count = fmg_js::max(
            16.0,
            fmg_js::min(40.0, fmg_js::round((2.0 * PI * mean_urban_r) / (self.cell_spacing * 0.85))),
        );
    }

    pub fn inner_r_at(&self, ang: f64) -> f64 {
        sample_sector(&self.smooth_inner_r, ang)
    }

    pub fn wall_r_at(&self, ang: f64) -> f64 {
        sample_sector(&self.smooth_wall_r, ang)
    }

    pub fn outer_r_at(&self, ang: f64) -> f64 {
        let m = 1.0
            + 0.20 * math::sin(2.0 * ang + self.ph1)
            + 0.13 * math::cos(3.0 * ang + self.ph2)
            + 0.08 * math::sin(5.0 * ang + self.ph3);
        fmg_js::min(6800.0, self.inner_r_at(ang) + self.base_depth * m)
    }
}

pub use super::haul_lanes::min_dist_to_segs;
