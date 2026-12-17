//! Port of packages/generator/src/city/station-layout/lay-platform-tracks.ts.

use super::fan_at::EndFan;
use super::layout_station_once_args::LayoutStationOnce;
use super::platform_faces::{lay_bays, lay_goods_run_round, lay_terminus_faces, lay_through_faces, FaceGeometry};
use super::station_calls::{station_calls, station_goods_tonnes_per_day, Lane, PlatformBox, StationLayoutInput};
use super::station_layout::{StationEnd, StationGoodsLayout, AB};
use super::stretch_asks::{double_track_ends, refuge_loops_asked};
use crate::core::{plan_station, StationSite, VICTORIAN_RAIL_PARAMS};
use crate::gen::city::geom_helpers::{Pt, SegmentClearanceGrid};


impl<'s, 'a> LayoutStationOnce<'s, 'a> {
    /// Part of `layoutStationOnce`: `params`, `settlement`, `hub`, `terminus`, `axisRad`, `u` and what
    /// goes with them. The constructor of the state (every later part's locals start empty).
    pub fn lay_platform_tracks(input: &'s StationLayoutInput<'a>) -> Self {
        let params = *input.params.unwrap_or(&VICTORIAN_RAIL_PARAMS);
        let settlement = input.settlement;
        let hub = input.hub;
        let terminus = input.terminus;
        let axis_rad = input.axis_rad;
        let u: Pt = [f64::cos(axis_rad), f64::sin(axis_rad)];
        let l: Pt = [-u[1], u[0]];
        let town_side: f64 = if input.town_normal[0] * l[0] + input.town_normal[1] * l[1] >= 0.0 { 1.0 } else { -1.0 };
        let far_side = -town_side;
        let goods_tonnes_per_day = station_goods_tonnes_per_day(settlement);
        let calls = station_calls(
            settlement,
            input.rail_services,
            input.route_ends,
            input.approaches,
            axis_rad,
            terminus,
            goods_tonnes_per_day,
            &params,
            input.main_line_service_ids,
        );
        // Rule 9b measures from the station to the quays; rule 11's refuge loops come from the stretches
        // out of the station, each for the direction leaving by the end that stretch comes in at.
        let quay_distance_m = input.goods_target.map(|g| crate::math::len2(g[0] - hub[0], g[1] - hub[1]));
        let refuge_asked = refuge_loops_asked(input, terminus, axis_rad);
        let plan = plan_station(
            &calls,
            goods_tonnes_per_day,
            &params,
            &StationSite { quay_distance_m, refuge_loops: Some(refuge_asked) },
        );
        let d = params.track_spacing_m;
        let n_turn = params.station_turnout_n;
        let len_l = plan.platform_length_m;
        let side_edge = f64::max(0.5, (params.side_platform_track_spacing_m - params.side_platform_width_m) / 2.0);
        let side_w = params.side_platform_width_m;
        let island_sp = params.island_platform_track_spacing_m;
        let island_edge = f64::max(0.5, (island_sp - params.island_platform_width_m) / 2.0);
        let ladder_gap = n_turn * d;
        let mut lanes: Vec<Lane> = Vec::new();
        let mut boxes: Vec<PlatformBox> = Vec::new();
        let half_l = len_l / 2.0;
        // Each throat end takes the track of the stretch(es) it meets (rule 13).
        let double_at = double_track_ends(input, terminus, axis_rad);
        let double_track = double_at.a && double_at.b;
        let geo = (island_sp, island_edge, side_edge, side_w, d);
        // Buffer stops' s at a terminus, and the extents of the platform zone at each end.
        let g = FaceGeometry { d, half_l, len_l, side_edge, island_sp, town_side, far_side };
        let mut plat_end_a = half_l;
        let mut plat_end_b = half_l;
        if !terminus {
            lay_through_faces(&mut lanes, &mut boxes, &plan, geo, &g);
            let bay_ends: Vec<StationEnd> =
                [(plan.bays.a, StationEnd::A), (plan.bays.b, StationEnd::B)].into_iter().filter(|&(n, _)| n > 0.0).map(|(_, e)| e).collect();
            if !bay_ends.is_empty() {
                let ends = lay_bays(&mut lanes, &mut boxes, &plan, &g, &bay_ends);
                (plat_end_a, plat_end_b) = (ends.a, ends.b);
            } else if plan.run_round_for.turnback {
                lay_goods_run_round(&mut lanes, &boxes, &g);
            }
        } else {
            plat_end_b = lay_terminus_faces(&mut lanes, &mut boxes, &plan, geo, &g, double_at.a);
        }
        // ---- Throats: plain track beyond the platforms, then the turnouts.
        let goods = plan.goods;
        let p2p = params.platform_to_points_m;
        let zone_a = plat_end_a + p2p;
        let zone_b = if terminus { plat_end_b } else { plat_end_b + p2p };
        LayoutStationOnce {
            input,
            params,
            hub,
            terminus,
            axis_rad,
            u,
            l,
            town_side,
            far_side,
            goods_tonnes_per_day,
            calls,
            plan,
            d,
            n_turn,
            len_l,
            side_edge,
            side_w,
            island_sp,
            island_edge,
            ladder_gap,
            lanes,
            boxes,
            half_l,
            double_at,
            double_track,
            plat_end_a,
            plat_end_b,
            goods,
            p2p,
            zone_a,
            zone_b,
            tracks_out: Vec::new(),
            rects: Vec::new(),
            lead_reach: AB { a: 0.0, b: 0.0 },
            yard_len: 0.0,
            goods_layout: StationGoodsLayout::None,
            goods_fallback: None,
            sidings: 0,
            goods_train_m: 0.0,
            loop_ramp_m: 0.0,
            loop_len_m: 0.0,
            trip_train_m: 0.0,
            depot_fan_len: 0.0,
            engine_room_m: 0.0,
            depot_yard_len: 0.0,
            depot: None,
            yard_width: 0.0,
            yard_choice: None,
            exchange_choice: None,
            exchange_fallback: None,
            exchange_n: 0,
            exchange_len_m: 0.0,
            fan_a: EndFan::default(),
            fan_b: None,
            xover_len: 0.0,
            throat_a0: 0.0,
            throat_b0: 0.0,
            refuge_x: 0.0,
            refuge_len: 0.0,
            refuge_at_a: 0.0,
            refuge_at_b: 0.0,
            tt_add: 0.0,
            throat_a: 0.0,
            throat_b: 0.0,
            lane_index_to_track: Vec::new(),
            lane_local: Vec::new(),
            straight_a: Vec::new(),
            straight_b: Vec::new(),
            platforms: Vec::new(),
            yard_roads: Vec::new(),
            goods_shed: None,
            branch_tracks: Vec::new(),
            exchange_tracks: Vec::new(),
            exchange_siding_tracks: Vec::new(),
            depot_platforms_from: -1,
            footprint: SegmentClearanceGrid::new(48.0),
            street_cut: SegmentClearanceGrid::new(48.0),
            street_block: SegmentClearanceGrid::new(48.0),
            platform_block: SegmentClearanceGrid::new(48.0),
            footprint_segs: Vec::new(),
            bridge_segs: Vec::new(),
            core_segs: Vec::new(),
            bx0: f64::INFINITY,
            by0: f64::INFINITY,
            bx1: f64::NEG_INFINITY,
            by1: f64::NEG_INFINITY,
            exchange_segs: Vec::new(),
            building: None,
            turntable: None,
            turntable_fallback: None,
            building_side: town_side,
            tracks_before_assign: 0,
            service_paths: Vec::new(),
            local_box: [f64::INFINITY, f64::NEG_INFINITY, f64::INFINITY, f64::NEG_INFINITY],
        }
    }

    /// `runYsAt(end)`.
    pub fn run_ys_at(&self, end: StationEnd) -> Vec<f64> {
        if self.double_at_end(end) {
            vec![self.d / 2.0, -self.d / 2.0]
        } else {
            vec![0.0]
        }
    }

    /// `doubleAt[end]`.
    pub fn double_at_end(&self, end: StationEnd) -> bool {
        match end {
            StationEnd::A => self.double_at.a,
            StationEnd::B => self.double_at.b,
        }
    }

    /// `isWater = input.isWater ?? input.isWet`.
    pub fn is_water(&self, x: f64, y: f64, m: f64) -> bool {
        match self.input.is_water {
            Some(f) => f(x, y, m),
            None => (self.input.is_wet)(x, y, m),
        }
    }

    /// `end === 'a' ? platEndA.now : platEndB.now`.
    pub fn plat_end(&self, end: StationEnd) -> f64 {
        if end == StationEnd::A {
            self.plat_end_a
        } else {
            self.plat_end_b
        }
    }

    /// `end === 'a' ? zoneA.now : zoneB.now` (`zoneOf`).
    pub fn zone_of(&self, end: StationEnd) -> f64 {
        if end == StationEnd::A {
            self.zone_a
        } else {
            self.zone_b
        }
    }
}
