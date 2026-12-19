//! The walk `addLine` makes along a line (part of add-line-body.ts): sampled point by point, the parts on
//! dry, clear land are kept as runs, and a river crossed between two of them is noted for a bridge.

use super::add_line_body::{bisect, BankBBridge, LineChecks};
use super::generate_street_network::StreetNetworkState;
use crate::core::CityStreetTier;
use crate::gen::city::geom_helpers::{polyline_length, Pt};
use crate::gen::city::site_context::CitySiteContext;

/// What a segment of the line may run into.
#[derive(Clone, Copy)]
struct SegHazards {
    near_river: bool,
    near_rail: bool,
    water_free: bool,
    rail_free: bool,
}

/// What lies at a sampled point.
#[derive(Clone, Copy)]
struct PointState {
    in_env: bool,
    in_ocean: bool,
    in_river: bool,
    in_rail: bool,
}

/// Where a sampled point lies: the line's very first point, the end of its segment, or within one.
#[derive(Clone, Copy, PartialEq)]
enum SamplePlace {
    LineStart,
    SegEnd,
    Within,
}

/// The walk so far: the run being kept, the last point visited and any river crossing under way.
pub(super) struct LineWalk {
    pub run: Vec<Pt>,
    pub was_ok: bool,
    pub prev_pt: Pt,
    prev_seg_water_free: bool,
    prev_seg_rail_free: bool,
    /// Pending river crossing tracked directly along this road's dry Bank-A -> River -> Bank-B sequence
    crossing: Option<(Pt, f64)>,
    pub active_bank_b_bridge: Option<BankBBridge>,
}

impl LineWalk {
    /// A walk about to start at the line's first point.
    pub(super) fn starting_at(first: Pt) -> Self {
        LineWalk {
            run: Vec::new(),
            was_ok: false,
            prev_pt: first,
            prev_seg_water_free: false,
            prev_seg_rail_free: true,
            crossing: None,
            active_bank_b_bridge: None,
        }
    }

    /// Notes the point just visited and its segment's hazards for the next step.
    fn note_visited(&mut self, cur_pt: Pt, hz: SegHazards) {
        self.prev_pt = cur_pt;
        self.prev_seg_water_free = hz.water_free;
        self.prev_seg_rail_free = hz.rail_free;
    }
}

impl StreetNetworkState {
    /// Whether segment a–b (bounding box min x, min y, max x, max y) passes near the railway or a hub precinct.
    fn alb_seg_near_rail(&self, lc: &LineChecks, a: Pt, b: Pt, bbox: [f64; 4]) -> bool {
        use CityStreetTier as T;
        let [s_min_x, s_min_y, s_max_x, s_max_y] = bbox;
        let (tier, allow_station) = (lc.tier, lc.allow_station);
        let hw = self.rail.corridor_half_w;
        let mut seg_near_rail = false;
        if lc.check_rail {
            if !self.rail.segs.is_empty()
                && tier == T::Alley
                && s_max_x >= self.rail.b_min_x - hw
                && s_min_x <= self.rail.b_max_x + hw
                && s_max_y >= self.rail.b_min_y - hw
                && s_min_y <= self.rail.b_max_y + hw
            {
                seg_near_rail = !self.alley_crosses_rail(a, b);
            }
            if !seg_near_rail && !allow_station && (tier == T::Secondary || tier == T::Alley) {
                let near_teleport = self.teleport_hub_pos.is_some_and(|t| {
                    s_max_x >= t[0] - 38.0 && s_min_x <= t[0] + 38.0 && s_max_y >= t[1] - 38.0 && s_min_y <= t[1] + 38.0
                });
                if near_teleport {
                    seg_near_rail = true;
                } else if self.skyport_hub_pos.is_some_and(|t| {
                    s_max_x >= t[0] - 40.0 && s_min_x <= t[0] + 40.0 && s_max_y >= t[1] - 40.0 && s_min_y <= t[1] + 40.0
                }) {
                    seg_near_rail = true;
                }
            }
        }
        seg_near_rail
    }

    /// How many steps segment a–b is sampled in: one where both ends lie in the inner dry disc, else by its hazards.
    fn alb_seg_steps(&self, lc: &LineChecks, hz: SegHazards, a: Pt, b: Pt, len: f64) -> f64 {
        let (cx, cy) = (self.cx, self.cy);
        let both_in_inner_dry = hz.water_free
            && hz.rail_free
            && (!lc.clip_to_city
                || (self.dry_inner_r_sq > 0.0
                    && (a[0] - cx) * (a[0] - cx) + (a[1] - cy) * (a[1] - cy) <= self.dry_inner_r_sq
                    && (b[0] - cx) * (b[0] - cx) + (b[1] - cy) * (b[1] - cy) <= self.dry_inner_r_sq));

        let step_dist = if both_in_inner_dry {
            f64::max(len, 1.0)
        } else if hz.near_river || hz.near_rail {
            14.0
        } else if hz.water_free {
            f64::max(64.0, len / 10.0)
        } else {
            22.0
        };
        if both_in_inner_dry { 1.0 } else { f64::max(1.0, (len / step_dist).ceil()) }
    }

    /// Walks one segment of the line, sampling it by its hazards (`first_seg`: the line's first, whose start is visited too).
    pub(super) fn alb_walk_segment(&mut self, ctx: &CitySiteContext, lc: &LineChecks, walk: &mut LineWalk, first_seg: bool, a: Pt, b: Pt) {
        let len = crate::math::len2(b[0] - a[0], b[1] - a[1]);
        if len < 1e-4 {
            return;
        }
        let s_min_x = if a[0] < b[0] { a[0] } else { b[0] };
        let s_max_x = if a[0] > b[0] { a[0] } else { b[0] };
        let s_min_y = if a[1] < b[1] { a[1] } else { b[1] };
        let s_max_y = if a[1] > b[1] { a[1] } else { b[1] };

        let seg_near_river = lc.check_water && ctx.box_near_river(s_min_x, s_min_y, s_max_x, s_max_y, 2.0);

        let seg_near_rail = self.alb_seg_near_rail(lc, a, b, [s_min_x, s_min_y, s_max_x, s_max_y]);

        let seg_water_free = !lc.check_water || (!ctx.has_ocean_or_lake_water && !seg_near_river);
        let seg_rail_free = !seg_near_rail;
        let hz = SegHazards { near_river: seg_near_river, near_rail: seg_near_rail, water_free: seg_water_free, rail_free: seg_rail_free };
        let steps = self.alb_seg_steps(lc, hz, a, b, len);

        let steps_i = steps as usize;
        for s in (if first_seg { 0 } else { 1 })..=steps_i {
            let t = s as f64 / steps;
            let px = a[0] + (b[0] - a[0]) * t;
            let py = a[1] + (b[1] - a[1]) * t;
            let place = if first_seg && s == 0 {
                SamplePlace::LineStart
            } else if s == steps_i {
                SamplePlace::SegEnd
            } else {
                SamplePlace::Within
            };
            self.alb_visit_point(ctx, lc, hz, walk, [px, py], place);
        }
    }

    /// Visits one sampled point: extends, starts or ends the run by whether the point is on dry, clear land.
    fn alb_visit_point(
        &mut self,
        ctx: &CitySiteContext,
        lc: &LineChecks,
        hz: SegHazards,
        walk: &mut LineWalk,
        cur_pt: Pt,
        place: SamplePlace,
    ) {
        let [px, py] = cur_pt;
        let in_env = self.alb_inside_env(ctx, lc.clip_to_city, px, py);
        let in_ocean = !hz.water_free && ctx.has_ocean_or_lake_water && ctx.is_in_ocean_or_lake(px, py);
        let in_river = !hz.water_free && !in_ocean && hz.near_river && ctx.is_in_river(px, py, 0.5);
        let in_rail = hz.near_rail && self.is_in_rail_eminent_domain(px, py, lc.tier, lc.allow_station);
        let ok = in_env && !in_ocean && !in_river && !in_rail;
        let at = PointState { in_env, in_ocean, in_river, in_rail };

        if place == SamplePlace::LineStart {
            if ok {
                walk.run.push(cur_pt);
                walk.was_ok = true;
            }
            walk.note_visited(cur_pt, hz);
            return;
        }

        if ok {
            if !walk.was_ok {
                self.alb_enter_clear_land(ctx, lc, hz, walk, cur_pt, at);
            } else if place == SamplePlace::SegEnd {
                let tail = walk.run[walk.run.len() - 1];
                if crate::math::len2(px - tail[0], py - tail[1]) >= 0.5 {
                    walk.run.push(cur_pt);
                }
            }
            walk.was_ok = true;
        } else {
            if walk.was_ok {
                self.alb_leave_clear_land(ctx, lc, hz, walk, cur_pt, at);
            } else if walk.crossing.is_some() && (!in_env || in_ocean || !in_river) {
                // Left river into ocean or outside city -> abort bridge
                walk.crossing = None;
            }
            walk.was_ok = false;
        }

        walk.note_visited(cur_pt, hz);
    }

    /// Re-entered dry/clear land: bisects the exact entry point and starts a new run there (the far bank of a crossing under way).
    fn alb_enter_clear_land(&self, ctx: &CitySiteContext, lc: &LineChecks, hz: SegHazards, walk: &mut LineWalk, cur_pt: Pt, at: PointState) {
        let [px, py] = cur_pt;
        let wf = hz.water_free && walk.prev_seg_water_free;
        let rf = hz.rail_free && walk.prev_seg_rail_free;
        let p_entry = bisect(cur_pt, walk.prev_pt, |x, y| {
            self.alb_is_point_ok(ctx, lc.clip_to_city, lc.tier, lc.allow_station, x, y, wf, rf)
        });
        if let Some((c_in, c_len)) = walk.crossing {
            if lc.allow_bridge && !at.in_ocean && !at.in_rail && at.in_env {
                walk.active_bank_b_bridge = Some(BankBBridge { p_in: c_in, p_out: p_entry, bank_a_len: c_len });
            }
        }
        walk.crossing = None;
        walk.run = vec![p_entry];
        if crate::math::len2(px - p_entry[0], py - p_entry[1]) >= 0.5 {
            walk.run.push(cur_pt);
        }
    }

    /// Exited dry/clear land: bisects the exact exit point, finishes the run there and notes a river crossing begun.
    fn alb_leave_clear_land(&mut self, ctx: &CitySiteContext, lc: &LineChecks, hz: SegHazards, walk: &mut LineWalk, cur_pt: Pt, at: PointState) {
        let [px, py] = cur_pt;
        let wf = hz.water_free && walk.prev_seg_water_free;
        let rf = hz.rail_free && walk.prev_seg_rail_free;
        let p_exit = bisect(walk.prev_pt, cur_pt, |x, y| {
            self.alb_is_point_ok(ctx, lc.clip_to_city, lc.tier, lc.allow_station, x, y, wf, rf)
        });
        let tail = walk.run[walk.run.len() - 1];
        if crate::math::len2(p_exit[0] - tail[0], p_exit[1] - tail[1]) >= 0.5 {
            walk.run.push(p_exit);
        }
        let bank_a_len = polyline_length(&walk.run);
        self.alb_finalize_run(ctx, lc.tier, lc.width_m, &mut walk.run, &mut walk.active_bank_b_bridge);
        // Initiate a river crossing ONLY when actually entering strict interior river water
        // (not merely grazing the 0.5 m bank margin!).
        let strict_in_river = at.in_river && ctx.is_in_river(px, py, 0.0);
        if lc.allow_bridge && at.in_env && strict_in_river && !at.in_ocean && bank_a_len >= 6.0 {
            walk.crossing = Some((p_exit, bank_a_len));
        } else {
            walk.crossing = None;
        }
    }
}
