//! Port of packages/generator/src/city/peri-urban/collect-passing-routes.ts.

use super::build_peri_urban_belt_args::{PeriUrbanBelt, SECTORS};
use super::split_poly_across_segments::CorridorSeg;
use crate::core::{
    dequantize_city_meters, lon_lat_to_local_meters, CityStreetTier, InstitutionKind, LandRouteSurface, RouteMedium,
    SettlementScaleBand, SettlementTerrainFeature,
};
use crate::gen::city::geom_helpers::{dist_point_to_segment_sq, Pt};
use crate::gen::city::station_layout::on_station_footprint;
use crate::gen::rural_economy::resolve_agrarian_regime;
use fmg_js::math;
use rustc_hash::FxHashSet;
use std::f64::consts::PI;

fn record_radial_point(center: Pt, x: f64, y: f64, target: &mut [f64; SECTORS], max_r: f64) {
    let dx = x - center[0];
    let dy = y - center[1];
    let r = math::hypot2(dx, dy);
    if r >= max_r {
        return;
    }
    let mut a = math::atan2(dy, dx);
    if a < 0.0 {
        a += PI * 2.0;
    }
    let idx = ((a / (PI * 2.0)) * SECTORS as f64).floor() as usize % SECTORS;
    if r > target[idx] {
        target[idx] = r;
    }
}

fn scan_ring_into(center: Pt, buf: &[i16], target: &mut [f64; SECTORS], max_r: f64, densify: bool) {
    let n_pts = buf.len() >> 1;
    for i in 0..n_pts {
        let ax = dequantize_city_meters(buf[i * 2] as f64);
        let ay = dequantize_city_meters(buf[i * 2 + 1] as f64);
        record_radial_point(center, ax, ay, target, max_r);
        if densify && i + 1 < n_pts {
            let bx = dequantize_city_meters(buf[(i + 1) * 2] as f64);
            let by = dequantize_city_meters(buf[(i + 1) * 2 + 1] as f64);
            let seg_len = math::hypot2(bx - ax, by - ay);
            let steps = fmg_js::max(1.0, (seg_len / 10.0).ceil());
            let mut s = 1.0;
            while s < steps {
                let t = s / steps;
                record_radial_point(center, ax + (bx - ax) * t, ay + (by - ay) * t, target, max_r);
                s += 1.0;
            }
        }
    }
}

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
        let base_radius_m = self.base_radius_m;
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
        let mut built_sector_r = [base_radius_m * 0.52; SECTORS];
        let mut wall_sector_r = [0.0; SECTORS];
        let max_built_r = base_radius_m * 2.4;
        let max_wall_r = fmg_js::min(4800.0, base_radius_m * 4.5);
        for b in self.buildings {
            scan_ring_into(center, &b.ring, &mut built_sector_r, max_built_r, false);
        }
        for lm in self.landmarks {
            if matches!(lm.kind, InstitutionKind::Harbor | InstitutionKind::RailStation | InstitutionKind::Skyport) {
                continue;
            }
            for p in &lm.parts {
                scan_ring_into(center, &p.ring, &mut built_sector_r, max_built_r, false);
            }
        }
        let mut wall_segs: Vec<CorridorSeg> = Vec::new();
        for w in &self.walls_water.walls {
            scan_ring_into(center, &w.coords, &mut wall_sector_r, max_wall_r, true);
            let n_pts = w.coords.len() >> 1;
            let clear = fmg_js::max(6.5, w.thickness_meters + 4.0);
            for i in 0..n_pts.saturating_sub(1) {
                let ax = dequantize_city_meters(w.coords[i * 2] as f64);
                let ay = dequantize_city_meters(w.coords[i * 2 + 1] as f64);
                let bx = dequantize_city_meters(w.coords[(i + 1) * 2] as f64);
                let by = dequantize_city_meters(w.coords[(i + 1) * 2 + 1] as f64);
                wall_segs.push([ax, ay, bx, by, clear]);
            }
        }
        // Fill any single-bin gate gap in wallSectorR from immediate neighbors so gates don't pull fields inward
        for _pass in 0..2 {
            for i in 0..SECTORS {
                let prev = wall_sector_r[(i + SECTORS - 1) % SECTORS];
                let next = wall_sector_r[(i + 1) % SECTORS];
                if prev > 0.0 && next > 0.0 && wall_sector_r[i] < fmg_js::min(prev, next) * 0.85 {
                    wall_sector_r[i] = (prev + next) * 0.5;
                }
            }
        }
        let mut sector_r = [0.0; SECTORS];
        for i in 0..SECTORS {
            sector_r[i] = fmg_js::max_n(&[base_radius_m * 0.78, built_sector_r[i], wall_sector_r[i]]);
        }
        // Light 1-pass circular smoothing + 14 m fringe margin
        let mut mean_urban_r = 0.0;
        for i in 0..SECTORS {
            let prev = (i + SECTORS - 1) % SECTORS;
            let next = (i + 1) % SECTORS;
            let r = fmg_js::min(
                3600.0,
                fmg_js::max(sector_r[i], (sector_r[prev] + sector_r[i] * 2.0 + sector_r[next]) * 0.25) + 14.0,
            );
            self.smooth_inner_r[i] = r;
            self.smooth_wall_r[i] = wall_sector_r[i];
            mean_urban_r += r;
        }
        mean_urban_r /= SECTORS as f64;
        self.mean_urban_r = mean_urban_r;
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
                corridor_segs.push([a[0], a[1], b[0], b[1], 16.0]);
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
                16.0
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
                corridor_segs.push([p0[0], p0[1], p1[0], p1[1], clear]);
                if is_land {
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
            let clear = fmg_js::max(13.0, river.half_width_m + 8.0);
            for i in 0..river.pts.len().saturating_sub(1) {
                let a = river.pts[i];
                let b = river.pts[i + 1];
                corridor_segs.push([a[0], a[1], b[0], b[1], clear]);
                river_segs.push([a[0], a[1], b[0], b[1]]);
            }
        }
        // Keep outer urban arterials, secondary bypasses, bridges, and rail spurs clear too
        for st in &self.streets.raw_lines {
            if !matches!(
                st.tier,
                CityStreetTier::Arterial | CityStreetTier::Secondary | CityStreetTier::Bridge | CityStreetTier::RailSpur
            ) {
                continue;
            }
            let clear = if st.tier == CityStreetTier::RailSpur {
                12.0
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
                corridor_segs.push([a[0], a[1], b[0], b[1], clear]);
                if st.tier == CityStreetTier::RailSpur {
                    spur_segs.push([a[0], a[1], b[0], b[1]]);
                } else {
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

    pub fn is_point_corridor_blocked(&self, x: f64, y: f64, extra_r: f64) -> bool {
        if on_station_footprint(self.ctx.station.as_ref(), x, y, extra_r + 14.0, false) {
            return true;
        }
        for s in &self.corridor_segs {
            let r = s[4] + extra_r;
            if dist_point_to_segment_sq(x, y, s[0], s[1], s[2], s[3]) < r * r {
                return true;
            }
        }
        false
    }
}

pub fn min_dist_to_segs(x: f64, y: f64, segs: &[[f64; 4]]) -> f64 {
    let mut best_sq = f64::INFINITY;
    for s in segs {
        let d2 = dist_point_to_segment_sq(x, y, s[0], s[1], s[2], s[3]);
        if d2 < best_sq {
            best_sq = d2;
        }
    }
    if best_sq < f64::INFINITY {
        best_sq.sqrt()
    } else {
        f64::INFINITY
    }
}
