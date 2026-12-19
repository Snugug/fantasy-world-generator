//! Port of packages/generator/src/city/street-networks/ensure-main-road-connectivity.ts.
//!
//! The links it lays between road components are in `link_road_components.rs`.

use std::f64::consts::PI;

use super::generate_street_network::StreetNetworkState;
use super::raw_street_line::angular_dist;
use crate::gen::city::site_context::CitySiteContext;

/// `matchExternalApproachesToAxes`'s result.
pub(crate) struct AxisMatch {
    pub nom_angles: [f64; 4],
    pub arm_targets: [Option<f64>; 4],
    pub extra_gate_angles: Vec<f64>,
}

impl StreetNetworkState {
    /// Part of `generateStreetNetwork`: `realGateAngles`, `transitHubAngles` (the values).
    pub(crate) fn ensure_main_road_connectivity_part(&mut self, ctx: &CitySiteContext) {
        self.real_gate_angles = ctx.road_gate_entries.iter().map(|g| g.angle_rad).collect();
        let hubs = [
            ctx.transit_hubs.teleport_hub_meters,
            ctx.transit_hubs.skyport_hub_meters,
            ctx.transit_hubs.rail_hub_meters,
            ctx.harbor_waterfront.as_ref().map(|h| h.anchor_point),
        ];
        for h_pt in hubs.into_iter().flatten() {
            let hd = crate::math::len2(h_pt[0] - self.cx, h_pt[1] - self.cy);
            if hd > self.inner_ring_r + 18.0 {
                self.transit_hub_angles.push(f64::atan2(h_pt[1] - self.cy, h_pt[0] - self.cx));
            }
        }
    }

    /// `ensureMainRoadConnectivity`: ensures all emitted arterial/causeway/bridge pieces form a single
    /// connected main road network whenever a dry or river-bridgeable link exists.
    pub(crate) fn ensure_main_road_connectivity(&mut self, ctx: &CitySiteContext) {
        for _iter in 0..6 {
            let comps = self.compute_main_road_components();
            let components = &comps.components;
            if components.len() <= 1 {
                break;
            }
            let primary = &components[0];
            let mut linked_any = false;

            for comp in components.iter().skip(1) {
                let best_pair = self.nearest_link_to_primary(ctx, comp, primary);
                if let Some(bp) = best_pair.as_ref().filter(|bp| bp.dist > 4.0) {
                    if self.link_pair(ctx, bp) {
                        linked_any = true;
                    }
                } else if best_pair.is_none() && ctx.station.is_some() {
                    if self.bypass_station(ctx, comp, primary) {
                        linked_any = true;
                    }
                }
            }
            if !linked_any {
                break;
            }
        }
    }

    /// `matchExternalApproachesToAxes`: assigns real external highway gates & harbor approaches onto the
    /// 4 cardinal cross arms of geometric grid / axial cities.
    pub(crate) fn match_external_approaches_to_axes(&self, ctx: &CitySiteContext, max_snap_rad: f64, min_harbor_dist_m: f64) -> AxisMatch {
        let p = self.primary_axis_rad;
        let nom_angles: [f64; 4] = [p, p + PI * 0.5, p + PI, p - PI * 0.5];
        let mut arm_targets: [Option<f64>; 4] = [None, None, None, None];
        let (cx, cy) = (self.cx, self.cy);
        let mut gates: Vec<f64> = ctx.road_gate_entries.iter().map(|g| f64::atan2(g.pos[1] - cy, g.pos[0] - cx)).collect();
        // Sort gates by closest alignment to any nominal arm so naturally-aligned gates claim their exact arm first
        let align = |a: f64| -> f64 { nom_angles.map(|na| angular_dist(a, na)).iter().copied().fold(f64::INFINITY, f64::min) };
        gates.sort_by(|&a, &b| align(a).total_cmp(&align(b)));

        let mut extra_gate_angles: Vec<f64> = Vec::new();
        let pick_arm = |arm_targets: &[Option<f64>; 4], angle_rad: f64| -> i32 {
            let mut best_k = -1;
            let mut best_score = f64::INFINITY;
            for k in 0..4 {
                if arm_targets[k].is_some() {
                    continue;
                }
                let d = angular_dist(angle_rad, nom_angles[k]);
                if d > max_snap_rad {
                    continue;
                }
                // When two arms are nearly tied, prefer the cross axis (arms 1 & 3).
                let cross_bonus = if k == 1 || k == 3 { -0.14 } else { 0.0 };
                let score = d + cross_bonus;
                if score < best_score {
                    best_score = score;
                    best_k = k as i32;
                }
            }
            best_k
        };

        for &g in &gates {
            let k = pick_arm(&arm_targets, g);
            if k >= 0 {
                arm_targets[k as usize] = Some(g);
            } else {
                extra_gate_angles.push(g);
            }
        }

        if let Some(hw) = &ctx.harbor_waterfront {
            let px = hw.anchor_point[0] - hw.water_normal[0] * 16.0;
            let py = hw.anchor_point[1] - hw.water_normal[1] * 16.0;
            if crate::math::len2(px - cx, py - cy) >= min_harbor_dist_m {
                let h_ang = f64::atan2(py - cy, px - cx);
                let k = pick_arm(&arm_targets, h_ang);
                if k >= 0 {
                    arm_targets[k as usize] = Some(h_ang);
                }
            }
        }

        AxisMatch { nom_angles, arm_targets, extra_gate_angles }
    }
}
