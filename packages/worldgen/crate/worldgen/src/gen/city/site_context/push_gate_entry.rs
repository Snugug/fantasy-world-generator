//! Port of packages/generator/src/city/site-context/push-gate-entry.ts.

use super::build_city_site_context_args::SiteBuild;
use super::get_world_water_index::{RailStationMode, RoadGateEntry};
use super::scan_shore_rings::or_one;
use crate::core::{ArchitecturalStyle, RouteMedium};
use crate::gen::architectural_styles::StreetNetworkPattern;
use crate::gen::city::geom_helpers::{dist_point_to_segment_sq, point_in_poly, polygon_centroid, Pt};
use fmg_js::math;
use std::f64::consts::PI;

/// `avgAngle(angles, fallback)`.
pub(crate) fn avg_angle(angles: &[f64], fallback: f64) -> f64 {
    if angles.is_empty() {
        return fallback;
    }
    let mut sx = 0.0;
    let mut sy = 0.0;
    for &a in angles {
        sx += math::cos(a);
        sy += math::sin(a);
    }
    if math::hypot2(sx, sy) > 1e-4 {
        math::atan2(sy, sx)
    } else {
        angles[0]
    }
}

impl SiteBuild<'_> {
    /// `pushGateEntry(entry)`.
    fn push_gate_entry(&mut self, entry: RoadGateEntry) {
        let min_gap = fmg_js::max(28.0, self.road_hand_off_radius_m * 0.08);
        if self
            .road_gate_entries
            .iter()
            .any(|g| math::hypot2(g.pos[0] - entry.pos[0], g.pos[1] - entry.pos[1]) < min_gap)
        {
            return;
        }
        self.road_gate_entries.push(entry);
    }

    /// `isInsideDry(x, y)`.
    pub(crate) fn is_inside_dry(&self, x: f64, y: f64) -> bool {
        if self.dry_envelope.len() >= 3 {
            point_in_poly(x, y, &self.dry_envelope)
        } else {
            self.q.is_inside_envelope(x, y)
        }
    }

    /// Part of `buildCitySiteContext`: `envSafeRSq`, `isInsideEnvelope`, `streetAxisStyle`, `streetAxisSpec`, `primaryAxisRad`, `isRectGridStyle` and what goes with them.
    pub(crate) fn city_site_context_push_gate_entry(&mut self) {
        let state = self.state;
        let settlement = self.settlement;
        let base_r = self.base_radius_m;
        if self.q.is_in_ocean_or_lake(0.0, 0.0) {
            let dc = polygon_centroid(&self.dry_envelope);
            if !self.q.is_in_water(dc[0], dc[1], 0.0) {
                self.q.center = dc;
            } else if let Some(water_bearing_rad) = self.water_bearing_rad {
                let land_angle = water_bearing_rad + PI;
                for d in [0.18, 0.35, 0.55, 0.75] {
                    let cx = math::cos(land_angle) * base_r * d;
                    let cy = math::sin(land_angle) * base_r * d;
                    if !self.q.is_in_water(cx, cy, 0.0) {
                        self.q.center = [cx, cy];
                        break;
                    }
                }
            }
        } else if self.q.is_in_river(0.0, 0.0, 24.0) {
            // Shift civic center cleanly onto solid dry riverbank so the central plaza & intersections never sit in the river
            let mut best_seg: Option<(Pt, Pt)> = None;
            let mut best_half_w = 24.0;
            let mut best_d_sq = f64::INFINITY;
            for run in &self.q.local_river_runs {
                for w in run.pts.windows(2) {
                    let a = w[0];
                    let b = w[1];
                    let d_sq = dist_point_to_segment_sq(0.0, 0.0, a[0], a[1], b[0], b[1]);
                    if d_sq < best_d_sq {
                        best_d_sq = d_sq;
                        best_seg = Some((a, b));
                        best_half_w = run.half_width_m;
                    }
                }
            }
            if let Some((best_seg_a, best_seg_b)) = best_seg {
                let dx = best_seg_b[0] - best_seg_a[0];
                let dy = best_seg_b[1] - best_seg_a[1];
                let l = or_one(math::hypot2(dx, dy));
                let shift = best_half_w + fmg_js::max(70.0, fmg_js::min(145.0, base_r * 0.08));
                let c1: Pt = [(-dy / l) * shift, (dx / l) * shift];
                let c2: Pt = [(dy / l) * shift, (-dx / l) * shift];
                if !self.q.is_in_water(c1[0], c1[1], 20.0) {
                    self.q.center = c1;
                } else if !self.q.is_in_water(c2[0], c2[1], 20.0) {
                    self.q.center = c2;
                } else if !self.q.is_in_water(c1[0], c1[1], 8.0) {
                    self.q.center = c1;
                } else if !self.q.is_in_water(c2[0], c2[1], 8.0) {
                    self.q.center = c2;
                }
            }
        }
        let center = self.q.center;
        // O(1) inscribed-circle fast-path for `isInsideEnvelope` centered on finalized `center`
        let mut env_safe_r_sq = 0.0;
        let env = &self.envelope;
        if env.len() >= 3 && point_in_poly(center[0], center[1], env) {
            let mut min_d2 = f64::INFINITY;
            let n = env.len();
            let mut j = n - 1;
            for i in 0..n {
                let a = env[j];
                let b = env[i];
                let d2 = dist_point_to_segment_sq(center[0], center[1], a[0], a[1], b[0], b[1]);
                if d2 < min_d2 {
                    min_d2 = d2;
                }
                j = i;
            }
            env_safe_r_sq = min_d2 * 0.98;
        }
        self.q.env_safe_r_sq = env_safe_r_sq;
        self.q.envelope = self.envelope.clone();
        let street_axis_style = self.palimpsest.street_style();
        let street_axis_spec = self.palimpsest.street_style_spec();
        let mut primary_axis_rad = self.contour_angle_rad;
        if street_axis_spec.tile_anchor.snap_axes_to_incoming_routes && !self.land_bearings.is_empty() {
            primary_axis_rad = self.land_bearings[0];
        } else if street_axis_style == ArchitecturalStyle::EastAsian
            || street_axis_style == ArchitecturalStyle::Mississippian
            || street_axis_style == ArchitecturalStyle::CentralMexican
        {
            primary_axis_rad = 0.0; // cardinal / astronomical axis
        } else if self.harbor_waterfront.is_some()
            && (street_axis_style == ArchitecturalStyle::NorseScandinavian || street_axis_style == ArchitecturalStyle::Polynesian)
        {
            let hw = self.harbor_waterfront.as_ref().unwrap();
            primary_axis_rad = math::atan2(hw.water_normal[1], hw.water_normal[0]) + PI * 0.5;
        } else if self.water_bearing_rad.is_some()
            && (street_axis_style == ArchitecturalStyle::NorseScandinavian || street_axis_style == ArchitecturalStyle::Polynesian)
        {
            primary_axis_rad = self.water_bearing_rad.unwrap() + PI * 0.5;
        }
        self.primary_axis_rad = primary_axis_rad;
        // Exact circle-crossing gate entries right at the city wall / outer ring
        let is_rect_grid_style = street_axis_spec.street_pattern == StreetNetworkPattern::OrthogonalGrid
            || street_axis_spec.street_pattern == StreetNetworkPattern::CardinalWardGrid;
        let hand_off_frac = if is_rect_grid_style { 0.85 } else { 0.78 };
        let road_hand_off_radius_m = fmg_js::max(120.0, fmg_js::min(base_r * hand_off_frac, base_r - 16.0));
        self.road_hand_off_radius_m = road_hand_off_radius_m;
        self.road_gate_entries = Vec::new();
        let roads = std::mem::take(&mut self.incoming_roads);
        for road in &roads {
            let mut found_on_circle = false;
            for w in road.pts.windows(2) {
                let a = w[0];
                let b = w[1];
                let dx = b[0] - a[0];
                let dy = b[1] - a[1];
                let aa = dx * dx + dy * dy;
                if aa < 1e-8 {
                    continue;
                }
                let bb = 2.0 * (a[0] * dx + a[1] * dy);
                let cc = a[0] * a[0] + a[1] * a[1] - road_hand_off_radius_m * road_hand_off_radius_m;
                let disc = bb * bb - 4.0 * aa * cc;
                if disc < 0.0 {
                    continue;
                }
                let sqrt_d = disc.sqrt();
                for t in [(-bb - sqrt_d) / (2.0 * aa), (-bb + sqrt_d) / (2.0 * aa)] {
                    if t >= -1e-6 && t <= 1.0 + 1e-6 {
                        let tc = fmg_js::max(0.0, fmg_js::min(1.0, t));
                        let gx = a[0] + tc * dx;
                        let gy = a[1] + tc * dy;
                        found_on_circle = true;
                        self.push_gate_entry(RoadGateEntry {
                            route_id: road.route_id,
                            pos: [gx, gy],
                            angle_rad: math::atan2(gy, gx),
                            width_m: road.width_m,
                            surface: road.surface,
                        });
                    }
                }
            }
            if !found_on_circle {
                let gx = math::cos(road.entry_angle_rad) * road_hand_off_radius_m;
                let gy = math::sin(road.entry_angle_rad) * road_hand_off_radius_m;
                self.push_gate_entry(RoadGateEntry {
                    route_id: road.route_id,
                    pos: [gx, gy],
                    angle_rad: road.entry_angle_rad,
                    width_m: road.width_m,
                    surface: road.surface,
                });
            }
        }
        self.incoming_roads = roads;
        // Compute distinct, dry, non-singularity physical transit hubs (harbor, rail, skyport, teleportation)
        self.used_hub_positions = Vec::new();
        self.harbor_hub_meters = None;
        self.harbor_deflect_radius_m = 0.0;
        if let Some(hw) = &self.harbor_waterfront {
            let approach_dist = if hw.is_ocean { 62.0 } else { 16.0 };
            let hx = hw.anchor_point[0] + hw.water_normal[0] * approach_dist;
            let hy = hw.anchor_point[1] + hw.water_normal[1] * approach_dist;
            self.harbor_hub_meters = Some([hx, hy]);
            self.harbor_deflect_radius_m = fmg_js::min(9_200.0, fmg_js::max(base_r * 1.30, math::hypot2(hx, hy) * 2.45));
            self.used_hub_positions.push([hw.anchor_point[0], hw.anchor_point[1]]);
        }
        // The station's rail node: where its stretches of track end (the first rail route naming it, as
        // tiles/src/city-tile.ts finds it). The overworld line is bent about it onto the hub, so the hub
        // sits near it where it can.
        self.rail_node = None;
        let sid = settlement.id as i64;
        for route in &state.routes {
            if route.medium != RouteMedium::Rail {
                continue;
            }
            let c = &route.coordinates;
            if c.len() < 4 {
                continue;
            }
            let (lon, lat) = if route.from_settlement_id as i64 == sid {
                (c[0] as f64, c[1] as f64)
            } else if route.to_settlement_id as i64 == sid {
                (c[c.len() - 2] as f64, c[c.len() - 1] as f64)
            } else {
                continue;
            };
            self.rail_node = Some([(lon - settlement.lon) * self.m_per_deg_lon, (lat - settlement.lat) * self.m_per_deg_lat]);
            break;
        }
        self.rail_hub_meters = None;
        self.rail_hub_angle_rad = self
            .rail_corridors
            .first()
            .map(|c| c.tangent_angle_rad)
            .or(self.rail_bearings.first().copied())
            .unwrap_or(self.primary_axis_rad + PI * 0.25);
        self.rail_side_normal = [-math::sin(self.rail_hub_angle_rad), math::cos(self.rail_hub_angle_rad)];
        self.rail_deflect_radius_m = 0.0;
        self.station_layout = None;
        self.has_rail_hub = self.rail_station_mode != RailStationMode::None;
        self.rail_is_through =
            self.rail_station_mode == RailStationMode::Through || self.rail_station_mode == RailStationMode::Central;
        self.is_central_station = self.rail_station_mode == RailStationMode::Central;
    }
}
