//! Stage 1 of station layout: builds the station frame, traffic plan, stretch requirements, and platform faces.

use super::layout_context::{
    FreightTracks, GoodsChoice, GoodsSizes, StationFeatures, StationGround, StationLayoutContext, StationThroats,
};
use super::platform_faces::{lay_bays, lay_goods_run_round, lay_terminus_faces, lay_through_faces, FaceGeometry};
use super::station_calls::{end_of, station_calls, station_goods_tonnes_per_day, StationLayoutInput};
use super::layout_types::{StationEnd, AB};
use crate::core::{plan_station, DirCounts, RailEraParams, StationCall, StationPlan, StationSite, VICTORIAN_RAIL_PARAMS};
use crate::gen::city::geom_helpers::Pt;

/// Refuge loops requested by the stretches leaving the station (plan rule 11), per outgoing direction.
fn refuge_loops_asked(input: &StationLayoutInput<'_>, terminus: bool, axis_rad: f64) -> DirCounts {
    let mut refuge_asked = DirCounts { a_to_b: 0.0, b_to_a: 0.0 };
    if let Some(sc) = input.stretch_capacity {
        let mut seen: Vec<(u32, bool)> = Vec::new();
        for ap in input.approaches {
            let c = match sc(ap.route_id) {
                Some(c) => c,
                None => continue,
            };
            if c.refuge_loops_at_ends <= 0.0 || c.refuge_loops_at_ends.is_nan() {
                continue;
            }
            // true: aToB.
            let dir_a_to_b = if terminus { false } else { end_of(ap.bearing_rad, axis_rad) == StationEnd::B };
            let key = (ap.route_id, dir_a_to_b);
            if seen.contains(&key) {
                continue;
            }
            seen.push(key);
            if dir_a_to_b {
                refuge_asked.a_to_b = f64::max(refuge_asked.a_to_b, c.refuge_loops_at_ends);
            } else {
                refuge_asked.b_to_a = f64::max(refuge_asked.b_to_a, c.refuge_loops_at_ends);
            }
        }
    }
    refuge_asked
}

/// Whether each throat end is double track (plan rule 13): double unless every stretch meeting it is single track.
fn double_track_ends(input: &StationLayoutInput<'_>, terminus: bool, axis_rad: f64) -> AB<bool> {
    let mut double_at = AB { a: true, b: true };
    if let Some(sc) = input.stretch_capacity {
        let mut seen = AB { a: false, b: false };
        let mut any_double = AB { a: false, b: false };
        for ap in input.approaches {
            let c = match sc(ap.route_id) {
                Some(c) => c,
                None => continue,
            };
            let end = if terminus { StationEnd::A } else { end_of(ap.bearing_rad, axis_rad) };
            match end {
                StationEnd::A => {
                    seen.a = true;
                    if !c.single_track {
                        any_double.a = true;
                    }
                }
                StationEnd::B => {
                    seen.b = true;
                    if !c.single_track {
                        any_double.b = true;
                    }
                }
            }
        }
        if seen.a {
            double_at.a = any_double.a;
        }
        if seen.b {
            double_at.b = any_double.b;
        }
        if terminus {
            double_at.b = double_at.a;
        }
    }
    double_at
}

/// Computes the station's daily goods volume, its service calls, and the core station plan.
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

impl<'s, 'a> StationLayoutContext<'s, 'a> {
    /// Stage 1: initializes the layout context from `input` and lays all platform faces and lanes.
    pub(super) fn lay_platform_tracks(input: &'s StationLayoutInput<'a>) -> Self {
        let mut st = Self::unlaid(input);
        st.lay_platform_faces();
        st
    }

    /// Initializes the layout context with the station's frame, traffic plan, and spacing constants.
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
        StationLayoutContext {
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

    /// Lays platform faces and lanes for a through station or terminus, setting platform and zone extents.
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
        // Throats: plain track beyond the platforms, then the turnouts.
        let p2p = self.p2p;
        self.plat_end_a = plat_end_a;
        self.plat_end_b = plat_end_b;
        self.zone_a = plat_end_a + p2p;
        self.zone_b = if terminus { plat_end_b } else { plat_end_b + p2p };
    }

    /// Running-line lateral offsets at `end`: `[+d/2, -d/2]` for double track, `[0]` for single track.
    pub(super) fn run_ys_at(&self, end: StationEnd) -> Vec<f64> {
        if self.double_at_end(end) {
            vec![self.d / 2.0, -self.d / 2.0]
        } else {
            vec![0.0]
        }
    }

    /// Whether throat `end` is double track.
    pub(super) fn double_at_end(&self, end: StationEnd) -> bool {
        match end {
            StationEnd::A => self.double_at.a,
            StationEnd::B => self.double_at.b,
        }
    }

    /// Water predicate at `(x, y)` with margin `m` (falls back to `input.is_wet`).
    pub(super) fn is_water(&self, x: f64, y: f64, m: f64) -> bool {
        match self.input.is_water {
            Some(f) => f(x, y, m),
            None => (self.input.is_wet)(x, y, m),
        }
    }

    /// Outermost platform extent `|s|` at `end`.
    pub(super) fn plat_end(&self, end: StationEnd) -> f64 {
        if end == StationEnd::A {
            self.plat_end_a
        } else {
            self.plat_end_b
        }
    }

    /// Platform zone edge `|s|` at `end` (platform end plus plain-track clearance).
    pub(super) fn zone_of(&self, end: StationEnd) -> f64 {
        if end == StationEnd::A {
            self.zone_a
        } else {
            self.zone_b
        }
    }
}
