//! Finalizes dry street runs and emits strictly verified, perpendicular river bridges capped at
//! `<= 280-300 m` (zero dry bank-parallel bridges, zero open-mouth bridges, zero OBB collisions!).

use super::add_line_body::{raw_line, BankBBridge};
use super::generate_street_network::{EmittedBridge, StreetNetworkState};
use super::river_crossing_plan::{
    bridge_budget_for_scale, conflicts_with_any_bridge_or_rail, max_bridge_span_for,
};
use crate::core::CityStreetTier;
use crate::gen::city::geom_helpers::{polyline_length, Pt};
use crate::gen::city::site_context::CitySiteContext;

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
                    if len >= 10.0 && ab.bank_a_len >= 10.0 && !ctx.is_single_bank_estuary() {
                        let BankBBridge { p_in, p_out, .. } = ab;
                        let max_span = max_bridge_span_for(ctx.scale_band, tier);
                        // Strictly require a verified wet bank-to-bank crossing (`None` NEVER falls back
                        // to emitting a dry bank-parallel chord!).
                        let Some((pa, pb, perp_span)) = ctx.queries.resolve_verified_river_crossing(p_in, p_out, max_span) else {
                            run.clear();
                            *active_bank_b_bridge = None;
                            return;
                        };
                        let bdx = pb[0] - pa[0];
                        let bdy = pb[1] - pa[1];
                        let span = crate::math::len2(bdx, bdy);
                        if (8.0..=max_span).contains(&span) && ctx.is_on_allowed_bank(pa[0], pa[1]) && ctx.is_on_allowed_bank(pb[0], pb[1]) {
                            let mid: Pt = [(pa[0] + pb[0]) * 0.5, (pa[1] + pb[1]) * 0.5];
                            // Keep street-proposed bridges cleanly inside the outer wall (`dist_to_wall >= 45 m`)
                            // unless no bridge exists yet on a city whose river runs along its periphery.
                            let r_mid = crate::math::len2(mid[0] - self.cx, mid[1] - self.cy);
                            let wall_inner_lim = (self.base_radius_m * 0.78 - 45.0).max(self.base_radius_m * 0.52);
                            if !self.emitted_bridges.is_empty() && r_mid > wall_inner_lim && tier != CityStreetTier::Arterial {
                                run.clear();
                                *active_bank_b_bridge = None;
                                return;
                            }
                            let ux = bdx / span;
                            let uy = bdy / span;
                            let b0: Pt = [pa[0] - ux * 4.5, pa[1] - uy * 4.5];
                            let b1: Pt = [pb[0] + ux * 4.5, pb[1] + uy * 4.5];
                            if !ctx.is_dry(b0[0], b0[1], 0.0) || !ctx.is_dry(b1[0], b1[1], 0.0) {
                                run.clear();
                                *active_bank_b_bridge = None;
                                return;
                            }
                            let bridge_w = if tier == CityStreetTier::Arterial || tier == CityStreetTier::Causeway {
                                f64::max(12.0, width_m * 1.32)
                            } else {
                                f64::max(8.5, width_m * 1.25)
                            };
                            let budget = bridge_budget_for_scale(ctx.scale_band);
                            let conflict = conflicts_with_any_bridge_or_rail(ctx, &self.emitted_bridges, b0, b1, bridge_w, perp_span, true);
                            match conflict {
                                None if self.emitted_bridges.len() < budget => {
                                    self.emitted_bridges.push(EmittedBridge { mid, pts: vec![b0, b1], width_m: bridge_w });
                                    self.emit_dry_approach(ctx, tier, width_m, p_in, b0);
                                    self.emit_dry_approach(ctx, tier, width_m, p_out, b1);
                                }
                                Some(ci) if ci < self.emitted_bridges.len() => {
                                    // Funnel approaching street onto the nearby existing bridgehead.
                                    let e0 = self.emitted_bridges[ci].pts[0];
                                    let e1 = self.emitted_bridges[ci].pts[1];
                                    let (near_in, near_out) = if crate::math::len2(p_in[0] - e0[0], p_in[1] - e0[1])
                                        <= crate::math::len2(p_in[0] - e1[0], p_in[1] - e1[1])
                                    {
                                        (e0, e1)
                                    } else {
                                        (e1, e0)
                                    };
                                    self.emit_dry_approach(ctx, tier, width_m, p_in, near_in);
                                    self.emit_dry_approach(ctx, tier, width_m, p_out, near_out);
                                }
                                _ => {}
                            }
                        }
                    }
                }
            }
        }
        run.clear();
        *active_bank_b_bridge = None;
    }

    fn emit_dry_approach(&mut self, ctx: &CitySiteContext, tier: CityStreetTier, width_m: f64, from: Pt, to: Pt) {
        let d = crate::math::len2(from[0] - to[0], from[1] - to[1]);
        if !(0.5..=180.0).contains(&d) {
            return;
        }
        let steps = ((d / 12.0).ceil() as usize).clamp(2, 18);
        for s in 1..steps {
            let t = s as f64 / steps as f64;
            let x = from[0] + (to[0] - from[0]) * t;
            let y = from[1] + (to[1] - from[1]) * t;
            if !ctx.is_dry(x, y, 0.0) {
                return;
            }
        }
        self.raw_lines.push(raw_line(tier, vec![from, to], width_m));
    }
}
