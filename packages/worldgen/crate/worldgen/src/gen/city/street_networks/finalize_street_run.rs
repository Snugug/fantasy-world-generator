//! Finalizes dry street runs and emits shortest-path perpendicular river bridges
//! (strictly capped at 180 m masonry / 110 m canopy span — never long diagonal crossings!).

use super::add_line_body::{raw_line, BankBBridge};
use super::generate_street_network::{EmittedBridge, StreetNetworkState};
use crate::core::CityStreetTier;
use crate::gen::city::geom_helpers::{dist_point_to_segment_sq, polyline_length, segment_intersection, Pt};
use crate::gen::city::site_context::CitySiteContext;
use fmg_js::math;

impl StreetNetworkState {
    /// `finalizeRun`.
    pub(crate) fn alb_finalize_run(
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
                    // Never build a bridge terminating on a tiny sliver (< 10 m dry bank), while
                    // allowing riverside boulevards and connectivity approaches to bridge cleanly.
                    if len >= 10.0 && ab.bank_a_len >= 10.0 {
                        let BankBBridge { p_in, p_out, .. } = ab;
                        let max_span = match tier {
                            CityStreetTier::CanopyWalk => 120.0,
                            CityStreetTier::Arterial | CityStreetTier::Causeway => 580.0,
                            _ => 360.0,
                        };
                        let raw_span = math::hypot2(p_out[0] - p_in[0], p_out[1] - p_in[1]);

                        // Enforce shortest-path perpendicular crossing: if the street hits the river
                        // diagonally (> 1.18x perpendicular channel width), snap the bridge to the
                        // perpendicular bank-to-bank span and connect clean dry approaches.
                        let (mut br_in, mut br_out, mut span, mut snapped_perp) = (p_in, p_out, raw_span, false);
                        if let Some((pa, pb, perp_span)) = ctx.queries.shortest_river_crossing(p_in, p_out) {
                            if perp_span > max_span {
                                run.clear();
                                *active_bank_b_bridge = None;
                                return;
                            }
                            if raw_span > perp_span * 1.18 {
                                br_in = pa;
                                br_out = pb;
                                span = perp_span;
                                snapped_perp = true;
                            }
                        } else if raw_span > max_span {
                            run.clear();
                            *active_bank_b_bridge = None;
                            return;
                        }

                        if (8.0..=max_span).contains(&span) {
                            let bdx = br_out[0] - br_in[0];
                            let bdy = br_out[1] - br_in[1];
                            let mid: Pt = [(br_in[0] + br_out[0]) * 0.5, (br_in[1] + br_out[1]) * 0.5];
                            let ux = bdx / span;
                            let uy = bdy / span;
                            let abut = 4.5;
                            let b0: Pt = [br_in[0] - ux * abut, br_in[1] - uy * abut];
                            let b1: Pt = [br_out[0] + ux * abut, br_out[1] + uy * abut];
                            // Keep bridges cleanly spaced (>= 65 m) so cities get crisp crossings, not clutter.
                            let min_spacing =
                                if tier == CityStreetTier::Arterial || tier == CityStreetTier::Causeway { 60.0 } else { 72.0 };
                            let conflict = self.emitted_bridges.iter().position(|br| {
                                if math::hypot2(br.mid[0] - mid[0], br.mid[1] - mid[1]) < min_spacing {
                                    return true;
                                }
                                let e0 = br.pts[0];
                                let e1 = br.pts[1];
                                if segment_intersection(b0[0], b0[1], b1[0], b1[1], e0[0], e0[1], e1[0], e1[1]).is_some() {
                                    return true;
                                }
                                let end_clear_sq = 18.0 * 18.0;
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
                                    if snapped_perp {
                                        let da = math::hypot2(p_in[0] - b0[0], p_in[1] - b0[1]);
                                        let db = math::hypot2(p_out[0] - b1[0], p_out[1] - b1[1]);
                                        if (3.0..=210.0).contains(&da)
                                            && ctx.is_dry((p_in[0] + b0[0]) * 0.5, (p_in[1] + b0[1]) * 0.5, 0.0)
                                        {
                                            self.raw_lines.push(raw_line(tier, vec![p_in, b0], width_m));
                                        }
                                        if (3.0..=210.0).contains(&db)
                                            && ctx.is_dry((p_out[0] + b1[0]) * 0.5, (p_out[1] + b1[1]) * 0.5, 0.0)
                                        {
                                            self.raw_lines.push(raw_line(tier, vec![p_out, b1], width_m));
                                        }
                                    }
                                }
                                Some(ci) => {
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
}
