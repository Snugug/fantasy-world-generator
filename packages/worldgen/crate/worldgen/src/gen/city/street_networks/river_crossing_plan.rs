//! Up-front urban river-crossing bridge planning, deck-OBB non-intersection checking (including
//! rail bridges), and riverside embankment street generation.

use super::street_line_emitter::LineLimits;
use super::bridge_connectivity::{bank_has_realized_network, nearest_same_bank_street_dist};
use super::generate_street_network::{EmittedBridge, StreetNetworkState};
use crate::core::{CityStreetTier, SettlementScaleBand};
use crate::gen::city::geom_helpers::{dist_point_to_segment_sq, segment_intersection, Pt};
use crate::gen::city::site_context::CitySiteContext;

pub fn bridge_budget_for_scale(scale: SettlementScaleBand) -> usize {
    match scale {
        SettlementScaleBand::Village => 1,
        SettlementScaleBand::Town => 2,
        SettlementScaleBand::City => 3,
        SettlementScaleBand::Metropolis => 5,
    }
}

pub fn max_bridge_span_for(_scale: SettlementScaleBand, tier: CityStreetTier) -> f64 {
    if tier == CityStreetTier::CanopyWalk {
        return 110.0;
    }
    // Match `bank_topology::URBAN_BRIDGEABLE_MAX_M` (300 m) so every twin-bank city classified
    // as bridgeable can physically span its channel without falling into a 280..300 m gap.
    300.0
}

pub fn min_bridge_spacing(span_m: f64) -> f64 {
    f64::max(240.0, span_m * 2.2)
}

/// Checks oriented-deck non-intersection between two bridge spans `(a0, a1, wa)` and `(b0, b1, wb)`
/// with a `16 m` lateral/abutment clearance margin so bridge decks never collide or form X-crossings.
pub fn bridge_decks_conflict(a0: Pt, a1: Pt, wa: f64, b0: Pt, b1: Pt, wb: f64) -> bool {
    if segment_intersection(a0, a1, b0, b1).is_some() {
        return true;
    }
    let clear = (wa + wb) * 0.5 + 16.0;
    let clear_sq = clear * clear;
    dist_point_to_segment_sq(a0[0], a0[1], b0[0], b0[1], b1[0], b1[1]) < clear_sq
        || dist_point_to_segment_sq(a1[0], a1[1], b0[0], b0[1], b1[0], b1[1]) < clear_sq
        || dist_point_to_segment_sq(b0[0], b0[1], a0[0], a0[1], a1[0], a1[1]) < clear_sq
        || dist_point_to_segment_sq(b1[0], b1[1], a0[0], a0[1], a1[0], a1[1]) < clear_sq
}

/// True if candidate bridge `(b0, b1, bw)` conflicts with any existing road bridge OR any rail
/// river-bridge / rail corridor crossing over water.
pub(crate) fn conflicts_with_any_bridge_or_rail(
    ctx: &CitySiteContext,
    emitted: &[EmittedBridge],
    b0: Pt,
    b1: Pt,
    bw: f64,
    span_m: f64,
    enforce_spacing: bool,
) -> Option<usize> {
    let mid: Pt = [(b0[0] + b1[0]) * 0.5, (b0[1] + b1[1]) * 0.5];
    let spacing = if enforce_spacing { min_bridge_spacing(span_m) } else { 36.0 };

    // 1. Check against all already emitted road bridges.
    for (idx, br) in emitted.iter().enumerate() {
        if crate::math::len2(br.mid[0] - mid[0], br.mid[1] - mid[1]) < spacing {
            return Some(idx);
        }
        if bridge_decks_conflict(b0, b1, bw, br.pts[0], br.pts[1], br.width_m) {
            return Some(idx);
        }
    }

    // 2. Check against station rail bridge segments and deflected rail corridors over water!
    if let Some(ref st) = ctx.station {
        for sg in &st.bridge_segs {
            if bridge_decks_conflict(b0, b1, bw, [sg[0], sg[1]], [sg[2], sg[3]], (sg[4] * 2.0).max(12.0)) {
                return Some(usize::MAX);
            }
        }
    }
    for corr in &ctx.deflected_rail_corridors {
        for w in corr.windows(2) {
            let rm = [(w[0][0] + w[1][0]) * 0.5, (w[0][1] + w[1][1]) * 0.5];
            if ctx.is_in_river(rm[0], rm[1], 6.0)
                && bridge_decks_conflict(b0, b1, bw, w[0], w[1], 14.0)
            {
                return Some(usize::MAX);
            }
        }
    }
    None
}

impl StreetNetworkState {
    /// Fallback crossing sites along the rivers within reach, scored by proximity to actual streets on both banks (best first).
    fn fallback_crossing_candidates(&self, ctx: &CitySiteContext, max_span: f64) -> Vec<(f64, Pt, Pt, f64)> {
        let [cx, cy] = ctx.center;
        let reach_r = self.base_radius_m * 1.08;
        let mut candidates: Vec<(f64, Pt, Pt, f64)> = Vec::new();
        for run in &ctx.local_river_runs {
            for w in run.pts.windows(2) {
                let (a, b) = (w[0], w[1]);
                let seg_len = crate::math::len2(b[0] - a[0], b[1] - a[1]);
                if seg_len < 4.0 {
                    continue;
                }
                let nx = -(b[1] - a[1]) / seg_len;
                let ny = (b[0] - a[0]) / seg_len;
                let samples = ((seg_len / 42.0).ceil() as usize).clamp(1, 18);
                for s in 0..samples {
                    let t = (s as f64 + 0.5) / samples as f64;
                    let mx = a[0] + (b[0] - a[0]) * t;
                    let my = a[1] + (b[1] - a[1]) * t;
                    let dist_center = crate::math::len2(mx - cx, my - cy);
                    if dist_center > reach_r {
                        continue;
                    }
                    let probe = max_span * 0.65;
                    let p_in = [mx - nx * probe, my - ny * probe];
                    let p_out = [mx + nx * probe, my + ny * probe];
                    if let Some((pa, pb, span)) = ctx.queries.resolve_verified_river_crossing(p_in, p_out, max_span) {
                        if ctx.is_on_allowed_bank(pa[0], pa[1])
                            && ctx.is_on_allowed_bank(pb[0], pb[1])
                            && bank_has_realized_network(ctx, &self.raw_lines, pa)
                            && bank_has_realized_network(ctx, &self.raw_lines, pb)
                        {
                            let da = nearest_same_bank_street_dist(ctx, &self.raw_lines, pa);
                            let db = nearest_same_bank_street_dist(ctx, &self.raw_lines, pb);
                            if da <= 420.0 || db <= 420.0 {
                                let score = da.min(420.0) + db.min(420.0) + dist_center * 0.35 + span * 0.45;
                                candidates.push((score, pa, pb, span));
                            }
                        }
                    }
                }
            }
        }
        candidates.sort_by(|a, b| a.0.total_cmp(&b.0));
        candidates
    }

    /// Bridges the best fallback sites until `min_required` bridges stand, relaxing abutment and spacing by pass.
    fn add_fallback_bridges(&mut self, ctx: &CitySiteContext, candidates: &[(f64, Pt, Pt, f64)], min_required: usize) {
        let bw = f64::max(12.0, self.profile.arterial_width_m * 1.25);
        for &(abut, enforce_sp) in &[(4.5_f64, true), (2.5, true), (2.5, false)] {
            for &(_, pa, pb, span) in candidates {
                if self.emitted_bridges.len() >= min_required {
                    break;
                }
                let bdx = pb[0] - pa[0];
                let bdy = pb[1] - pa[1];
                let l = crate::math::len2(bdx, bdy).max(1.0);
                let ux = bdx / l;
                let uy = bdy / l;
                let b0: Pt = [pa[0] - ux * abut, pa[1] - uy * abut];
                let b1: Pt = [pb[0] + ux * abut, pb[1] + uy * abut];
                let mid: Pt = [(pa[0] + pb[0]) * 0.5, (pa[1] + pb[1]) * 0.5];
                if !ctx.is_dry(b0[0], b0[1], 0.0) || !ctx.is_dry(b1[0], b1[1], 0.0) {
                    continue;
                }
                if !enforce_sp
                    && !self.emitted_bridges.is_empty()
                    && self.emitted_bridges.iter().any(|br| crate::math::len2(br.mid[0] - mid[0], br.mid[1] - mid[1]) < 110.0)
                {
                    continue;
                }
                if conflicts_with_any_bridge_or_rail(ctx, &self.emitted_bridges, b0, b1, bw, span, enforce_sp).is_some() {
                    continue;
                }
                self.emitted_bridges.push(EmittedBridge { mid, pts: vec![b0, b1], width_m: bw });
            }
        }
    }

    /// Post-street-pattern bridge guarantee & riverside embankments:
    /// 1. Emits riverside embankment boulevards strictly on rivers with real channel width `>= 24 m`
    ///    (leaving narrow `< 24 m` headwater creeks natural without 50 m twin-road trenches).
    /// 2. If street-proposed crossings did not already satisfy the twin-bank minimum bridge guarantee
    ///    (`>= 1` for Village/Town, `>= 2` for City/Metropolis when spaced sites exist), adds
    ///    fallback crossings scored by proximity to actual street endpoints on BOTH banks.
    pub(crate) fn ensure_urban_bridges_and_embankments(&mut self, ctx: &CitySiteContext) {
        if !ctx.has_rivers() {
            return;
        }
        self.emit_riverside_embankment_streets(ctx);
        if ctx.is_single_bank_estuary() {
            return;
        }
        let min_required = match ctx.scale_band {
            SettlementScaleBand::City | SettlementScaleBand::Metropolis => 2,
            _ => 1,
        };
        let has_secondary = ctx.queries.bank_grid.as_ref().is_some_and(|g| g.has_allowed_secondary_bank());
        if !has_secondary || self.emitted_bridges.len() >= min_required {
            return;
        }

        let max_span = max_bridge_span_for(ctx.scale_band, CityStreetTier::Arterial);
        let candidates = self.fallback_crossing_candidates(ctx, max_span);

        self.add_fallback_bridges(ctx, &candidates, min_required);
        self.flush_new_bridges();
    }

    /// Emits continuous dry riverside embankment boulevards hugging substantial urban rivers
    /// (`river_width_m >= 24 m`); leaves narrow headwater creeks natural without twin road corridors.
    fn emit_riverside_embankment_streets(&mut self, ctx: &CitySiteContext) {
        let [cx, cy] = ctx.center;
        let max_r = self.base_radius_m * 0.86;
        let w_emb = self.profile.secondary_width_m;
        for run in &ctx.local_river_runs {
            if run.pts.len() < 2 {
                continue;
            }
            for sgn in [-1.0f64, 1.0] {
                let mut cur: Vec<Pt> = Vec::new();
                for (i, &p) in run.pts.iter().enumerate() {
                    let raw_hw = run.half_widths_m.get(i).copied().unwrap_or(run.half_width_m);
                    if raw_hw * 2.0 < 24.0 || crate::math::len2(p[0] - cx, p[1] - cy) > max_r {
                        if cur.len() >= 2 {
                            self.add_line(
                                ctx, CityStreetTier::Secondary, std::mem::take(&mut cur), w_emb,
                                LineLimits { check_dry: true, clip_to_city: true, allow_station: false },
                            );
                        } else {
                            cur.clear();
                        }
                        continue;
                    }
                    let prev = run.pts[i.saturating_sub(1)];
                    let next = run.pts[(i + 1).min(run.pts.len() - 1)];
                    let dx = next[0] - prev[0];
                    let dy = next[1] - prev[1];
                    let l = crate::math::len2(dx, dy).max(1.0);
                    let nx = (-dy / l) * sgn;
                    let ny = (dx / l) * sgn;
                    let hw = raw_hw;
                    let mut placed = None;
                    for extra in [16.0, 28.0, 46.0] {
                        let cand = [p[0] + nx * (hw + extra), p[1] + ny * (hw + extra)];
                        if ctx.is_dry(cand[0], cand[1], 4.0) && ctx.is_inside_envelope(cand[0], cand[1]) {
                            placed = Some(cand);
                            break;
                        }
                    }
                    if let Some(pt) = placed {
                        cur.push(pt);
                    } else if cur.len() >= 2 {
                        self.add_line(ctx, CityStreetTier::Secondary, std::mem::take(&mut cur), w_emb, LineLimits {
                            check_dry: true, clip_to_city: true, allow_station: false,
                        });
                    } else {
                        cur.clear();
                    }
                }
                if cur.len() >= 2 {
                    self.add_line(ctx, CityStreetTier::Secondary, cur, w_emb, LineLimits {
                        check_dry: true, clip_to_city: true, allow_station: false,
                    });
                }
            }
        }
    }
}
