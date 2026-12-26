//! Collect passing routes for peri urban.

use super::belt_context::{PeriUrbanBelt, SECTORS};
use super::split_poly_across_segments::CorridorSeg;
use crate::core::{
    lon_lat_to_local_meters, CityStreetTier, LandRouteSurface, Route, RouteMedium, SettlementScaleBand,
    SettlementTerrainFeature,
};
use crate::gen::city::station_layout::on_station_footprint;
use crate::gen::rural_economy::resolve_agrarian_regime;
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

/// Road, rail and river segments that bound the fields, while they are being collected.
struct BoundingCorridors {
    corridor_segs: Vec<CorridorSeg>,
    road_segs: Vec<[f64; 4]>,
    river_segs: Vec<[f64; 4]>,
    rail_lines: Vec<Vec<[f64; 4]>>,
}

/// The lon/lat box around the settlement that regional routes are scanned in.
struct RouteScanWindow {
    min_lon: f64,
    max_lon: f64,
    min_lat: f64,
    max_lat: f64,
}

impl PeriUrbanBelt<'_, '_> {
    /// The settlement cell's climate and relief, and the agrarian regime they give.
    fn read_site_climate(&mut self) {
        let state = self.state;
        let settlement = self.settlement;
        let cell_id = settlement.cell_id as usize;
        self.climate.cell_id = cell_id;
        self.climate.temp_c = state.cells.temp_mean_c.get(cell_id).map_or(12.0, |v| *v as f64);
        self.climate.precip = state.cells.precip_mm.get(cell_id).map_or(700.0, |v| *v as f64);
        self.climate.flux = state.cells.runoff_flux.get(cell_id).map_or(0.0, |v| *v as f64);
        let max_apron_r = self.mean_urban_r + self.apron.base_depth * 1.45 + 220.0;
        self.climate.has_drawn_river = !self.river_segs.is_empty()
            && min_dist_to_segs(self.center[0], self.center[1], &self.river_segs) <= max_apron_r;
        self.climate.elev = state.cells.elevation_meters.get(cell_id).map_or(100.0, |v| *v as f64);
        self.climate.has_bluffs = settlement.physical_form.terrain_features.contains(&SettlementTerrainFeature::Bluffs);
        let approx_slope = if self.climate.has_bluffs {
            0.055
        } else if self.climate.elev > 900.0 {
            0.038
        } else {
            0.012
        };
        self.regime = resolve_agrarian_regime(
            self.style,
            self.biome,
            self.climate.temp_c,
            self.climate.precip,
            self.climate.has_drawn_river,
            approx_slope,
        );
    }

    /// Incoming roads as field-bounding corridors, and the city's own deflected rail lines.
    fn push_incoming_roads_and_rails(&self, cs: &mut BoundingCorridors) {
        let ctx = self.ctx;
        let BoundingCorridors { corridor_segs, road_segs, rail_lines, .. } = cs;
        for road in &ctx.incoming_roads {
            let clear = f64::max(8.0, road.width_m * 0.9 + 4.0);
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
    }

    /// The lon/lat box within `apron_scan_r` meters of the settlement.
    fn route_scan_window(&self, apron_scan_r: f64) -> RouteScanWindow {
        let settlement = self.settlement;
        let planet_r = self.state.meta.planet_radius_meters;
        let rad_to_deg_local = 180.0 / PI;
        let cos_lat_local = f64::max(0.05, f64::cos((settlement.lat * PI) / 180.0));
        let scan_pad_lat = (apron_scan_r / planet_r) * rad_to_deg_local;
        let scan_pad_lon = (apron_scan_r / (planet_r * cos_lat_local)) * rad_to_deg_local;
        RouteScanWindow {
            min_lon: settlement.lon - scan_pad_lon,
            max_lon: settlement.lon + scan_pad_lon,
            min_lat: settlement.lat - scan_pad_lat,
            max_lat: settlement.lat + scan_pad_lat,
        }
    }

    /// Projects the stretches of one regional land or rail route inside the scan window into local corridors.
    fn push_passing_route(
        &self,
        cs: &mut BoundingCorridors,
        rt: &Route,
        win: &RouteScanWindow,
        seen_incoming_route_ids: &FxHashSet<u32>,
    ) {
        let settlement = self.settlement;
        let mean_urban_r = self.mean_urban_r;
        let planet_r = self.state.meta.planet_radius_meters;
        let settlement_id = settlement.id as i64;
        let BoundingCorridors { corridor_segs, road_segs, rail_lines, .. } = cs;
        if rt.medium != RouteMedium::Land && rt.medium != RouteMedium::Rail {
            return;
        }
        // Skip routes already represented cleanly by deflectedRailCorridors when anchored on this city
        if rt.medium == RouteMedium::Rail
            && (rt.from_settlement_id as i64 == settlement_id || rt.to_settlement_id as i64 == settlement_id)
        {
            return;
        }
        let coords = &rt.coordinates;
        if coords.len() < 4 {
            return;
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
            if (lon0 < win.min_lon && lon1 < win.min_lon)
                || (lon0 > win.max_lon && lon1 > win.max_lon)
                || (lat0 < win.min_lat && lat1 < win.min_lat)
                || (lat0 > win.max_lat && lat1 > win.max_lat)
            {
                continue;
            }
            let p0 = lon_lat_to_local_meters(settlement.lon, settlement.lat, lon0, lat0, planet_r);
            let p1 = lon_lat_to_local_meters(settlement.lon, settlement.lat, lon1, lat1, planet_r);
            // Avoid duplicating inner incomingRoad segments that already sit inside clipBoundM
            if is_land
                && seen_incoming_route_ids.contains(&rt.id)
                && [p0[0].abs(), p0[1].abs(), p1[0].abs(), p1[1].abs()].iter().copied().fold(f64::NEG_INFINITY, f64::max) < mean_urban_r + 120.0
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

    /// Project ANY regional land/rail route in state.routes passing within the peri-urban apron
    fn push_passing_routes(&self, cs: &mut BoundingCorridors) {
        let apron_scan_r = f64::min(7600.0, self.mean_urban_r + self.apron.base_depth * 1.65 + 450.0);
        let seen_incoming_route_ids: FxHashSet<u32> = self.ctx.incoming_roads.iter().map(|r| r.route_id).collect();
        let win = self.route_scan_window(apron_scan_r);
        // collectPassingRoutes
        for rt in &self.state.routes {
            self.push_passing_route(cs, rt, &win, &seen_incoming_route_ids);
        }
    }

    /// Local river runs as corridors with their riparian clearance.
    fn push_river_corridors(&self, cs: &mut BoundingCorridors) {
        let BoundingCorridors { corridor_segs, river_segs, .. } = cs;
        for river in &self.ctx.local_river_runs {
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
    }

    /// Keep outer urban arterials, secondary bypasses, bridges, and rail spurs clear too
    fn push_outer_street_corridors(&self, cs: &mut BoundingCorridors) {
        let (ctx, center, mean_urban_r) = (self.ctx, self.center, self.mean_urban_r);
        let BoundingCorridors { corridor_segs, road_segs, rail_lines, .. } = cs;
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
                f64::max(7.5, st.width_m * 0.8 + 3.5)
            };
            let mut spur_segs: Vec<[f64; 4]> = Vec::new();
            for i in 0..st.pts.len().saturating_sub(1) {
                let a = st.pts[i];
                let b = st.pts[i + 1];
                // Only push outer-edge secondary/bridge/rail-spur segments into exterior corridors so inner streets don't bloat work
                if st.tier == CityStreetTier::Secondary {
                    let ra = crate::math::len2(a[0] - center[0], a[1] - center[1]);
                    let rb = crate::math::len2(b[0] - center[0], b[1] - center[1]);
                    if f64::max(ra, rb) < mean_urban_r * 0.85 {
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
    }

    /// Surveys site climate, urban perimeter radii, organic apron outline, and bounding corridors.
    pub fn survey_site_and_corridors(&mut self) {
        // 1. Measure both the built-up urban perimeter AND continuous outer wall circuit across 72 angular sectors
        let wall_segs = self.measure_urban_sector_radii();
        let mean_urban_r = self.mean_urban_r;
        // Undulating organic outer agrarian apron depth (wider around big cities, irregular silhouette)
        self.apron.ph1 = self.rng.range(0.0, PI * 2.0);
        self.apron.ph2 = self.rng.range(0.0, PI * 2.0);
        self.apron.ph3 = self.rng.range(0.0, PI * 2.0);
        let base_depth = match self.scale_band {
            SettlementScaleBand::Metropolis => f64::max(640.0, mean_urban_r * 0.82),
            SettlementScaleBand::City => f64::max(540.0, mean_urban_r * 0.88),
            SettlementScaleBand::Town => f64::max(440.0, mean_urban_r * 0.96),
            _ => f64::max(320.0, mean_urban_r * 1.15),
        };
        self.apron.base_depth = base_depth;
        // 2. Collect ALL road, rail, and river corridor segments that naturally bound fields
        let mut cs =
            BoundingCorridors { corridor_segs: Vec::new(), road_segs: Vec::new(), river_segs: Vec::new(), rail_lines: Vec::new() };
        self.push_incoming_roads_and_rails(&mut cs);
        self.push_passing_routes(&mut cs);
        self.push_river_corridors(&mut cs);
        self.push_outer_street_corridors(&mut cs);
        self.wall_segs = wall_segs;
        self.corridor_segs = cs.corridor_segs;
        self.road_segs = cs.road_segs;
        self.river_segs = cs.river_segs;
        self.rail_lines = cs.rail_lines;
        self.read_site_climate();
        // 3. Generate concentric jittered Voronoi seeds filling the entire organic apron
        self.cell_spacing = crate::math::clamp_nan_hi(base_depth / 3.15, 105.0, 230.0);
        self.ring_count = crate::math::clamp_nan_hi((base_depth / self.cell_spacing).round(), 2.0, 4.0);
        // Inner guard ring (inside the urban core) so inner field cells meet the town organically
        self.inner_guard_count = crate::math::clamp_nan_hi(
            ((2.0 * PI * mean_urban_r) / (self.cell_spacing * 0.85)).round(),
            16.0,
            40.0,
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
            + 0.20 * f64::sin(2.0 * ang + self.apron.ph1)
            + 0.13 * f64::cos(3.0 * ang + self.apron.ph2)
            + 0.08 * f64::sin(5.0 * ang + self.apron.ph3);
        f64::min(6800.0, self.inner_r_at(ang) + self.apron.base_depth * m)
    }
}

pub use super::haul_lanes::min_dist_to_segs;
