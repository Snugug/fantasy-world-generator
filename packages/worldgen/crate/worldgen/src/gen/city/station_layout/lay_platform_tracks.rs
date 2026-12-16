//! Port of packages/generator/src/city/station-layout/lay-platform-tracks.ts.

use super::fan_at::EndFan;
use super::layout_station_once_args::LayoutStationOnce;
use super::station_calls::{
    end_of, station_calls, station_goods_tonnes_per_day, Lane, LaneRelease, PlatformBox, StationLayoutInput,
};
use super::station_layout::{StationEnd, StationGoodsLayout, StationPlatformKind, StationTrackRole, AB};
use crate::core::{plan_station, DirCounts, StationSite, VICTORIAN_RAIL_PARAMS};
use crate::gen::city::geom_helpers::{Pt, SegmentClearanceGrid};
use libm::{cos, hypot, sin};


/// `layPlatformTracks`: lays one direction's (or a terminus's) platform tracks outwards from `cursor` on side σ.
#[allow(clippy::too_many_arguments)]
fn lay_platform_tracks_fn(
    lanes: &mut Vec<Lane>,
    boxes: &mut Vec<PlatformBox>,
    geo: (f64, f64, f64, f64, f64),
    count: f64,
    sigma: f64,
    mut cursor: f64,
    island: bool,
    s0: f64,
    s1: f64,
    conn_a: bool,
    conn_b: bool,
    role: StationTrackRole,
    side_platform_outside: bool,
) -> f64 {
    let (island_sp, island_edge, side_edge, side_w, d) = geo;
    let mut k = 0.0;
    while k < count {
        if count - k >= 2.0 && island {
            lanes.push(Lane { y: sigma * cursor, role, s0, s1, conn_a, conn_b, release: None });
            let i1 = lanes.len() - 1;
            lanes.push(Lane { y: sigma * (cursor + island_sp), role, s0, s1, conn_a, conn_b, release: None });
            let i2 = lanes.len() - 1;
            let ya = sigma * (cursor + island_edge);
            let yb = sigma * (cursor + island_sp - island_edge);
            boxes.push(PlatformBox { s0, s1, y0: f64::min(ya, yb), y1: f64::max(ya, yb), lanes: vec![i1, i2], kind: StationPlatformKind::Island });
            cursor += island_sp;
            k += 2.0;
            if k < count {
                cursor += d;
            }
        } else {
            lanes.push(Lane { y: sigma * cursor, role, s0, s1, conn_a, conn_b, release: None });
            let i = lanes.len() - 1;
            if side_platform_outside {
                let ya = sigma * (cursor + side_edge);
                let yb = sigma * (cursor + side_edge + side_w);
                boxes.push(PlatformBox { s0, s1, y0: f64::min(ya, yb), y1: f64::max(ya, yb), lanes: vec![i], kind: StationPlatformKind::Side });
            }
            k += 1.0;
            if k < count {
                cursor += if side_platform_outside { side_edge * 2.0 + side_w } else { d };
            }
        }
    }
    cursor
}

impl<'s, 'a> LayoutStationOnce<'s, 'a> {
    /// Part of `layoutStationOnce`: `params`, `settlement`, `hub`, `terminus`, `axisRad`, `u` and what
    /// goes with them. The constructor of the state (every later part's locals start empty).
    pub fn lay_platform_tracks(input: &'s StationLayoutInput<'a>) -> Self {
        let params = *input.params.unwrap_or(&VICTORIAN_RAIL_PARAMS);
        let settlement = input.settlement;
        let hub = input.hub;
        let terminus = input.terminus;
        let axis_rad = input.axis_rad;
        let u: Pt = [cos(axis_rad), sin(axis_rad)];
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
        let quay_distance_m = input.goods_target.map(|g| hypot(g[0] - hub[0], g[1] - hub[1]));
        let mut refuge_asked = DirCounts { a_to_b: 0.0, b_to_a: 0.0 };
        if let Some(sc) = input.stretch_capacity {
            let mut seen: Vec<(u32, bool)> = Vec::new();
            for ap in input.approaches {
                let c = match sc(ap.route_id) {
                    Some(c) => c,
                    None => continue,
                };
                if !(c.refuge_loops_at_ends > 0.0) {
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
        let double_track = double_at.a && double_at.b;
        let geo = (island_sp, island_edge, side_edge, side_w, d);
        // Buffer stops' s at a terminus, and the extents of the platform zone at each end.
        let mut plat_end_a = half_l;
        let mut plat_end_b = half_l;
        // One run-round loop, at the first bay end listed (a before b).
        let k0_run_round = |end: StationEnd| -> bool { if end == StationEnd::A { true } else { plan.bays.a == 0.0 } };
        if !terminus {
            for sigma in [1.0, -1.0] {
                let p = if sigma > 0.0 { plan.platform_tracks.a_to_b } else { plan.platform_tracks.b_to_a };
                let mut cursor = d / 2.0;
                if p == 0.0 {
                    // Every train here turns back (in bays): the running line passes the station without a platform.
                    lanes.push(Lane {
                        y: sigma * cursor,
                        role: StationTrackRole::Running,
                        s0: -half_l,
                        s1: half_l,
                        conn_a: true,
                        conn_b: true,
                        release: None,
                    });
                    continue;
                }
                if plan.through_tracks > 0.0 {
                    let mut t = 0.0;
                    while t < plan.through_tracks {
                        lanes.push(Lane {
                            y: sigma * cursor,
                            role: StationTrackRole::Through,
                            s0: -half_l,
                            s1: half_l,
                            conn_a: true,
                            conn_b: true,
                            release: None,
                        });
                        cursor += d;
                        t += 1.0;
                    }
                }
                lay_platform_tracks_fn(
                    &mut lanes,
                    &mut boxes,
                    geo,
                    p,
                    sigma,
                    cursor,
                    plan.island,
                    -half_l,
                    half_l,
                    true,
                    true,
                    StationTrackRole::Platform,
                    true,
                );
            }
            // Bays on the town side at the end(s) trains turn back at.
            let mut bay_ends: Vec<StationEnd> = Vec::new();
            if plan.bays.a > 0.0 {
                bay_ends.push(StationEnd::A);
            }
            if plan.bays.b > 0.0 {
                bay_ends.push(StationEnd::B);
            }
            if !bay_ends.is_empty() {
                let mut outer_town = 0.0;
                let mut outer_lane: i64 = -1;
                for (i, ln) in lanes.iter().enumerate() {
                    if ln.y * town_side > outer_town {
                        outer_town = ln.y * town_side;
                        outer_lane = i as i64;
                    }
                }
                // Split the outer town-side side platform around the bay stretches so pieces do not overlap.
                let side_box_idx = boxes
                    .iter()
                    .position(|b| b.kind == StationPlatformKind::Side && b.lanes.iter().any(|&x| x as i64 == outer_lane));
                let bay_range = |end: StationEnd| -> [f64; 2] {
                    if end == StationEnd::A {
                        [-half_l - 0.6 * len_l, -half_l + 0.4 * len_l]
                    } else {
                        [half_l - 0.4 * len_l, half_l + 0.6 * len_l]
                    }
                };
                for &end in &bay_ends {
                    let n = if end == StationEnd::A { plan.bays.a } else { plan.bays.b };
                    let [b0, b1] = bay_range(end);
                    // `prevLane` may be −1 (no lane on the town side): the box then lists lane −1, which maps to no track.
                    let mut prev_lane: i64 = outer_lane;
                    let mut prev_y = outer_town;
                    let mut k = 0.0;
                    while k < n {
                        let y = outer_town + island_sp * (k + 1.0);
                        lanes.push(Lane {
                            y: town_side * y,
                            role: StationTrackRole::Bay,
                            s0: b0,
                            s1: b1,
                            conn_a: end == StationEnd::A,
                            conn_b: end == StationEnd::B,
                            release: None,
                        });
                        let li = (lanes.len() - 1) as i64;
                        let ya = town_side * (prev_y + side_edge);
                        let yb = town_side * (y - side_edge);
                        boxes.push(PlatformBox {
                            s0: b0,
                            s1: b1,
                            y0: f64::min(ya, yb),
                            y1: f64::max(ya, yb),
                            lanes: vec![prev_lane as usize, li as usize],
                            kind: StationPlatformKind::Island,
                        });
                        prev_lane = li;
                        prev_y = y;
                        k += 1.0;
                    }
                    if end == StationEnd::A {
                        plat_end_a = f64::max(plat_end_a, -b0);
                    } else {
                        plat_end_b = f64::max(plat_end_b, b1);
                    }
                    if plan.run_round_for.turnback && k0_run_round(end) {
                        // Run-round loop beside the outermost bay, released into it near the buffers.
                        let y_loop = prev_y + d;
                        lanes.push(Lane {
                            y: town_side * y_loop,
                            role: StationTrackRole::RunRound,
                            s0: b0,
                            s1: b1,
                            conn_a: end == StationEnd::A,
                            conn_b: end == StationEnd::B,
                            release: Some(LaneRelease {
                                to_y: town_side * prev_y,
                                end: if end == StationEnd::A { StationEnd::B } else { StationEnd::A },
                            }),
                        });
                    }
                }
                if let Some(idx) = side_box_idx {
                    let sb = &mut boxes[idx];
                    let mut s0 = sb.s0;
                    let mut s1 = sb.s1;
                    if plan.bays.a > 0.0 {
                        s0 = f64::max(s0, bay_range(StationEnd::A)[1]);
                    }
                    if plan.bays.b > 0.0 {
                        s1 = f64::min(s1, bay_range(StationEnd::B)[0]);
                    }
                    if s1 - s0 > 2.0 {
                        sb.s0 = s0;
                        sb.s1 = s1;
                    } else {
                        boxes.remove(idx);
                    }
                }
            } else if plan.run_round_for.turnback {
                // Only goods trains turn here: a loop behind the far platform, joined at both throats.
                let mut outer_far = 0.0;
                for b in &boxes {
                    outer_far = [outer_far, b.y0 * far_side, b.y1 * far_side].iter().copied().fold(f64::NEG_INFINITY, f64::max);
                }
                for ln in &lanes {
                    outer_far = f64::max(outer_far, ln.y * far_side);
                }
                lanes.push(Lane {
                    y: far_side * (outer_far + side_edge),
                    role: StationTrackRole::RunRound,
                    s0: -half_l,
                    s1: half_l,
                    conn_a: true,
                    conn_b: true,
                    release: None,
                });
            }
        } else {
            // Terminus: every face a dead end at the b side, the throat at a.
            let faces = f64::max(1.0, plan.bays.a + plan.bays.b + f64::max(plan.platform_tracks.a_to_b, plan.platform_tracks.b_to_a));
            let island = plan.island || faces >= 2.0;
            // Lay faces from the far side towards the town (σ = +1 here, mirrored after).
            lay_platform_tracks_fn(
                &mut lanes,
                &mut boxes,
                geo,
                faces,
                1.0,
                0.0,
                island,
                -half_l,
                half_l,
                true,
                false,
                StationTrackRole::Bay,
                true,
            );
            // Run-round beside the far-most face (its far side is free of platform).
            if plan.run_round_for.turnback {
                lanes.push(Lane {
                    y: -d,
                    role: StationTrackRole::RunRound,
                    s0: -half_l,
                    s1: half_l,
                    conn_a: true,
                    conn_b: false,
                    release: Some(LaneRelease { to_y: 0.0, end: StationEnd::B }),
                });
            }
            // Shift so a middle face sits on a running line, then mirror to the town side.
            let mut face_lanes: Vec<f64> = lanes.iter().filter(|ln| ln.role == StationTrackRole::Bay).map(|ln| ln.y).collect();
            face_lanes.sort_by(|&p, &q| crate::ord(p - q));
            let mid_idx = ((face_lanes.len() as f64 - 1.0) / 2.0).floor();
            let mid = if mid_idx >= 0.0 { face_lanes.get(mid_idx as usize).copied().unwrap_or(0.0) } else { 0.0 };
            let shift = (if double_at.a { d / 2.0 } else { 0.0 }) - mid;
            for ln in lanes.iter_mut() {
                ln.y = town_side * (ln.y + shift);
                if let Some(r) = ln.release.as_mut() {
                    r.to_y = town_side * (r.to_y + shift);
                }
            }
            for b in boxes.iter_mut() {
                let y0 = town_side * (b.y0 + shift);
                let y1 = town_side * (b.y1 + shift);
                b.y0 = f64::min(y0, y1);
                b.y1 = f64::max(y0, y1);
            }
            plat_end_b = half_l + 3.0;
            for ln in lanes.iter_mut() {
                ln.s1 = half_l + 3.0;
            }
            let mut y_min = f64::INFINITY;
            let mut y_max = f64::NEG_INFINITY;
            for ln in &lanes {
                y_min = f64::min(y_min, ln.y - 1.5);
                y_max = f64::max(y_max, ln.y + 1.5);
            }
            for b in &boxes {
                y_min = f64::min(y_min, b.y0);
                y_max = f64::max(y_max, b.y1);
            }
            // Concourse across the buffer end.
            boxes.push(PlatformBox {
                s0: half_l + 4.0,
                s1: half_l + 14.0,
                y0: y_min,
                y1: y_max,
                lanes: Vec::new(),
                kind: StationPlatformKind::Concourse,
            });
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
