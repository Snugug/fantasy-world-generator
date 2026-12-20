//! Street axis orientation, road hand-off radius, dry road-gate deflection, harbor hub anchor,
//! and initial rail node discovery.

use super::get_world_water_index::{RailStationMode, RoadGateEntry};
use super::site_build::SiteBuild;
use crate::core::{ArchitecturalStyle, RouteMedium};
use crate::gen::architectural_styles::StreetNetworkPattern;
use crate::gen::city::geom_helpers::{dist_point_to_segment_sq, point_in_poly};
use std::f64::consts::PI;

/// Circular mean of `angles` in radians, returning `fallback` when empty.
pub(crate) fn avg_angle(angles: &[f64], fallback: f64) -> f64 {
    if angles.is_empty() {
        return fallback;
    }
    let mut sx = 0.0;
    let mut sy = 0.0;
    for &a in angles {
        sx += f64::cos(a);
        sy += f64::sin(a);
    }
    if crate::math::len2(sx, sy) > 1e-4 {
        f64::atan2(sy, sx)
    } else {
        angles[0]
    }
}

impl SiteBuild<'_> {
    /// The first dry spot on an allowed bank found by fanning out from the gate's own bearing
    /// about the centre, with the bearing it was found on.
    fn nearest_dry_gate_spot(&self, entry: &RoadGateEntry) -> Option<([f64; 2], f64)> {
        let [cx, cy] = self.q.center;
        let base_r = crate::math::len2(entry.pos[0] - cx, entry.pos[1] - cy).max(self.road_hand_off_radius_m * 0.6);
        let base_a = f64::atan2(entry.pos[1] - cy, entry.pos[0] - cx);
        for step in 1..=18 {
            let da = (step as f64) * 0.12;
            for sgn in [1.0, -1.0] {
                let a = base_a + da * sgn;
                for r_frac in [1.0, 0.86, 0.72] {
                    let px = cx + f64::cos(a) * base_r * r_frac;
                    let py = cy + f64::sin(a) * base_r * r_frac;
                    if !self.q.is_in_water(px, py, 6.0) && self.q.is_on_allowed_bank(px, py) {
                        return Some(([px, py], a));
                    }
                }
            }
        }
        None
    }

    /// Keeps every road gate strictly on dry allowed-bank land, deflecting wet or unbridged-bank
    /// gates onto the nearest dry bank perimeter and deduplicating nearby entries.
    pub(super) fn push_gate_entry(&mut self, mut entry: RoadGateEntry) {
        if self.q.is_in_water(entry.pos[0], entry.pos[1], 4.0) || !self.q.is_on_allowed_bank(entry.pos[0], entry.pos[1]) {
            let Some((pos, ang)) = self.nearest_dry_gate_spot(&entry) else { return };
            entry.pos = pos;
            entry.angle_rad = ang;
        }
        let same_route_gap = f64::max(28.0, self.road_hand_off_radius_m * 0.08);
        if self.road_gate_entries.iter().any(|g| {
            let d = crate::math::len2(g.pos[0] - entry.pos[0], g.pos[1] - entry.pos[1]);
            d < 10.0 || (g.route_id == entry.route_id && d < same_route_gap)
        }) {
            return;
        }
        self.road_gate_entries.push(entry);
    }

    /// Returns whether `(x, y)` lies inside the trimmed dry envelope (or full envelope fallback).
    pub(crate) fn is_inside_dry(&self, x: f64, y: f64) -> bool {
        if self.dry_envelope.len() >= 3 {
            point_in_poly(x, y, &self.dry_envelope)
        } else {
            self.q.is_inside_envelope(x, y)
        }
    }

    /// Prepares the envelope fast-path query, resolves primary street axis and road hand-off
    /// radius, places road gates and harbor hub, and initializes rail hub state.
    pub(crate) fn resolve_axes_gates_and_hubs(&mut self) {
        self.prepare_envelope_query();
        self.resolve_primary_axis();
        self.resolve_road_hand_off_radius();
        self.place_road_gates();
        self.place_harbor_hub();
        self.find_rail_node();
        self.reset_rail_hub();
    }

    /// O(1) inscribed-circle fast-path for `is_inside_envelope` centered on finalized `center`.
    fn prepare_envelope_query(&mut self) {
        // `self.q.center` is already resolved onto solid dry land by `resolve_dry_center_and_banks`.
        let center = self.q.center;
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
    }

    /// The street grid's main axis: an incoming road, a cardinal axis, the shore, or the contour.
    fn resolve_primary_axis(&mut self) {
        let street_axis_style = self.palimpsest.street_style();
        let street_axis_spec = self.palimpsest.street_style_spec();
        let mut primary_axis_rad = self.contour_angle_rad;
        if street_axis_spec.tile_anchor.snap_axes_to_incoming_routes && !self.bearings.land.is_empty() {
            primary_axis_rad = self.bearings.land[0];
        } else if street_axis_style == ArchitecturalStyle::EastAsian
            || street_axis_style == ArchitecturalStyle::Mississippian
            || street_axis_style == ArchitecturalStyle::CentralMexican
        {
            primary_axis_rad = 0.0; // cardinal / astronomical axis
        } else if self.harbor_waterfront.is_some()
            && (street_axis_style == ArchitecturalStyle::NorseScandinavian || street_axis_style == ArchitecturalStyle::Polynesian)
        {
            let hw = self.harbor_waterfront.as_ref().unwrap();
            primary_axis_rad = f64::atan2(hw.water_normal[1], hw.water_normal[0]) + PI * 0.5;
        } else if self.water_bearing_rad.is_some()
            && (street_axis_style == ArchitecturalStyle::NorseScandinavian || street_axis_style == ArchitecturalStyle::Polynesian)
        {
            primary_axis_rad = self.water_bearing_rad.unwrap() + PI * 0.5;
        }
        self.primary_axis_rad = primary_axis_rad;
    }

    /// The radius of the circle roads are handed over to streets on, at the wall / outer ring.
    fn resolve_road_hand_off_radius(&mut self) {
        let base_r = self.base_radius_m;
        let street_axis_spec = self.palimpsest.street_style_spec();
        let is_rect_grid_style = street_axis_spec.street_pattern == StreetNetworkPattern::OrthogonalGrid
            || street_axis_spec.street_pattern == StreetNetworkPattern::CardinalWardGrid;
        let hand_off_frac = if is_rect_grid_style { 0.85 } else { 0.78 };
        let road_hand_off_radius_m = f64::max(120.0, f64::min(base_r * hand_off_frac, base_r - 16.0));
        self.road_hand_off_radius_m = road_hand_off_radius_m;
    }

    /// Places the harbor approach hub and deflection radius when a harbor waterfront exists.
    fn place_harbor_hub(&mut self) {
        let base_r = self.base_radius_m;
        self.used_hub_positions = Vec::new();
        self.harbor_hub_meters = None;
        self.harbor_deflect_radius_m = 0.0;
        if let Some(hw) = &self.harbor_waterfront {
            let approach_dist = if hw.is_ocean { 62.0 } else { 16.0 };
            let hx = hw.anchor_point[0] + hw.water_normal[0] * approach_dist;
            let hy = hw.anchor_point[1] + hw.water_normal[1] * approach_dist;
            self.harbor_hub_meters = Some([hx, hy]);
            self.harbor_deflect_radius_m = f64::min(9_200.0, f64::max(base_r * 1.30, crate::math::len2(hx, hy) * 2.45));
            self.used_hub_positions.push([hw.anchor_point[0], hw.anchor_point[1]]);
        }
    }

    /// Finds the settlement's overworld rail endpoint node (first rail route anchored at this
    /// settlement) so the station hub can sit near it when dry ground permits.
    fn find_rail_node(&mut self) {
        let state = self.state;
        let settlement = self.settlement;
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
    }

    /// Resets rail hub state from the first corridor's tangent and classified station mode.
    fn reset_rail_hub(&mut self) {
        self.rail_hub_meters = None;
        self.rail_hub_angle_rad = self
            .rail_corridors
            .first()
            .map(|c| c.tangent_angle_rad)
            .or(self.bearings.rail.first().copied())
            .unwrap_or(self.primary_axis_rad + PI * 0.25);
        self.rail_side_normal = [-f64::sin(self.rail_hub_angle_rad), f64::cos(self.rail_hub_angle_rad)];
        self.rail_deflect_radius_m = 0.0;
        self.station_layout = None;
        self.has_rail_hub = self.rail_topology.station_mode != RailStationMode::None;
        self.rail_is_through =
            self.rail_topology.station_mode == RailStationMode::Through || self.rail_topology.station_mode == RailStationMode::Central;
        self.is_central_station = self.rail_topology.station_mode == RailStationMode::Central;
    }
}
