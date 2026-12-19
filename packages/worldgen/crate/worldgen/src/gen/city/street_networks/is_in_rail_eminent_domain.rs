//! Port of packages/generator/src/city/street-networks/is-in-rail-eminent-domain.ts.

use super::generate_street_network::{RailRightOfWay, StreetNetworkState};
use crate::core::{CityStreetTier, SettlementScaleBand};
use crate::gen::architectural_styles::StreetNetworkPattern;
use crate::gen::city::geom_helpers::{dist_point_to_segment_sq, point_in_poly, segment_intersection, Pt};
use crate::gen::city::site_context::{CitySiteContext, RailStationMode};
use crate::gen::city::style_profiles::CityStyleProfile;
use rustc_hash::FxHashMap;

/// How many rings a settlement of this scale has.
fn ring_count_for(scale_band: SettlementScaleBand) -> f64 {
    let is_village = scale_band == SettlementScaleBand::Village;
    let is_metropolis = scale_band == SettlementScaleBand::Metropolis;
    if is_village {
        1.0
    } else if scale_band == SettlementScaleBand::Town {
        2.0
    } else if is_metropolis {
        4.0
    } else {
        3.0
    }
}

/// Fast inscribed circle for dryEnvelope interior test: its radius squared about the centre (0: none).
fn dry_inner_radius_sq(ctx: &CitySiteContext) -> f64 {
    let [cx, cy] = ctx.center;
    let mut dry_inner_r_sq = 0.0;
    let env = &ctx.dry_envelope;
    if env.len() >= 3 && point_in_poly(cx, cy, env) {
        let mut min_d2 = f64::INFINITY;
        let n = env.len();
        let mut j = n - 1;
        for i in 0..n {
            let a = env[j];
            let b = env[i];
            let ddx = b[0] - a[0];
            let ddy = b[1] - a[1];
            let l2 = ddx * ddx + ddy * ddy;
            let u = if l2 > 1e-8 {
                f64::max(0.0, f64::min(1.0, ((cx - a[0]) * ddx + (cy - a[1]) * ddy) / l2))
            } else {
                0.0
            };
            let d2 = f64::powf(cx - (a[0] + u * ddx), 2.0) + f64::powf(cy - (a[1] + u * ddy), 2.0);
            if d2 < min_d2 {
                min_d2 = d2;
            }
            j = i;
        }
        dry_inner_r_sq = min_d2 * 0.98;
    }
    dry_inner_r_sq
}

/// Eminent-domain railway right-of-way & station precinct mask: the rail corridors' segments near the town.
fn rail_right_of_way(ctx: &CitySiteContext) -> RailRightOfWay {
    let base_radius_m = ctx.base_radius_m;
    let mut rail_block_segs: Vec<[f64; 8]> = Vec::new();
    let mut rail_b_min_x = f64::INFINITY;
    let mut rail_b_min_y = f64::INFINITY;
    let mut rail_b_max_x = f64::NEG_INFINITY;
    let mut rail_b_max_y = f64::NEG_INFINITY;
    let rail_corridor_half_w = if ctx.rail_station_mode == RailStationMode::Central { 20.0 } else { 16.0 };
    let rail_corridor_half_w_sq = rail_corridor_half_w * rail_corridor_half_w;
    if !ctx.deflected_rail_corridors.is_empty() {
        let bound = base_radius_m * 1.15;
        for corr_pts in &ctx.deflected_rail_corridors {
            for i in 0..corr_pts.len().saturating_sub(1) {
                let a = corr_pts[i];
                let b = corr_pts[i + 1];
                let min_x = if a[0] < b[0] { a[0] } else { b[0] };
                let max_x = if a[0] > b[0] { a[0] } else { b[0] };
                let min_y = if a[1] < b[1] { a[1] } else { b[1] };
                let max_y = if a[1] > b[1] { a[1] } else { b[1] };
                if max_x < -bound || min_x > bound || max_y < -bound || min_y > bound {
                    continue;
                }
                rail_block_segs.push([a[0], a[1], b[0], b[1], min_x, min_y, max_x, max_y]);
                if min_x < rail_b_min_x {
                    rail_b_min_x = min_x;
                }
                if min_y < rail_b_min_y {
                    rail_b_min_y = min_y;
                }
                if max_x > rail_b_max_x {
                    rail_b_max_x = max_x;
                }
                if max_y > rail_b_max_y {
                    rail_b_max_y = max_y;
                }
            }
        }
    }
    RailRightOfWay {
        segs: rail_block_segs,
        b_min_x: rail_b_min_x,
        b_min_y: rail_b_min_y,
        b_max_x: rail_b_max_x,
        b_max_y: rail_b_max_y,
        corridor_half_w: rail_corridor_half_w,
        corridor_half_w_sq: rail_corridor_half_w_sq,
    }
}

impl StreetNetworkState {
    /// Part of `generateStreetNetwork`: `center`, `baseRadiusM`, `scaleBand`, `primaryAxisRad`,
    /// `contourAngleRad`, `styleSpec` and what goes with them. Creates the state (the later parts'
    /// fields start empty and are filled by their own `*_part`).
    pub(crate) fn is_in_rail_eminent_domain_part(ctx: &CitySiteContext, profile: CityStyleProfile) -> Self {
        let base_radius_m = ctx.base_radius_m;
        let scale_band = ctx.scale_band;
        let [cx, cy] = ctx.center;
        let is_village = scale_band == SettlementScaleBand::Village;
        let ring_count = ring_count_for(scale_band);
        let allow_alley = !is_village;
        let inner_ring_r = f64::max(60.0, f64::min(base_radius_m * (if is_village { 0.28 } else { 0.23 }), 260.0));
        let outer_ring_r = base_radius_m * 0.76;
        let dry_inner_r_sq = dry_inner_radius_sq(ctx);
        StreetNetworkState {
            profile,
            base_radius_m,
            scale_band,
            primary_axis_rad: ctx.primary_axis_rad,
            contour_angle_rad: ctx.contour_angle_rad,
            raw_lines: Vec::new(),
            gate_points: Vec::new(),
            cx,
            cy,
            is_village,
            ring_count,
            allow_alley,
            inner_ring_r,
            outer_ring_r,
            dry_inner_r_sq,
            emitted_bridges: Vec::new(),
            rail: rail_right_of_way(ctx),
            teleport_hub_pos: ctx.transit_hubs.teleport_hub_meters,
            skyport_hub_pos: ctx.transit_hubs.skyport_hub_meters,
            radial_arterial_rays: Vec::new(),
            core_outer_ring_r: 0.0,
            pattern: StreetNetworkPattern::OrthogonalGrid,
            cos_a: 0.0,
            sin_a: 0.0,
            is_ortho_grid: false,
            is_rect_grid: false,
            rect_half_w: 0.0,
            rect_half_h: 0.0,
            core_span: 0.0,
            emitted_bridge_count: 0,
            cached_main_comp_raw_len: None,
            cached_main_comp_bridge_len: None,
            cached_main_comp_result: None,
            bridge_of_raw: FxHashMap::default(),
            real_gate_angles: Vec::new(),
            transit_hub_angles: Vec::new(),
            rail_anchor: None,
            yard_road_lines: Vec::new(),
            yard_raw: Vec::new(),
            crossings: Vec::new(),
            crossing_ends: Vec::new(),
            unique_gates: Vec::new(),
            min_crossing_angle_rad: 0.0,
            streets: Vec::new(),
            id_seq: 1,
            encoded_raw_count: 0,
        }
    }

    /// `isInRailEminentDomain`.
    pub(crate) fn is_in_rail_eminent_domain(&self, x: f64, y: f64, tier: CityStreetTier, allow_station: bool) -> bool {
        if tier == CityStreetTier::Secondary || tier == CityStreetTier::Alley {
            if !allow_station {
                if let Some(t) = self.teleport_hub_pos {
                    let dx = x - t[0];
                    let dy = y - t[1];
                    if dx * dx + dy * dy <= 34.0 * 34.0 {
                        return true;
                    }
                }
            }
            if !allow_station {
                if let Some(t) = self.skyport_hub_pos {
                    let dx = x - t[0];
                    let dy = y - t[1];
                    if dx * dx + dy * dy <= 36.0 * 36.0 {
                        return true;
                    }
                }
            }
            let hw = self.rail.corridor_half_w;
            if tier == CityStreetTier::Alley
                && !self.rail.segs.is_empty()
                && x >= self.rail.b_min_x - hw
                && x <= self.rail.b_max_x + hw
                && y >= self.rail.b_min_y - hw
                && y <= self.rail.b_max_y + hw
            {
                for s in &self.rail.segs {
                    if x < s[4] - hw || x > s[6] + hw || y < s[5] - hw || y > s[7] + hw {
                        continue;
                    }
                    if dist_point_to_segment_sq(x, y, s[0], s[1], s[2], s[3]) <= self.rail.corridor_half_w_sq {
                        return true;
                    }
                }
            }
            return false;
        }
        false
    }

    /// `alleyCrossesRail`: whether an alley segment meets every rail piece within the corridor of it
    /// at 30° or more (or none).
    pub(crate) fn alley_crosses_rail(&self, a: Pt, b: Pt) -> bool {
        let len = crate::math::len2(b[0] - a[0], b[1] - a[1]);
        if len < 1e-9 {
            return false;
        }
        let ux = (b[0] - a[0]) / len;
        let uy = (b[1] - a[1]) / len;
        let min_sin = 0.5;
        let pad = self.rail.corridor_half_w;
        let hw_sq = self.rail.corridor_half_w_sq;
        for s in &self.rail.segs {
            if f64::max(a[0], b[0]) < s[4] - pad || f64::min(a[0], b[0]) > s[6] + pad {
                continue;
            }
            if f64::max(a[1], b[1]) < s[5] - pad || f64::min(a[1], b[1]) > s[7] + pad {
                continue;
            }
            let near = segment_intersection(a[0], a[1], b[0], b[1], s[0], s[1], s[2], s[3]).is_some()
                || dist_point_to_segment_sq(a[0], a[1], s[0], s[1], s[2], s[3]) <= hw_sq
                || dist_point_to_segment_sq(b[0], b[1], s[0], s[1], s[2], s[3]) <= hw_sq
                || dist_point_to_segment_sq(s[0], s[1], a[0], a[1], b[0], b[1]) <= hw_sq
                || dist_point_to_segment_sq(s[2], s[3], a[0], a[1], b[0], b[1]) <= hw_sq;
            if !near {
                continue;
            }
            let rl = crate::math::len2(s[2] - s[0], s[3] - s[1]);
            if rl < 1e-9 {
                continue;
            }
            if (ux * (s[3] - s[1]) - uy * (s[2] - s[0])).abs() / rl < min_sin {
                return false;
            }
        }
        true
    }
}
