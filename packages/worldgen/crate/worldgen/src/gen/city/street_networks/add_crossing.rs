//! Port of packages/generator/src/city/street-networks/add-crossing.ts.

use std::f64::consts::PI;

use super::add_line_body::raw_line;
use super::connect_point_to_main_road_network::ConnectOptions;
use super::generate_street_network::{CrossingEnd, RailHit, StreetNetworkState};
use super::raw_street_line::{GatePoint, RailAnchorMode, RailStationAnchor, RawStreetLine};
use crate::core::{CityRailCrossing, CityStreetTier};
use crate::gen::city::geom_helpers::{segment_intersection, Pt};
use crate::gen::city::landmarks::rail_station_building;
use crate::gen::city::site_context::{CitySiteContext, RailStationMode};
use crate::gen::city::station_layout::{on_station_street_block, STATION_TRACK_DRAW_WIDTH_M};
use crate::gen::city::style_profiles::SubsurfaceFlavor;
use fmg_js::math;

impl StreetNetworkState {
    /// Part of `generateStreetNetwork`: `railAnchor`, `yardRoadLines`, `uniqueGates`,
    /// `minCrossingAngleRad`, `crossings` and what goes with them (gate avenues, harbor promenade,
    /// station tracks and approach, hub avenues, connectivity, gate de-duplication).
    pub(crate) fn add_crossing_part(&mut self, ctx: &CitySiteContext) {
        let profile = self.profile;
        let (cx, cy) = (self.cx, self.cy);
        // Subsurface extras for styles with subterranean flavor if not already emitted
        if profile.subsurface_flavor == SubsurfaceFlavor::Kiva || profile.subsurface_flavor == SubsurfaceFlavor::Burrow {
            self.add_spoke(
                ctx,
                self.contour_angle_rad + PI * 0.25,
                0.0,
                self.base_radius_m * 0.55,
                CityStreetTier::Subterranean,
                profile.alley_width_m,
                0.0,
                true,
            );
        }
        // 5. Real Regional Highway Gate Avenues.
        for gate in &ctx.road_gate_entries {
            let ux = math::cos(gate.angle_rad);
            let uy = math::sin(gate.angle_rad);
            // Overlap outward across the urban hull handoff boundary while staying dry for a 0.0 px seamless handoff
            let mut overlap_m = 28.0;
            while overlap_m > 4.0 && !ctx.is_dry(gate.pos[0] + ux * overlap_m, gate.pos[1] + uy * overlap_m, 1.0) {
                overlap_m -= 6.0;
            }
            let outer_overlap_pt: Pt = [gate.pos[0] + ux * overlap_m, gate.pos[1] + uy * overlap_m];
            let w = fmg_js::max(profile.arterial_width_m, gate.width_m);

            // For orthogonal rectangular East Asian / CardinalWard grids, route oblique gates onto
            // the outer perimeter boulevard (or along an orthogonal L-dogleg), NEVER slashing a
            // diagonal highway chord across interior courtyard blocks!
            if self.is_rect_grid {
                let dx = gate.pos[0] - cx;
                let dy = gate.pos[1] - cy;
                let lx = dx * self.cos_a + dy * self.sin_a;
                let ly = -dx * self.sin_a + dy * self.cos_a;
                let clamped_x = lx.clamp(-self.rect_half_w, self.rect_half_w);
                let clamped_y = ly.clamp(-self.rect_half_h, self.rect_half_h);
                // Project onto nearest edge of the outer rectangular perimeter boulevard
                let d_x = (self.rect_half_w - clamped_x.abs()).abs();
                let d_y = (self.rect_half_h - clamped_y.abs()).abs();
                let perim_pt = if lx.abs() > self.rect_half_w || ly.abs() > self.rect_half_h {
                    self.rot_pt(clamped_x, clamped_y)
                } else if d_x <= d_y {
                    self.rot_pt(if lx >= 0.0 { self.rect_half_w } else { -self.rect_half_w }, ly)
                } else {
                    self.rot_pt(lx, if ly >= 0.0 { self.rect_half_h } else { -self.rect_half_h })
                };
                if !Self::segment_crosses_ocean_or_lake(ctx, gate.pos, perim_pt)
                    && ctx.is_dry(perim_pt[0], perim_pt[1], 0.5)
                {
                    let mut pts = vec![outer_overlap_pt, gate.pos];
                    if math::hypot2(perim_pt[0] - gate.pos[0], perim_pt[1] - gate.pos[1]) > 4.0 {
                        pts.push(perim_pt);
                    }
                    self.add_line(ctx, CityStreetTier::Arterial, pts, w, true, false, true);
                } else {
                    // Fallback orthogonal L-dogleg to nearest cardinal axis (never diagonal!)
                    let elbow = if lx.abs() >= ly.abs() { self.rot_pt(lx, 0.0) } else { self.rot_pt(0.0, ly) };
                    let pts = if ctx.is_dry(elbow[0], elbow[1], 1.0)
                        && !Self::segment_crosses_ocean_or_lake(ctx, gate.pos, elbow)
                    {
                        vec![outer_overlap_pt, gate.pos, elbow]
                    } else {
                        vec![outer_overlap_pt, gate.pos]
                    };
                    self.add_line(ctx, CityStreetTier::Arterial, pts, w, true, false, true);
                }
                self.gate_points.push(GatePoint { pos: gate.pos, angle_rad: gate.angle_rad });
                continue;
            }

            // Cast inward along the gate ray toward `center` to find the first real emitted arterial/causeway.
            let comps = self.compute_main_road_components();
            let inward_end: Pt = [cx, cy];
            let mut best_ray_hit: Option<(Pt, f64)> = None;
            for &li in &comps.primary_component {
                let line = &self.raw_lines[li];
                if line.tier != CityStreetTier::Arterial && line.tier != CityStreetTier::Causeway {
                    continue;
                }
                for pi in 0..line.pts.len().saturating_sub(1) {
                    let a = line.pts[pi];
                    let b = line.pts[pi + 1];
                    let Some(hit) = segment_intersection(gate.pos[0], gate.pos[1], inward_end[0], inward_end[1], a[0], a[1], b[0], b[1])
                    else {
                        continue;
                    };
                    if hit.t >= 0.0 && hit.t <= 1.0 && best_ray_hit.is_none_or(|(_, t)| hit.t < t) {
                        best_ray_hit = Some(([hit.x, hit.y], hit.t));
                    }
                }
            }

            match best_ray_hit {
                Some((pt, _)) if !Self::segment_crosses_ocean_or_lake(ctx, gate.pos, pt) => {
                    // Terminate EXACTLY on the receiving ring/arterial centerline
                    self.add_line(ctx, CityStreetTier::Arterial, vec![outer_overlap_pt, gate.pos, pt], w, true, false, true);
                    self.radial_arterial_rays.push((gate.angle_rad, math::hypot2(gate.pos[0] - cx, gate.pos[1] - cy)));
                }
                _ => {
                    // No direct inward ray intersection: join nearest main arterial
                    self.connect_point_to_main_road_network(
                        ctx,
                        gate.pos,
                        CityStreetTier::Arterial,
                        w,
                        ConnectOptions {
                            allow_station: Some(true),
                            edge_offset_m: Some(0.0),
                            skip_dist_m: Some(0.0),
                            prepend_pts: Some(vec![outer_overlap_pt]),
                        },
                    );
                }
            }
            self.gate_points.push(GatePoint { pos: gate.pos, angle_rad: gate.angle_rad });
        }
        // 6. Harbor waterfront promenade hugging the real shoreline & linking cleanly to main paved network
        if let Some(hw) = &ctx.harbor_waterfront {
            let wn = hw.water_normal;
            let prom_anchor: Pt = [hw.anchor_point[0] - wn[0] * 16.0, hw.anchor_point[1] - wn[1] * 16.0];
            self.connect_point_to_main_road_network(
                ctx,
                prom_anchor,
                CityStreetTier::Arterial,
                profile.arterial_width_m,
                ConnectOptions { allow_station: Some(true), edge_offset_m: Some(0.0), skip_dist_m: Some(12.0), prepend_pts: None },
            );
            let prom_pts: Vec<Pt> = hw.shore_arc.iter().map(|&[px, py]| [px - wn[0] * 16.0, py - wn[1] * 16.0]).collect();
            self.add_line(ctx, CityStreetTier::Arterial, prom_pts, profile.arterial_width_m, true, false, true);
        }
        // 7. The station's tracks, its yard roads, and the station approach from the forecourt.
        if let (Some(rail_hub), Some(station)) = (ctx.transit_hubs.rail_hub_meters, ctx.station.as_ref()) {
            let anchor_pos: Pt = [rail_hub[0], rail_hub[1]];
            let is_through = ctx.transit_hubs.rail_is_through;
            let mode = if ctx.rail_station_mode == RailStationMode::Central {
                RailAnchorMode::Central
            } else if is_through {
                RailAnchorMode::Through
            } else {
                RailAnchorMode::Terminus
            };
            let side_normal: Pt = [station.l[0] * station.town_side, station.l[1] * station.town_side];
            self.rail_anchor = Some(RailStationAnchor { pos: anchor_pos, angle_rad: station.axis_rad, is_through, mode, side_normal });

            for (i, t) in station.tracks.iter().enumerate() {
                let freight = if station.freight_tracks.contains(&i) { Some(true) } else { None };
                self.raw_lines.push(RawStreetLine {
                    tier: CityStreetTier::RailSpur,
                    pts: t.pts.clone(),
                    width_m: STATION_TRACK_DRAW_WIDTH_M,
                    freight,
                    rail_crossing: None,
                    carries: None,
                });
            }
            for r in &station.yard_roads {
                self.yard_road_lines.push(self.raw_lines.len());
                self.raw_lines.push(raw_line(CityStreetTier::Secondary, r.clone(), 6.0));
            }
            // Forecourt: in front of the station building.
            let forecourt = rail_station_building(ctx).map(|b| b.forecourt).unwrap_or(anchor_pos);
            self.connect_point_to_main_road_network(
                ctx,
                forecourt,
                CityStreetTier::Arterial,
                if mode == RailAnchorMode::Central { profile.arterial_width_m * 1.25 } else { profile.arterial_width_m },
                ConnectOptions { allow_station: Some(true), edge_offset_m: Some(0.0), skip_dist_m: Some(12.0), prepend_pts: None },
            );
        }
        // 8. Dedicated Skyport & Teleportation Precinct entrance avenues.
        if let Some(h) = ctx.transit_hubs.skyport_hub_meters {
            self.connect_point_to_main_road_network(
                ctx,
                h,
                CityStreetTier::Arterial,
                profile.arterial_width_m * 0.92,
                ConnectOptions { allow_station: Some(true), edge_offset_m: Some(0.0), skip_dist_m: Some(12.0), prepend_pts: None },
            );
        }
        if let Some(h) = ctx.transit_hubs.teleport_hub_meters {
            self.connect_point_to_main_road_network(
                ctx,
                h,
                CityStreetTier::Arterial,
                profile.arterial_width_m * 0.92,
                ConnectOptions { allow_station: Some(true), edge_offset_m: Some(0.0), skip_dist_m: Some(12.0), prepend_pts: None },
            );
        }
        // 8b. Ensure all arterial / causeway pieces form a single connected main road network.
        self.ensure_main_road_connectivity(ctx);
        // 9. Flush any final bank-snapped bridges collected from dry-river-dry road crossings
        self.flush_new_bridges();
        // Deduplicate nearby gate points
        let mut unique_gates: Vec<GatePoint> = Vec::new();
        for g in &self.gate_points {
            if !unique_gates.iter().any(|u| math::hypot2(u.pos[0] - g.pos[0], u.pos[1] - g.pos[1]) < 40.0) {
                unique_gates.push(*g);
            }
        }
        self.unique_gates = unique_gates;
        // Streets and the railway (owner 2026-11-25): see the TS.
        self.min_crossing_angle_rad = (30.0 * PI) / 180.0;
    }

    /// `addCrossing`: a crossing of a street (`carried`: its tier and width) over the railway, from
    /// `from` to `to` along the street, drawn over it.
    pub(crate) fn add_crossing(
        &mut self,
        ctx: &CitySiteContext,
        from: Pt,
        to: Pt,
        carried_tier: CityStreetTier,
        carried_width_m: f64,
        bridge: bool,
        rails: &[RailHit],
    ) {
        let span = math::hypot2(to[0] - from[0], to[1] - from[1]);
        if span < 1e-6 {
            return;
        }
        let ux = (to[0] - from[0]) / span;
        let uy = (to[1] - from[1]) / span;
        let station = ctx.station.as_ref();
        let mut width = if bridge { carried_width_m + 2.0 } else { carried_width_m };
        let blocked = |p: Pt, half: f64| -> bool { station.is_some_and(|st| on_station_street_block(st, p[0], p[1], half)) };
        let mut abut_from = if bridge { 3.0 } else { 0.5 };
        let mut abut_to = abut_from;
        while abut_from > 0.0 && blocked([from[0] - ux * abut_from, from[1] - uy * abut_from], width / 2.0 + 0.5) {
            abut_from -= 0.5;
        }
        while abut_to > 0.0 && blocked([to[0] + ux * abut_to, to[1] + uy * abut_to], width / 2.0 + 0.5) {
            abut_to -= 0.5;
        }
        if bridge && (blocked(from, width / 2.0 + 0.5) || blocked(to, width / 2.0 + 0.5)) {
            width = carried_width_m;
        }
        let made = self.crossings.len();
        self.crossings.push(RawStreetLine {
            tier: carried_tier,
            pts: vec![[from[0] - ux * abut_from, from[1] - uy * abut_from], [to[0] + ux * abut_to, to[1] + uy * abut_to]],
            width_m: width,
            freight: None,
            rail_crossing: Some(if bridge { CityRailCrossing::Bridge } else { CityRailCrossing::Level }),
            carries: Some(carried_tier),
        });
        self.crossing_ends.push(CrossingEnd { lines: (made..self.crossings.len()).collect(), from, to });
        if bridge {
            return;
        }
        for r in rails {
            let h = carried_width_m / 2.0 + 0.6;
            self.crossings.push(RawStreetLine {
                tier: carried_tier,
                pts: vec![[r.at[0] - r.dir[0] * h, r.at[1] - r.dir[1] * h], [r.at[0] + r.dir[0] * h, r.at[1] + r.dir[1] * h]],
                width_m: STATION_TRACK_DRAW_WIDTH_M,
                freight: None,
                rail_crossing: Some(CityRailCrossing::Rails),
                carries: Some(carried_tier),
            });
            let last = self.crossings.len() - 1;
            self.crossing_ends.last_mut().unwrap().lines.push(last);
        }
    }
}
