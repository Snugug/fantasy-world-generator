//! Post-pattern transit hub avenues, harbor promenade, station tracks, gate deduplication, and railway crossing geometry.

use super::street_primitives::Spoke;
use std::f64::consts::PI;

use super::connect_point_to_main_road_network::ConnectOptions;
use super::generate_street_network::{CrossingEnd, RailHit, StreetNetworkState};
use super::raw_street_line::{GatePoint, RailAnchorMode, RailStationAnchor, RawStreetLine};
use super::street_line_emitter::{raw_line, LineLimits};
use crate::core::{CityRailCrossing, CityStreetTier};
use crate::gen::city::geom_helpers::Pt;
use crate::gen::city::landmarks::rail_station_building;
use crate::gen::city::site_context::{CitySiteContext, RailStationMode};
use crate::gen::city::station_layout::{on_station_street_block, StationLayout, STATION_TRACK_DRAW_WIDTH_M};
use crate::gen::city::style_profiles::SubsurfaceFlavor;

/// The street a rail crossing carries: its tier and its width.
#[derive(Clone, Copy)]
pub(crate) struct CarriedStreet {
    pub(crate) tier: CityStreetTier,
    pub(crate) width_m: f64,
}

impl StreetNetworkState {
    /// Subsurface extras for styles with subterranean flavor if not already emitted.
    fn add_subsurface_spoke(&mut self, ctx: &CitySiteContext) {
        let profile = self.profile;
        if profile.subsurface_flavor == SubsurfaceFlavor::Kiva || profile.subsurface_flavor == SubsurfaceFlavor::Burrow {
            self.add_spoke(
                ctx,
                Spoke {
                    angle: self.contour_angle_rad + PI * 0.25, r_start: 0.0, r_end: self.base_radius_m * 0.55,
                    curve_amt: 0.0,
                },
                CityStreetTier::Subterranean, profile.alley_width_m, true,
            );
        }
    }

    /// Harbor waterfront promenade hugging the real shoreline & linking cleanly to main paved network.
    fn add_harbor_promenade(&mut self, ctx: &CitySiteContext) {
        let profile = self.profile;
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
            self.add_line(ctx, CityStreetTier::Arterial, prom_pts, profile.arterial_width_m, LineLimits {
                check_dry: true, clip_to_city: false, allow_station: true,
            });
        }
    }

    /// Emits station tracks, yard roads, and the arterial approach from the station forecourt.
    fn add_station_lines(&mut self, ctx: &CitySiteContext, rail_hub: Pt, station: &StationLayout) {
        let profile = self.profile;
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

    /// Emits a dedicated skyport or teleportation precinct entrance avenue.
    fn add_hub_avenue(&mut self, ctx: &CitySiteContext, h: Pt) {
        let profile = self.profile;
        self.connect_point_to_main_road_network(
            ctx,
            h,
            CityStreetTier::Arterial,
            profile.arterial_width_m * 0.92,
            ConnectOptions { allow_station: Some(true), edge_offset_m: Some(0.0), skip_dist_m: Some(12.0), prepend_pts: None },
        );
    }

    /// Returns gate points with duplicates closer than 40 m removed.
    fn deduplicated_gates(&self) -> Vec<GatePoint> {
        let mut unique_gates: Vec<GatePoint> = Vec::new();
        for g in &self.gate_points {
            if !unique_gates.iter().any(|u| crate::math::len2(u.pos[0] - g.pos[0], u.pos[1] - g.pos[1]) < 40.0) {
                unique_gates.push(*g);
            }
        }
        unique_gates
    }

    /// Connects regional highway gates, harbor promenade, rail station, and skyport/teleport hubs
    /// into the main road network, flushes bridges, and deduplicates gate points.
    pub(crate) fn connect_gates_and_transit_hubs(&mut self, ctx: &CitySiteContext) {
        self.add_subsurface_spoke(ctx);
        for gate in &ctx.road_gate_entries {
            self.add_gate_avenue(ctx, gate);
        }
        self.add_harbor_promenade(ctx);
        if let (Some(rail_hub), Some(station)) = (ctx.transit_hubs.rail_hub_meters, ctx.station.as_ref()) {
            self.add_station_lines(ctx, rail_hub, station);
        }
        if let Some(h) = ctx.transit_hubs.skyport_hub_meters {
            self.add_hub_avenue(ctx, h);
        }
        if let Some(h) = ctx.transit_hubs.teleport_hub_meters {
            self.add_hub_avenue(ctx, h);
        }
        self.ensure_main_road_connectivity(ctx);
        self.flush_new_bridges();
        self.unique_gates = self.deduplicated_gates();
        self.min_crossing_angle_rad = (30.0 * PI) / 180.0;
    }

    /// Emits a rail crossing (overbridge or level crossing plus rail bars) carrying a street from
    /// `from` to `to` across railway tracks.
    pub(crate) fn add_crossing(
        &mut self,
        ctx: &CitySiteContext,
        from: Pt,
        to: Pt,
        carried: CarriedStreet,
        bridge: bool,
        rails: &[RailHit],
    ) {
        let CarriedStreet { tier: carried_tier, width_m: carried_width_m } = carried;
        let span = crate::math::len2(to[0] - from[0], to[1] - from[1]);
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
