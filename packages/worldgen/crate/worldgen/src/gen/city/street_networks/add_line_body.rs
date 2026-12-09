//! Port of packages/generator/src/city/street-networks/add-line-body.ts.

use super::generate_street_network::{EmittedBridge, StreetNetworkState};
use super::raw_street_line::RawStreetLine;
use crate::core::CityStreetTier;
use crate::gen::city::geom_helpers::{dist_point_to_segment_sq, point_in_poly, polyline_length, segment_intersection, Pt};
use crate::gen::city::site_context::CitySiteContext;
use fmg_js::math;

/// `activeBankBBridge`.
#[derive(Clone, Copy)]
struct BankBBridge {
    p_in: Pt,
    p_out: Pt,
    bank_a_len: f64,
}

/// `bisect`.
#[inline]
fn bisect(ok_pt: Pt, bad_pt: Pt, mut pred: impl FnMut(f64, f64) -> bool) -> Pt {
    let mut ax = ok_pt[0];
    let mut ay = ok_pt[1];
    let mut bx = bad_pt[0];
    let mut by = bad_pt[1];
    for _ in 0..6 {
        let mx = (ax + bx) * 0.5;
        let my = (ay + by) * 0.5;
        if pred(mx, my) {
            ax = mx;
            ay = my;
        } else {
            bx = mx;
            by = my;
        }
    }
    [ax, ay]
}

pub(crate) fn raw_line(tier: CityStreetTier, pts: Vec<Pt>, width_m: f64) -> RawStreetLine {
    RawStreetLine { tier, pts, width_m, freight: None, rail_crossing: None, carries: None }
}

impl StreetNetworkState {
    /// `insideEnv`.
    #[inline]
    fn alb_inside_env(&self, ctx: &CitySiteContext, clip_to_city: bool, x: f64, y: f64) -> bool {
        if !clip_to_city || ctx.dry_envelope.len() < 3 {
            return true;
        }
        let dx = x - self.cx;
        let dy = y - self.cy;
        if dx * dx + dy * dy <= self.dry_inner_r_sq {
            return true;
        }
        point_in_poly(x, y, &ctx.dry_envelope)
    }

    /// `isPointOk`.
    #[allow(clippy::too_many_arguments)]
    fn alb_is_point_ok(
        &self,
        ctx: &CitySiteContext,
        clip_to_city: bool,
        tier: CityStreetTier,
        allow_station: bool,
        x: f64,
        y: f64,
        seg_water_free: bool,
        seg_rail_free: bool,
    ) -> bool {
        if !self.alb_inside_env(ctx, clip_to_city, x, y) {
            return false;
        }
        if !seg_rail_free && self.is_in_rail_eminent_domain(x, y, tier, allow_station) {
            return false;
        }
        if seg_water_free {
            return true;
        }
        // Quantize to 0.25m Int16 grid so shoreline endpoints never round across the ocean edge
        let qx = fmg_js::round(x * 4.0) / 4.0;
        let qy = fmg_js::round(y * 4.0) / 4.0;
        ctx.is_dry(x, y, 0.5) && (!ctx.has_ocean_or_lake_water || !ctx.is_in_ocean_or_lake(qx, qy))
    }

    /// `finalizeRun`.
    fn alb_finalize_run(
        &mut self,
        ctx: &CitySiteContext,
        tier: CityStreetTier,
        width_m: f64,
        run: &mut Vec<Pt>,
        active_bank_b_bridge: &mut Option<BankBBridge>,
    ) {
        if run.len() >= 2 {
            let len = polyline_length(run);
            if len >= 5.0 {
                self.raw_lines.push(raw_line(tier, std::mem::take(run), width_m));
                if let Some(ab) = *active_bank_b_bridge {
                    if len >= 6.0 && ab.bank_a_len >= 6.0 {
                        let BankBBridge { p_in, p_out, .. } = ab;
                        let bdx = p_out[0] - p_in[0];
                        let bdy = p_out[1] - p_in[1];
                        let span = math::hypot2(bdx, bdy);
                        if (8.0..=300.0).contains(&span) {
                            let mid: Pt = [(p_in[0] + p_out[0]) * 0.5, (p_in[1] + p_out[1]) * 0.5];
                            let ux = bdx / span;
                            let uy = bdy / span;
                            let abut = 4.5;
                            let b0: Pt = [p_in[0] - ux * abut, p_in[1] - uy * abut];
                            let b1: Pt = [p_out[0] + ux * abut, p_out[1] + uy * abut];
                            // Bridges MUST NEVER X-cross over each other over water!
                            let min_spacing =
                                if tier == CityStreetTier::Arterial || tier == CityStreetTier::Causeway { 18.0 } else { 20.0 };
                            let conflict = self.emitted_bridges.iter().position(|br| {
                                // (`br.pts` may have been emptied by connectKeyLandmarks: read lazily, as the TS does.)
                                if math::hypot2(br.mid[0] - mid[0], br.mid[1] - mid[1]) < min_spacing {
                                    return true;
                                }
                                let e0 = br.pts[0];
                                let e1 = br.pts[1];
                                if segment_intersection(b0[0], b0[1], b1[0], b1[1], e0[0], e0[1], e1[0], e1[1]).is_some() {
                                    return true;
                                }
                                let end_clear_sq = 12.0 * 12.0;
                                dist_point_to_segment_sq(b0[0], b0[1], e0[0], e0[1], e1[0], e1[1]) < end_clear_sq
                                    || dist_point_to_segment_sq(b1[0], b1[1], e0[0], e0[1], e1[0], e1[1]) < end_clear_sq
                                    || dist_point_to_segment_sq(e0[0], e0[1], b0[0], b0[1], b1[0], b1[1]) < end_clear_sq
                                    || dist_point_to_segment_sq(e1[0], e1[1], b0[0], b0[1], b1[0], b1[1]) < end_clear_sq
                            });
                            match conflict {
                                None => {
                                    let bridge_w = if tier == CityStreetTier::Arterial || tier == CityStreetTier::Causeway {
                                        fmg_js::max(12.0, width_m * 1.32)
                                    } else {
                                        fmg_js::max(8.5, width_m * 1.25)
                                    };
                                    self.emitted_bridges.push(EmittedBridge { mid, pts: vec![b0, b1], width_m: bridge_w });
                                }
                                Some(ci) => {
                                    // Funnel both riverbank approaches cleanly into the shared bridgehead abutments
                                    let e0 = self.emitted_bridges[ci].pts[0];
                                    let e1 = self.emitted_bridges[ci].pts[1];
                                    let d_in0 = math::hypot2(p_in[0] - e0[0], p_in[1] - e0[1]);
                                    let d_in1 = math::hypot2(p_in[0] - e1[0], p_in[1] - e1[1]);
                                    let near_in = if d_in0 <= d_in1 { e0 } else { e1 };
                                    let near_out = if d_in0 <= d_in1 { e1 } else { e0 };
                                    let d_a = math::hypot2(p_in[0] - near_in[0], p_in[1] - near_in[1]);
                                    let d_b = math::hypot2(p_out[0] - near_out[0], p_out[1] - near_out[1]);
                                    if (4.0..=85.0).contains(&d_a)
                                        && ctx.is_dry((p_in[0] + near_in[0]) * 0.5, (p_in[1] + near_in[1]) * 0.5, 0.0)
                                    {
                                        self.raw_lines.push(raw_line(tier, vec![p_in, near_in], width_m));
                                    }
                                    if (4.0..=85.0).contains(&d_b)
                                        && ctx.is_dry((p_out[0] + near_out[0]) * 0.5, (p_out[1] + near_out[1]) * 0.5, 0.0)
                                    {
                                        self.raw_lines.push(raw_line(tier, vec![p_out, near_out], width_m));
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        run.clear();
        *active_bank_b_bridge = None;
    }

    /// Part of `generateStreetNetwork`: the body of `addLine`.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn add_line_body(
        &mut self,
        ctx: &CitySiteContext,
        tier: CityStreetTier,
        pts: Vec<Pt>,
        width_m: f64,
        check_dry: bool,
        clip_to_city: bool,
        allow_station: bool,
    ) {
        use CityStreetTier as T;
        if pts.len() < 2 {
            return;
        }
        let check_water = check_dry && tier != T::Bridge && tier != T::CanopyWalk && tier != T::Subterranean;
        let check_rail = (tier == T::Secondary || tier == T::Alley)
            && (!self.rail_block_segs.is_empty() || self.teleport_hub_pos.is_some() || self.skyport_hub_pos.is_some());
        let allow_bridge = check_water
            && !ctx.local_river_runs.is_empty()
            && (tier == T::Arterial || tier == T::Secondary || tier == T::Causeway);
        let has_water_hazard = check_water && (ctx.has_ocean_or_lake_water || !ctx.local_river_runs.is_empty());
        if !has_water_hazard && !clip_to_city && !check_rail {
            self.raw_lines.push(raw_line(tier, pts, width_m));
            return;
        }
        let (cx, cy) = (self.cx, self.cy);
        let mut run: Vec<Pt> = Vec::new();
        let mut was_ok = false;
        let mut prev_pt: Pt = pts[0];
        let mut prev_seg_water_free = false;
        let mut prev_seg_rail_free = true;
        // Pending river crossing tracked directly along this road's dry Bank-A -> River -> Bank-B sequence
        let mut crossing: Option<(Pt, f64)> = None;
        let mut active_bank_b_bridge: Option<BankBBridge> = None;
        let hw = self.rail_corridor_half_w;
        for seg in 0..pts.len() - 1 {
            let a = pts[seg];
            let b = pts[seg + 1];
            let len = math::hypot2(b[0] - a[0], b[1] - a[1]);
            if len < 1e-4 {
                continue;
            }
            let s_min_x = if a[0] < b[0] { a[0] } else { b[0] };
            let s_max_x = if a[0] > b[0] { a[0] } else { b[0] };
            let s_min_y = if a[1] < b[1] { a[1] } else { b[1] };
            let s_max_y = if a[1] > b[1] { a[1] } else { b[1] };

            let mut seg_near_river = false;
            if check_water && !ctx.local_river_runs.is_empty() {
                for r_run in &ctx.local_river_runs {
                    let pad = r_run.half_width_m + 2.0;
                    if s_max_x >= r_run.bbox[0] - pad
                        && s_min_x <= r_run.bbox[2] + pad
                        && s_max_y >= r_run.bbox[1] - pad
                        && s_min_y <= r_run.bbox[3] + pad
                    {
                        seg_near_river = true;
                        break;
                    }
                }
            }

            let mut seg_near_rail = false;
            if check_rail {
                if !self.rail_block_segs.is_empty()
                    && tier == T::Alley
                    && s_max_x >= self.rail_b_min_x - hw
                    && s_min_x <= self.rail_b_max_x + hw
                    && s_max_y >= self.rail_b_min_y - hw
                    && s_min_y <= self.rail_b_max_y + hw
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

            let seg_water_free = !check_water || (!ctx.has_ocean_or_lake_water && !seg_near_river);
            let seg_rail_free = !seg_near_rail;
            let both_in_inner_dry = seg_water_free
                && seg_rail_free
                && (!clip_to_city
                    || (self.dry_inner_r_sq > 0.0
                        && (a[0] - cx) * (a[0] - cx) + (a[1] - cy) * (a[1] - cy) <= self.dry_inner_r_sq
                        && (b[0] - cx) * (b[0] - cx) + (b[1] - cy) * (b[1] - cy) <= self.dry_inner_r_sq));

            let step_dist = if both_in_inner_dry {
                fmg_js::max(len, 1.0)
            } else if seg_near_river || seg_near_rail {
                14.0
            } else if seg_water_free {
                fmg_js::max(64.0, len / 10.0)
            } else {
                22.0
            };
            let steps = if both_in_inner_dry { 1.0 } else { fmg_js::max(1.0, (len / step_dist).ceil()) };

            let steps_i = steps as usize;
            for s in (if seg == 0 { 0 } else { 1 })..=steps_i {
                let t = s as f64 / steps;
                let px = a[0] + (b[0] - a[0]) * t;
                let py = a[1] + (b[1] - a[1]) * t;
                let cur_pt: Pt = [px, py];
                let in_env = self.alb_inside_env(ctx, clip_to_city, px, py);
                let in_ocean = !seg_water_free && ctx.has_ocean_or_lake_water && ctx.is_in_ocean_or_lake(px, py);
                let in_river = !seg_water_free && !in_ocean && seg_near_river && ctx.is_in_river(px, py, 0.5);
                let in_rail = seg_near_rail && self.is_in_rail_eminent_domain(px, py, tier, allow_station);
                let ok = in_env && !in_ocean && !in_river && !in_rail;

                if seg == 0 && s == 0 {
                    if ok {
                        run.push(cur_pt);
                        was_ok = true;
                    }
                    prev_pt = cur_pt;
                    prev_seg_water_free = seg_water_free;
                    prev_seg_rail_free = seg_rail_free;
                    continue;
                }

                if ok {
                    if !was_ok {
                        // Re-entered dry/clear land: bisect exact entry point
                        let wf = seg_water_free && prev_seg_water_free;
                        let rf = seg_rail_free && prev_seg_rail_free;
                        let p_entry = bisect(cur_pt, prev_pt, |x, y| {
                            self.alb_is_point_ok(ctx, clip_to_city, tier, allow_station, x, y, wf, rf)
                        });
                        if let Some((c_in, c_len)) = crossing {
                            if allow_bridge && !in_ocean && !in_rail && in_env {
                                active_bank_b_bridge = Some(BankBBridge { p_in: c_in, p_out: p_entry, bank_a_len: c_len });
                            }
                        }
                        crossing = None;
                        run = vec![p_entry];
                        if math::hypot2(px - p_entry[0], py - p_entry[1]) >= 0.5 {
                            run.push(cur_pt);
                        }
                    } else if s == steps_i {
                        let tail = run[run.len() - 1];
                        if math::hypot2(px - tail[0], py - tail[1]) >= 0.5 {
                            run.push(cur_pt);
                        }
                    }
                    was_ok = true;
                } else {
                    if was_ok {
                        // Exited dry/clear land: bisect exact exit point
                        let wf = seg_water_free && prev_seg_water_free;
                        let rf = seg_rail_free && prev_seg_rail_free;
                        let p_exit = bisect(prev_pt, cur_pt, |x, y| {
                            self.alb_is_point_ok(ctx, clip_to_city, tier, allow_station, x, y, wf, rf)
                        });
                        let tail = run[run.len() - 1];
                        if math::hypot2(p_exit[0] - tail[0], p_exit[1] - tail[1]) >= 0.5 {
                            run.push(p_exit);
                        }
                        let bank_a_len = polyline_length(&run);
                        self.alb_finalize_run(ctx, tier, width_m, &mut run, &mut active_bank_b_bridge);
                        if allow_bridge && in_env && in_river && !in_ocean && bank_a_len >= 6.0 {
                            crossing = Some((p_exit, bank_a_len));
                        } else {
                            crossing = None;
                        }
                    } else if crossing.is_some() && (!in_env || in_ocean || !in_river) {
                        // Left river into ocean or outside city -> abort bridge
                        crossing = None;
                    }
                    was_ok = false;
                }

                prev_pt = cur_pt;
                prev_seg_water_free = seg_water_free;
                prev_seg_rail_free = seg_rail_free;
            }
        }
        if was_ok {
            let tail = run[run.len() - 1];
            if math::hypot2(prev_pt[0] - tail[0], prev_pt[1] - tail[1]) >= 0.5 {
                run.push(prev_pt);
            }
            self.alb_finalize_run(ctx, tier, width_m, &mut run, &mut active_bank_b_bridge);
        }
    }
}
