//! Converging city rail approach junction helpers: ensures branch and same-end approaches
//! merge tangentially onto the primary trunk approach without crossing it before the junction.

use super::rail_approach_curve::{solve_smooth_dry_approach, ApproachObstacles};
use super::rail_approach_direct::evaluate_curve_tiered_cost;
use super::rail_approach_grid::is_sharp_raw_neighborhood;
use super::rail_approach_helpers::{cum_arc, points_same_bank, sample_at_arc, splice_wrong_bank};
use super::site_queries::SiteQueries;
use crate::core::{CityRailApproach, RailThroatEnd};
use crate::gen::city::geom_helpers::Pt;
use std::cmp::Ordering;

fn segs_strictly_intersect(a: Pt, b: Pt, c: Pt, d: Pt) -> bool {
    let cross = |o: Pt, p: Pt, q: Pt| (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0]);
    let d1 = cross(a, b, c);
    let d2 = cross(a, b, d);
    let d3 = cross(c, d, a);
    let d4 = cross(c, d, b);
    ((d1 > 1e-6 && d2 < -1e-6) || (d1 < -1e-6 && d2 > 1e-6))
        && ((d3 > 1e-6 && d4 < -1e-6) || (d3 < -1e-6 && d4 > 1e-6))
}

/// Returns true if `curve` (excluding its final 2 tangent-arrival segments near the junction)
/// crosses any segment of `trunk_pts` prior to merging.
pub(crate) fn curve_crosses_polyline(curve: &[Pt], trunk_pts: &[Pt]) -> bool {
    if curve.len() < 4 || trunk_pts.len() < 2 {
        return false;
    }
    let end = curve.len().saturating_sub(2);
    for w in curve[..end].windows(2) {
        let (ax, ay, bx, by) = (w[0][0], w[0][1], w[1][0], w[1][1]);
        let min_x = ax.min(bx);
        let max_x = ax.max(bx);
        let min_y = ay.min(by);
        let max_y = ay.max(by);
        for tw in trunk_pts.windows(2) {
            if tw[0][0].max(tw[1][0]) < min_x
                || tw[0][0].min(tw[1][0]) > max_x
                || tw[0][1].max(tw[1][1]) < min_y
                || tw[0][1].min(tw[1][1]) > max_y
            {
                continue;
            }
            if segs_strictly_intersect(w[0], w[1], tw[0], tw[1]) {
                return true;
            }
        }
    }
    false
}

pub(crate) struct JunctionMergeChoice {
    pub curve: Vec<Pt>,
    pub sp_pt: Pt,
    pub sp_s: f64,
    pub sp_seg: usize,
    pub trunk_j_idx: usize,
    pub cost: f64,
    pub crossed_trunk: bool,
    pub min_radius_m: f64,
    pub blocked: usize,
}

impl JunctionMergeChoice {
    /// A merge the line can be built to: it never crosses the trunk before the junction, stays on
    /// dry allowed ground, keeps the approach's minimum curve radius and arrives tangent to the trunk
    /// (a kink at the junction costs far more than this). Anything else is no junction: the route
    /// gets its own approach into the throat instead.
    pub(crate) fn is_clean_merge(&self) -> bool {
        !self.crossed_trunk && self.blocked == 0 && self.min_radius_m >= 135.0 && self.cost < 55_000.0
    }
}

/// The trunk point nearest `frac` of its length (kept off both ends) and the trunk's unit tangent there.
fn trunk_junction(pts: &[Pt], t_cum: &[f64], frac: f64) -> (usize, Pt, Pt) {
    let t_tot = *t_cum.last().unwrap_or(&1.0);
    let target_s = t_tot * frac.clamp(0.05, 0.90);
    let j_idx = t_cum
        .iter()
        .enumerate()
        .min_by(|a, b| (a.1 - target_s).abs().partial_cmp(&(b.1 - target_s).abs()).unwrap_or(Ordering::Equal))
        .map(|(i, _)| i.clamp(1, pts.len().saturating_sub(2)))
        .unwrap_or(1);
    let j_prime = pts[j_idx];
    let jp_next = pts[(j_idx + 1).min(pts.len() - 1)];
    let jdx = jp_next[0] - j_prime[0];
    let jdy = jp_next[1] - j_prime[1];
    let jl = crate::math::len2(jdx, jdy).max(1e-6);
    (j_idx, j_prime, [jdx / jl, jdy / jl])
}

/// `curve` with the route point before it and the trunk point after it, so the check sees the
/// kinks where the curve joins both.
fn with_neighbours(curve: &[Pt], before: Option<&Pt>, after: Option<&Pt>) -> Vec<Pt> {
    let mut chk = Vec::with_capacity(curve.len() + 2);
    chk.extend(before.copied());
    chk.extend_from_slice(curve);
    chk.extend(after.copied());
    chk
}

/// The route converging on a trunk approach: its points, the distance along it at each, and the
/// point its search starts from.
#[derive(Clone, Copy)]
pub(crate) struct EnteringRoute<'p> {
    pub(crate) ent_pts: &'p [Pt],
    pub(crate) ent_cum: &'p [f64],
    pub(crate) raw_start_idx: usize,
}

/// Where along the trunk a junction is searched for: the fractions tried, and the preferred, least
/// and greatest distance along it.
#[derive(Clone, Copy)]
pub(crate) struct MergeSearch<'p> {
    pub(crate) fracs: &'p [f64],
    pub(crate) base_b_s: f64,
    pub(crate) min_b_s: f64,
    pub(crate) max_s: f64,
}

/// Searches tangent merge points along `trunk_app` for a converging route (`ent_pts`), preferring
/// curves that never cross `trunk_app` before the junction and arrive strictly tangent at `j_prime`.
pub(crate) fn solve_converging_approach<'a>(
    q: &SiteQueries,
    make_obs: &impl Fn(bool) -> ApproachObstacles<'a>,
    entering: EnteringRoute<'_>,
    trunk_app: &CityRailApproach,
    search: MergeSearch<'_>,
    sb_comp: Option<u16>,
    min_dry_s: Option<f64>,
) -> Option<JunctionMergeChoice> {
    let MergeSearch { fracs, base_b_s, min_b_s, max_s } = search;
    let EnteringRoute { ent_pts, ent_cum, raw_start_idx } = entering;
    if trunk_app.pts.len() < 3 {
        return None;
    }
    let t_cum = cum_arc(&trunk_app.pts);
    let mut best: Option<JunctionMergeChoice> = None;

    for &frac in fracs {
        let (j_idx, j_prime, t_j) = trunk_junction(&trunk_app.pts, &t_cum, frac);

        for &delta in &[0.0_f64, 280.0, 620.0, 1_040.0, 1_560.0] {
            let b_s = (base_b_s + delta).clamp(min_b_s.min(max_s), max_s);
            let (sp_pt, sp_t, sp_seg) = sample_at_arc(ent_pts, ent_cum, b_s);
            let slice_lo = raw_start_idx.min(sp_seg);
            let same_bank = sb_comp.is_some()
                || points_same_bank(q, sp_pt, j_prime, &ent_pts[slice_lo..=(sp_seg + 1).min(ent_pts.len() - 1)]);
            let obs = make_obs(same_bank);
            let (curve, _) = solve_smooth_dry_approach(sp_pt, sp_t, j_prime, t_j, &obs);
            let chk = with_neighbours(&curve, ent_pts.get(sp_seg + 1), trunk_app.pts.get(j_idx + 1));
            let (m, mut cost) = evaluate_curve_tiered_cost(&chk, &obs);
            let crossed_trunk = curve_crosses_polyline(&curve, &trunk_app.pts);
            if crossed_trunk {
                cost += 5_000_000.0;
            }
            if splice_wrong_bank(q, sp_pt, sb_comp) || min_dry_s.is_some_and(|ds| b_s + 5.0 < ds) {
                cost += 15_000_000.0;
            }
            if is_sharp_raw_neighborhood(ent_pts, sp_seg) {
                cost += 2_500.0;
            }
            if best.as_ref().is_none_or(|bc| cost < bc.cost) {
                best = Some(JunctionMergeChoice {
                    curve,
                    sp_pt,
                    sp_s: b_s,
                    sp_seg,
                    trunk_j_idx: j_idx,
                    cost,
                    crossed_trunk,
                    min_radius_m: m.min_radius_m,
                    blocked: m.blocked,
                });
            }
        }
        if best.as_ref().is_some_and(|bc| !bc.crossed_trunk && bc.cost < 45_000.0) {
            break;
        }
    }
    best
}

/// Assembles a merged `CityRailApproach` joining `trunk_app` tangentially at `choice.trunk_j_idx`.
pub(crate) fn finalize_merged_approach(
    route_id: u32,
    end: RailThroatEnd,
    station_end_meters: Pt,
    trunk_app: &CityRailApproach,
    choice: JunctionMergeChoice,
) -> (CityRailApproach, f64, usize) {
    let mut curve = choice.curve;
    let j_out_idx = curve.len().saturating_sub(1);
    curve.extend_from_slice(&trunk_app.pts[choice.trunk_j_idx + 1..]);
    let app = CityRailApproach {
        route_id,
        end,
        splice_meters: choice.sp_pt,
        station_end_meters,
        pts: curve,
        junction_idx: Some(j_out_idx as u32),
    };
    (app, choice.sp_s, choice.sp_seg)
}

#[cfg(test)]
mod tests {
    use super::curve_crosses_polyline;

    #[test]
    fn detects_pre_junction_trunk_crossing_but_allows_clean_tangent_merge() {
        let trunk = [[0.0, 0.0], [100.0, 0.0], [200.0, 0.0], [300.0, 0.0]];
        // Clean tangent arrival from +y onto (200, 0)
        let clean = [[0.0, 80.0], [80.0, 40.0], [140.0, 12.0], [180.0, 2.0], [200.0, 0.0]];
        assert!(!curve_crosses_polyline(&clean, &trunk));

        // Crosses trunk at (100, 0) from +y to -y before looping back to (200, 0)
        let crossing = [[50.0, 40.0], [120.0, -30.0], [165.0, -10.0], [190.0, -2.0], [200.0, 0.0]];
        assert!(curve_crosses_polyline(&crossing, &trunk));
    }
}
