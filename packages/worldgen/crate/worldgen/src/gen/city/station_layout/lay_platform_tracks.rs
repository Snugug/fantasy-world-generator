//! Port of packages/generator/src/city/station-layout/lay-platform-tracks.ts.

use super::layout_station_once_args::LayoutStationOnce;
use super::platform_faces::{lay_bays, lay_goods_run_round, lay_terminus_faces, lay_through_faces, FaceGeometry};
use super::station_calls::{station_calls, station_goods_tonnes_per_day, StationLayoutInput};
use super::station_layout::StationEnd;
use super::station_state::{FreightTracks, GoodsChoice, GoodsSizes, StationFeatures, StationGround, StationThroats};
use super::stretch_asks::{double_track_ends, refuge_loops_asked};
use crate::core::{plan_station, RailEraParams, StationCall, StationPlan, StationSite, VICTORIAN_RAIL_PARAMS};
use crate::gen::city::geom_helpers::Pt;


/// The station's goods a day, its calls and the plan made for them.
fn station_traffic_plan(input: &StationLayoutInput, params: &RailEraParams) -> (f64, Vec<StationCall>, StationPlan) {
    let settlement = input.settlement;
    let (hub, terminus, axis_rad) = (input.hub, input.terminus, input.axis_rad);
    let goods_tonnes_per_day = station_goods_tonnes_per_day(settlement);
    let calls = station_calls(
        settlement,
        input.rail_services,
        input.route_ends,
        input.approaches,
        axis_rad,
        terminus,
        goods_tonnes_per_day,
        params,
        input.main_line_service_ids,
    );
    // Rule 9b measures from the station to the quays; rule 11's refuge loops come from the stretches
    // out of the station, each for the direction leaving by the end that stretch comes in at.
    let quay_distance_m = input.goods_target.map(|g| crate::math::len2(g[0] - hub[0], g[1] - hub[1]));
    let refuge_asked = refuge_loops_asked(input, terminus, axis_rad);
    let plan = plan_station(
        &calls,
        goods_tonnes_per_day,
        params,
        &StationSite { quay_distance_m, refuge_loops: Some(refuge_asked) },
    );
    (goods_tonnes_per_day, calls, plan)
}

impl<'s, 'a> LayoutStationOnce<'s, 'a> {
    /// Part of `layoutStationOnce`: `params`, `settlement`, `hub`, `terminus`, `axisRad`, `u` and what
    /// goes with them. The constructor of the state (every later part's locals start empty).
    pub fn lay_platform_tracks(input: &'s StationLayoutInput<'a>) -> Self {
        let mut st = Self::unlaid(input);
        st.lay_platform_faces();
        st
    }

    /// The state with the station's frame, plan and dimensions, and nothing laid.
    fn unlaid(input: &'s StationLayoutInput<'a>) -> Self {
        let params = *input.params.unwrap_or(&VICTORIAN_RAIL_PARAMS);
        let terminus = input.terminus;
        let axis_rad = input.axis_rad;
        let u: Pt = [f64::cos(axis_rad), f64::sin(axis_rad)];
        let l: Pt = [-u[1], u[0]];
        let town_side: f64 = if input.town_normal[0] * l[0] + input.town_normal[1] * l[1] >= 0.0 { 1.0 } else { -1.0 };
        let (goods_tonnes_per_day, calls, plan) = station_traffic_plan(input, &params);
        let d = params.track_spacing_m;
        let n_turn = params.station_turnout_n;
        let len_l = plan.platform_length_m;
        let island_sp = params.island_platform_track_spacing_m;
        let half_l = len_l / 2.0;
        // Each throat end takes the track of the stretch(es) it meets (rule 13).
        let double_at = double_track_ends(input, terminus, axis_rad);
        LayoutStationOnce {
            input,
            params,
            hub: input.hub,
            terminus,
            axis_rad,
            u,
            l,
            town_side,
            far_side: -town_side,
            goods_tonnes_per_day,
            calls,
            goods: plan.goods,
            plan,
            d,
            n_turn,
            len_l,
            side_edge: f64::max(0.5, (params.side_platform_track_spacing_m - params.side_platform_width_m) / 2.0),
            side_w: params.side_platform_width_m,
            island_sp,
            island_edge: f64::max(0.5, (island_sp - params.island_platform_width_m) / 2.0),
            ladder_gap: n_turn * d,
            lanes: Vec::new(),
            boxes: Vec::new(),
            half_l,
            double_at,
            double_track: double_at.a && double_at.b,
            plat_end_a: half_l,
            plat_end_b: half_l,
            p2p: params.platform_to_points_m,
            zone_a: 0.0,
            zone_b: 0.0,
            tracks_out: Vec::new(),
            goods_sizes: GoodsSizes::default(),
            goods_choice: GoodsChoice::none(),
            throats: StationThroats::unlaid(),
            features: StationFeatures::none(town_side),
            freight: FreightTracks::default(),
            ground: StationGround::empty(),
            tracks_before_assign: 0,
            service_paths: Vec::new(),
            local_box: [f64::INFINITY, f64::NEG_INFINITY, f64::INFINITY, f64::NEG_INFINITY],
        }
    }

    /// Lays the platform faces and their tracks, and sets the platform zone's extent at each end.
    fn lay_platform_faces(&mut self) {
        let (d, half_l, len_l, side_edge, island_sp) = (self.d, self.half_l, self.len_l, self.side_edge, self.island_sp);
        let (terminus, town_side, far_side) = (self.terminus, self.town_side, self.far_side);
        let (lanes, boxes, plan) = (&mut self.lanes, &mut self.boxes, &self.plan);
        let geo = (island_sp, self.island_edge, side_edge, self.side_w, d);
        // Buffer stops' s at a terminus, and the extents of the platform zone at each end.
        let g = FaceGeometry { d, half_l, len_l, side_edge, island_sp, town_side, far_side };
        let mut plat_end_a = half_l;
        let mut plat_end_b = half_l;
        if !terminus {
            lay_through_faces(lanes, boxes, plan, geo, &g);
            let bay_ends: Vec<StationEnd> =
                [(plan.bays.a, StationEnd::A), (plan.bays.b, StationEnd::B)].into_iter().filter(|&(n, _)| n > 0.0).map(|(_, e)| e).collect();
            if !bay_ends.is_empty() {
                let ends = lay_bays(lanes, boxes, plan, &g, &bay_ends);
                (plat_end_a, plat_end_b) = (ends.a, ends.b);
            } else if plan.run_round_for.turnback {
                lay_goods_run_round(lanes, boxes, &g);
            }
        } else {
            plat_end_b = lay_terminus_faces(lanes, boxes, plan, geo, &g, self.double_at.a);
        }
        // ---- Throats: plain track beyond the platforms, then the turnouts.
        let p2p = self.p2p;
        self.plat_end_a = plat_end_a;
        self.plat_end_b = plat_end_b;
        self.zone_a = plat_end_a + p2p;
        self.zone_b = if terminus { plat_end_b } else { plat_end_b + p2p };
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
