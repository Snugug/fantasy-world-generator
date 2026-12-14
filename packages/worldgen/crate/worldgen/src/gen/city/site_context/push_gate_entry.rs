//! Port of packages/generator/src/city/site-context/push-gate-entry.ts.

use super::build_city_site_context_args::SiteBuild;
use super::get_world_water_index::{RailStationMode, RoadGateEntry};
use crate::core::{ArchitecturalStyle, RouteMedium};
use crate::gen::architectural_styles::StreetNetworkPattern;
use crate::gen::city::geom_helpers::{dist_point_to_segment_sq, point_in_poly};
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
    /// `pushGateEntry(entry)`: keeps every gate strictly on dry `buildable_domain` land
    /// (deflecting wet or unbridged-bank gates cleanly onto the nearest dry bank perimeter).
    fn push_gate_entry(&mut self, mut entry: RoadGateEntry) {
        if self.q.is_in_water(entry.pos[0], entry.pos[1], 4.0) || !self.q.is_on_allowed_bank(entry.pos[0], entry.pos[1]) {
            let [cx, cy] = self.q.center;
            let base_r = math::hypot2(entry.pos[0] - cx, entry.pos[1] - cy).max(self.road_hand_off_radius_m * 0.6);
            let base_a = math::atan2(entry.pos[1] - cy, entry.pos[0] - cx);
            let mut found = None;
            'search: for step in 1..=18 {
                let da = (step as f64) * 0.12;
                for sgn in [1.0, -1.0] {
                    let a = base_a + da * sgn;
                    for r_frac in [1.0, 0.86, 0.72] {
                        let px = cx + math::cos(a) * base_r * r_frac;
                        let py = cy + math::sin(a) * base_r * r_frac;
                        if !self.q.is_in_water(px, py, 6.0) && self.q.is_on_allowed_bank(px, py) {
                            found = Some(([px, py], a));
                            break 'search;
                        }
                    }
                }
            }
            let Some((pos, ang)) = found else { return };
            entry.pos = pos;
            entry.angle_rad = ang;
        }
        let same_route_gap = fmg_js::max(28.0, self.road_hand_off_radius_m * 0.08);
        if self.road_gate_entries.iter().any(|g| {
            let d = math::hypot2(g.pos[0] - entry.pos[0], g.pos[1] - entry.pos[1]);
            d < 10.0 || (g.route_id == entry.route_id && d < same_route_gap)
        }) {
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
        // `self.q.center` is already resolved onto solid dry land by `resolve_dry_center_and_banks`.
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
            let mut found_dry_on_road = false;
            // 1. Prefer the exact crossing with `road_hand_off_radius_m` when it lands on dry allowed
            //    ground inside `dry_envelope` (normal inland & twin-bank settlements).
            for w in road.pts.windows(2) {
                let a = w[0];
                let b = w[1];
                let dx = b[0] - a[0];
                let dy = b[1] - a[1];
                let aa = dx * dx + dy * dy;
                if aa < 1e-8 {
                    continue;
                }
                let ax = a[0] - center[0];
                let ay = a[1] - center[1];
                let bb = 2.0 * (ax * dx + ay * dy);
                let cc = ax * ax + ay * ay - road_hand_off_radius_m * road_hand_off_radius_m;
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
                        if !self.q.is_in_water(gx, gy, 4.0)
                            && self.q.is_on_allowed_bank(gx, gy)
                            && self.is_inside_dry(gx, gy)
                        {
                            found_dry_on_road = true;
                            let out_ang = if dx * (gx - center[0]) + dy * (gy - center[1]) >= 0.0 {
                                math::atan2(dy, dx)
                            } else {
                                math::atan2(-dy, -dx)
                            };
                            self.push_gate_entry(RoadGateEntry {
                                route_id: road.route_id,
                                pos: [gx, gy],
                                angle_rad: out_ang,
                                width_m: road.width_m,
                                surface: road.surface,
                            });
                        }
                    }
                }
            }
            // 2. Coastal / meander-loop / single-bank cities: the circular disk crosses water or the
            //    forbidden bank, so walk along the ACTUAL incoming highway centerline to find the
            //    outermost point where it enters the city's dry allowed bank inside `dry_envelope`!
            if !found_dry_on_road {
                let max_gate_r = fmg_js::max(road_hand_off_radius_m * 1.12, base_r * 0.96);
                let mut best_pt: Option<(f64, [f64; 2], f64)> = None;
                for w in road.pts.windows(2) {
                    let a = w[0];
                    let b = w[1];
                    let seg_len = math::hypot2(b[0] - a[0], b[1] - a[1]);
                    let steps = ((seg_len / 16.0).ceil() as usize).clamp(1, 48);
                    for s in 0..=steps {
                        let t = s as f64 / steps as f64;
                        let px = a[0] + (b[0] - a[0]) * t;
                        let py = a[1] + (b[1] - a[1]) * t;
                        let dc = math::hypot2(px - center[0], py - center[1]);
                        if dc > max_gate_r {
                            continue;
                        }
                        if !self.q.is_in_water(px, py, 4.0)
                            && self.q.is_on_allowed_bank(px, py)
                            && self.is_inside_dry(px, py)
                        {
                            // Outward direction along the highway segment away from `center`.
                            let out_ang = if (b[0] - a[0]) * (px - center[0]) + (b[1] - a[1]) * (py - center[1]) >= 0.0 {
                                math::atan2(b[1] - a[1], b[0] - a[0])
                            } else {
                                math::atan2(a[1] - b[1], a[0] - b[0])
                            };
                            if best_pt.is_none_or(|(bd, _, _)| dc > bd) {
                                best_pt = Some((dc, [px, py], out_ang));
                            }
                        }
                    }
                }
                if let Some((_, pos, ang)) = best_pt {
                    found_dry_on_road = true;
                    self.push_gate_entry(RoadGateEntry {
                        route_id: road.route_id,
                        pos,
                        angle_rad: ang,
                        width_m: road.width_m,
                        surface: road.surface,
                    });
                }
            }
            if !found_dry_on_road {
                let gx = center[0] + math::cos(road.entry_angle_rad) * road_hand_off_radius_m;
                let gy = center[1] + math::sin(road.entry_angle_rad) * road_hand_off_radius_m;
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
