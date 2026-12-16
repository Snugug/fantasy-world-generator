//! Port of packages/generator/src/city/street-networks/ensure-main-road-connectivity.ts.

use std::f64::consts::PI;

use super::generate_street_network::{EmittedBridge, StreetNetworkState};
use super::raw_street_line::angular_dist;
use super::river_crossing_plan::{
    bridge_budget_for_scale, conflicts_with_any_bridge_or_rail, max_bridge_span_for,
};
use crate::core::CityStreetTier;
use crate::gen::city::geom_helpers::Pt;
use crate::gen::city::site_context::CitySiteContext;
use crate::gen::city::station_layout::on_station_footprint;

/// `matchExternalApproachesToAxes`'s result.
pub(crate) struct AxisMatch {
    pub nom_angles: [f64; 4],
    pub arm_targets: [Option<f64>; 4],
    pub extra_gate_angles: Vec<f64>,
}

struct BestPair {
    a: Pt,
    b: Pt,
    dist: f64,
    crosses_riv: bool,
}

struct BestBypass {
    a: Pt,
    wp: Pt,
    b: Pt,
    score: f64,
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
        let profile = self.profile;
        let base_radius_m = self.base_radius_m;
        for _iter in 0..6 {
            let comps = self.compute_main_road_components();
            let components = &comps.components;
            if components.len() <= 1 {
                break;
            }
            let primary = &components[0];
            let mut linked_any = false;

            for comp in components.iter().skip(1) {
                let mut best_pair: Option<BestPair> = None;
                for &small_idx in comp {
                    let pts_s = &self.raw_lines[small_idx].pts;
                    // Sample endpoints and midpoint of each piece in the isolated component
                    let sample_s: Vec<Pt> = if pts_s.len() >= 3 {
                        vec![pts_s[0], pts_s[pts_s.len() >> 1], pts_s[pts_s.len() - 1]]
                    } else {
                        vec![pts_s[0], pts_s[pts_s.len() - 1]]
                    };
                    for ps in sample_s {
                        for &main_idx in primary {
                            let pts_m = &self.raw_lines[main_idx].pts;
                            for j in 0..pts_m.len().saturating_sub(1) {
                                let m0 = pts_m[j];
                                let m1 = pts_m[j + 1];
                                let sdx = m1[0] - m0[0];
                                let sdy = m1[1] - m0[1];
                                let l2 = sdx * sdx + sdy * sdy;
                                if l2 < 1e-4 {
                                    continue;
                                }
                                let u = f64::max(0.0, f64::min(1.0, ((ps[0] - m0[0]) * sdx + (ps[1] - m0[1]) * sdy) / l2));
                                let jx = m0[0] + u * sdx;
                                let jy = m0[1] + u * sdy;
                                let d = crate::math::len2(jx - ps[0], jy - ps[1]);
                                if d > base_radius_m * 0.95 {
                                    continue;
                                }
                                let prev_score = match &best_pair {
                                    Some(bp) => bp.dist + if bp.crosses_riv { 160.0 } else { 0.0 },
                                    None => f64::INFINITY,
                                };
                                if d >= prev_score {
                                    continue;
                                }
                                if Self::segment_crosses_ocean_or_lake(ctx, ps, [jx, jy]) {
                                    continue;
                                }
                                // Not over the station.
                                if Self::segment_hits_station(ctx, ps, [jx, jy], profile.arterial_width_m * 0.46 + 2.0) {
                                    continue;
                                }
                                let crosses_riv = Self::segment_crosses_river(ctx, ps, [jx, jy]);
                                let eff_score = d + if crosses_riv { 160.0 } else { 0.0 };
                                if eff_score < prev_score {
                                    best_pair = Some(BestPair { a: ps, b: [jx, jy], dist: d, crosses_riv });
                                }
                            }
                        }
                    }
                }
                if let Some(bp) = best_pair.as_ref().filter(|bp| bp.dist > 4.0) {
                    let before = self.raw_lines.len();
                    let before_br = self.emitted_bridges.len();
                    // End cleanly at both receiving road centerlines
                    self.add_line(ctx, CityStreetTier::Arterial, vec![bp.a, bp.b], profile.arterial_width_m * 0.92, true, false, true);
                    let linked_directly = if bp.crosses_riv {
                        self.emitted_bridges.len() > before_br
                    } else {
                        self.raw_lines.len() > before
                    };
                    if linked_directly {
                        linked_any = true;
                    } else if bp.crosses_riv && !ctx.is_single_bank_estuary() && bp.dist >= 8.0 && bp.dist <= 420.0 {
                        // Strictly verified perpendicular river crossing (`<= 280-300 m`); NEVER
                        // emit a raw chord fallback when `resolve_verified_river_crossing` returns `None`!
                        let max_span = max_bridge_span_for(ctx.scale_band, CityStreetTier::Arterial);
                        let Some((p_a, p_b, perp_span)) = ctx.queries.resolve_verified_river_crossing(bp.a, bp.b, max_span) else {
                            continue;
                        };
                        let bdx = p_b[0] - p_a[0];
                        let bdy = p_b[1] - p_a[1];
                        let span = crate::math::len2(bdx, bdy);
                        if span < 8.0 || span > max_span {
                            continue;
                        }
                        let ux = bdx / span;
                        let uy = bdy / span;
                        let abut = 4.5;
                        let b0: Pt = [p_a[0] - ux * abut, p_a[1] - uy * abut];
                        let b1: Pt = [p_b[0] + ux * abut, p_b[1] + uy * abut];
                        let mid: Pt = [(p_a[0] + p_b[0]) * 0.5, (p_a[1] + p_b[1]) * 0.5];
                        if !ctx.is_dry(b0[0], b0[1], 0.0) || !ctx.is_dry(b1[0], b1[1], 0.0) {
                            continue;
                        }
                        let bw = profile.arterial_width_m * 0.92;
                        let budget = bridge_budget_for_scale(ctx.scale_band);
                        let conflict = conflicts_with_any_bridge_or_rail(ctx, &self.emitted_bridges, b0, b1, bw, perp_span, true);
                        if conflict.is_none() && self.emitted_bridges.len() < budget {
                            self.emitted_bridges.push(EmittedBridge { pts: vec![b0, b1], width_m: bw, mid });
                            if crate::math::len2(bp.a[0] - b0[0], bp.a[1] - b0[1]) > 3.0 {
                                self.add_line(ctx, CityStreetTier::Arterial, vec![bp.a, b0], bw, true, false, true);
                            }
                            if crate::math::len2(bp.b[0] - b1[0], bp.b[1] - b1[1]) > 3.0 {
                                self.add_line(ctx, CityStreetTier::Arterial, vec![b1, bp.b], bw, true, false, true);
                            }
                            linked_any = true;
                        } else if let Some(ci) = conflict.filter(|&c| c < self.emitted_bridges.len()) {
                            let e0 = self.emitted_bridges[ci].pts[0];
                            let e1 = self.emitted_bridges[ci].pts[1];
                            let (na, nb) = if crate::math::len2(bp.a[0] - e0[0], bp.a[1] - e0[1])
                                <= crate::math::len2(bp.a[0] - e1[0], bp.a[1] - e1[1])
                            {
                                (e0, e1)
                            } else {
                                (e1, e0)
                            };
                            if crate::math::len2(bp.a[0] - na[0], bp.a[1] - na[1]) > 3.0 {
                                self.add_line(ctx, CityStreetTier::Arterial, vec![bp.a, na], bw, true, false, true);
                            }
                            if crate::math::len2(bp.b[0] - nb[0], bp.b[1] - nb[1]) > 3.0 {
                                self.add_line(ctx, CityStreetTier::Arterial, vec![nb, bp.b], bw, true, false, true);
                            }
                            linked_any = true;
                        }
                    }
                } else if best_pair.is_none() && ctx.station.is_some() {
                    let station = ctx.station.as_ref().unwrap();
                    // If the rail station sits directly between an isolated external-gate component and the
                    // primary road network, route a clean 2-segment bypass around the nearer clear throat end.
                    let mut throat_waypoints: Vec<Pt> = Vec::new();
                    let half_pad = profile.arterial_width_m * 0.46 + 4.0;
                    for (sign, end_m) in [(-1.0, station.throat_ends_m.a), (1.0, station.throat_ends_m.b)] {
                        let reach = f64::max(40.0, end_m) + 28.0;
                        for lat_off in [0.0, 26.0, -26.0, 48.0, -48.0] {
                            let wx = station.hub[0] + station.u[0] * sign * reach + station.l[0] * lat_off;
                            let wy = station.hub[1] + station.u[1] * sign * reach + station.l[1] * lat_off;
                            if !ctx.is_dry(wx, wy, 2.0) {
                                continue;
                            }
                            if on_station_footprint(Some(station), wx, wy, half_pad, false) {
                                continue;
                            }
                            throat_waypoints.push([wx, wy]);
                        }
                    }
                    let mut best_bypass: Option<BestBypass> = None;
                    for &small_idx in comp {
                        let pts_s = &self.raw_lines[small_idx].pts;
                        let sample_s: [Pt; 2] = [pts_s[0], pts_s[pts_s.len() - 1]];
                        for ps in sample_s {
                            for &wp in &throat_waypoints {
                                let d1 = crate::math::len2(wp[0] - ps[0], wp[1] - ps[1]);
                                if d1 > base_radius_m * 0.9 || best_bypass.as_ref().is_some_and(|bb| d1 >= bb.score) {
                                    continue;
                                }
                                if Self::segment_crosses_ocean_or_lake(ctx, ps, wp) {
                                    continue;
                                }
                                if Self::segment_hits_station(ctx, ps, wp, half_pad) {
                                    continue;
                                }
                                let r1 = if Self::segment_crosses_river(ctx, ps, wp) { 160.0 } else { 0.0 };
                                for &main_idx in primary {
                                    let pts_m = &self.raw_lines[main_idx].pts;
                                    for j in 0..pts_m.len().saturating_sub(1) {
                                        let m0 = pts_m[j];
                                        let m1 = pts_m[j + 1];
                                        let sdx = m1[0] - m0[0];
                                        let sdy = m1[1] - m0[1];
                                        let l2 = sdx * sdx + sdy * sdy;
                                        if l2 < 1e-4 {
                                            continue;
                                        }
                                        let u = f64::max(0.0, f64::min(1.0, ((wp[0] - m0[0]) * sdx + (wp[1] - m0[1]) * sdy) / l2));
                                        let jx = m0[0] + u * sdx;
                                        let jy = m0[1] + u * sdy;
                                        let d2 = crate::math::len2(jx - wp[0], jy - wp[1]);
                                        let score = d1 + d2 + r1 + if Self::segment_crosses_river(ctx, wp, [jx, jy]) { 160.0 } else { 0.0 };
                                        if best_bypass.as_ref().is_some_and(|bb| score >= bb.score) {
                                            continue;
                                        }
                                        if Self::segment_crosses_ocean_or_lake(ctx, wp, [jx, jy]) {
                                            continue;
                                        }
                                        if Self::segment_hits_station(ctx, wp, [jx, jy], half_pad) {
                                            continue;
                                        }
                                        best_bypass = Some(BestBypass { a: ps, wp, b: [jx, jy], score });
                                    }
                                }
                            }
                        }
                    }
                    if let Some(bb) = best_bypass {
                        let before = self.raw_lines.len();
                        let before_br = self.emitted_bridges.len();
                        self.add_line(ctx, CityStreetTier::Arterial, vec![bb.a, bb.wp, bb.b], profile.arterial_width_m * 0.92, true, false, true);
                        if self.raw_lines.len() > before || self.emitted_bridges.len() > before_br {
                            linked_any = true;
                        }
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
        gates.sort_by(|&a, &b| crate::ord(align(a) - align(b)));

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
