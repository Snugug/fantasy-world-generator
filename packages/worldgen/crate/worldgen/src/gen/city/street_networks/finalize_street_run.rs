//! Finalizes dry street runs and emits bank-snapped river bridges (capped at 300 m span).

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
                    if len >= 6.0 && ab.bank_a_len >= 6.0 {
                        let BankBBridge { p_in, p_out, .. } = ab;
                        let bdx = p_out[0] - p_in[0];
                        let bdy = p_out[1] - p_in[1];
                        let span = math::hypot2(bdx, bdy);
                        let max_span = if tier == CityStreetTier::CanopyWalk { 140.0 } else { 300.0 };
                        if (8.0..=max_span).contains(&span) {
                            let mid: Pt = [(p_in[0] + p_out[0]) * 0.5, (p_in[1] + p_out[1]) * 0.5];
                            let ux = bdx / span;
                            let uy = bdy / span;
                            let abut = 4.5;
                            let b0: Pt = [p_in[0] - ux * abut, p_in[1] - uy * abut];
                            let b1: Pt = [p_out[0] + ux * abut, p_out[1] + uy * abut];
                            let min_spacing =
                                if tier == CityStreetTier::Arterial || tier == CityStreetTier::Causeway { 18.0 } else { 20.0 };
                            let conflict = self.emitted_bridges.iter().position(|br| {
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
