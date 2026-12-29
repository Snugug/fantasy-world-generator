//! An approach solved on its own: a smooth dry curve from a splice point on the route to the lead
//! beyond the station throat, the best of several splices along the route.

use super::rail_approach_curve::{curve_shape, evaluate_curve, solve_smooth_dry_approach, ApproachObstacles, CurveMetrics};
use super::rail_approach_grid::is_sharp_raw_neighborhood;
use super::rail_approach_helpers::{append_straight_lead, points_same_bank, sample_at_arc, splice_wrong_bank};
use super::rail_approach_solver::{Frame, RawEntry, Solver, Spliced};
use crate::core::CityRailApproach;
use crate::gen::city::geom_helpers::Pt;

/// Tiered curve cost: hard obstacles (`1.5 m` ocean/lake, `5.5 m` same-bank river, `1.04x` civic
/// plaza, `10 m` harbor quay) keep the `10_000_000` hard penalty; grazing only the outer `6 m` /
/// `22 m` comfort buffer incurs a soft `+20_000` penalty so comfort padding never forces `< 110 m` kinks.
pub(crate) fn evaluate_curve_tiered_cost(pts: &[Pt], obs: &ApproachObstacles) -> (CurveMetrics, f64) {
    let strict = evaluate_curve(pts, obs, 6.0);
    if strict.blocked == 0 {
        return (strict, strict.cost());
    }
    let soft_obs = obs.soft_copy();
    let soft = evaluate_curve(pts, &soft_obs, 3.5);
    if soft.blocked == 0 {
        (soft, soft.cost() + strict.blocked as f64 * 20_000.0)
    } else {
        (strict, strict.cost())
    }
}

/// A splice tried: the curve laid from it, where it is, and its cost (of which `kept` is for the
/// route it leaves in place).
struct Choice {
    curve: Vec<Pt>,
    sp_pt: Pt,
    s: f64,
    seg: usize,
    cost: f64,
    kept: f64,
}

impl Choice {
    /// What the curve it lays costs.
    fn curve_cost(&self) -> f64 {
        self.cost - self.kept
    }
}

/// How far out along `ent` to splice first: past the lead and the hub's reach, straight out ahead
/// of the throat if it can be.
pub(super) fn base_splice_s(ent: &RawEntry, f: &Frame, hub: Pt) -> f64 {
    let (lead_pt, ex) = (f.lead_pt, f.ex);
    ent.pts
        .iter()
        .zip(ent.cum.iter())
        .find(|&(p, &s)| {
            let fwd = (p[0] - lead_pt[0]) * ex[0] + (p[1] - lead_pt[1]) * ex[1];
            s <= f.max_s
                && fwd >= 240.0
                && crate::math::len2(p[0] - hub[0], p[1] - hub[1]) >= f.min_r_hub
                && crate::math::len2(p[0] - lead_pt[0], p[1] - lead_pt[1]) >= 460.0
        })
        .or_else(|| {
            ent.pts.iter().zip(ent.cum.iter()).find(|&(p, &s)| {
                s <= f.max_s
                    && crate::math::len2(p[0] - hub[0], p[1] - hub[1]) >= f.min_r_hub
                    && crate::math::len2(p[0] - lead_pt[0], p[1] - lead_pt[1]) >= 360.0
            })
        })
        .map(|(_, &s)| s)
        .unwrap_or(f.max_s.min((f.min_r_hub + 200.0).min(*ent.cum.last().unwrap_or(&0.0))))
}

/// Where along `ent` (within `max_s`) the line last stands on land before a stretch of it runs
/// out over sea or lake: a bridge's abutment. Splices beyond it are in the water, so an approach
/// that is to leave the bridge in a fair curve must be spliced right there, on the bridge's line.
pub(super) fn shore_splice_s(obs: &ApproachObstacles, ent: &RawEntry, max_s: f64) -> Option<f64> {
    let wet = |p: Pt| obs.is_ocean_or_lake_world(p[0], p[1]);
    let seg_wet = |a: Pt, b: Pt| {
        let steps = ((crate::math::len2(b[0] - a[0], b[1] - a[1]) / 15.0).ceil() as usize).max(1);
        (1..=steps).map(|k| k as f64 / steps as f64).any(|t| wet([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]))
    };
    let k = (1..ent.pts.len())
        .take_while(|&k| ent.cum[k - 1] <= max_s)
        .find(|&k| seg_wet(ent.pts[k - 1], ent.pts[k]))?;
    (!wet(ent.pts[k - 1])).then_some(ent.cum[k - 1])
}

/// The splice distances tried: steps out from `base_s`, past the first dry point, and at the
/// shore where the line runs out over water.
pub(super) fn candidate_splices(base_s: f64, f: &Frame) -> Vec<f64> {
    let mut cand_ss: Vec<f64> = Vec::new();
    let mut add = |s: f64| {
        let s = s.clamp(240.0_f64.min(f.max_s), f.max_s);
        if !cand_ss.iter().any(|&x| (x - s).abs() < 40.0) {
            cand_ss.push(s);
        }
    };
    for &delta in &[0.0_f64, 280.0, 620.0, 1_040.0, 1_560.0, -220.0] {
        add(base_s + delta);
    }
    if let Some(ds) = f.min_dry_s {
        for &extra in &[0.0_f64, 260.0, 540.0] {
            add(ds + extra);
        }
    }
    if let Some(shore) = f.shore_s {
        // Keep the exact dry bridge abutment even when it lies closer than 240 m to the station
        // origin (clamping up to 240 m would push the splice back out into the sea/lake).
        let s = shore.clamp(0.0, f.max_s);
        if !cand_ss.iter().any(|&x| (x - s).abs() < 40.0) {
            cand_ss.push(s);
        }
    }
    cand_ss
}

/// What the shape of the line an approach spliced at `(sp_pt, sp_seg)` leaves in place costs: the
/// route from the splice out to the farthest splice tried (`max_s`), whose turns the corridor keeps.
/// Every splice is judged over the same stretch of line, the curve it lays plus the route it leaves.
fn kept_route_cost(ent: &RawEntry, (sp_pt, sp_seg): (Pt, usize), max_s: f64) -> f64 {
    let last = ent.cum.iter().position(|&c| c >= max_s).unwrap_or(ent.pts.len() - 1);
    if last <= sp_seg {
        return 0.0;
    }
    let mut kept = Vec::with_capacity(last - sp_seg + 1);
    kept.push(sp_pt);
    kept.extend_from_slice(&ent.pts[sp_seg + 1..=last]);
    let m = curve_shape(&kept);
    m.cost() - m.length_m * 0.20
}

/// The curve from the splice `(sp_pt, sp_t, sp_seg)` to `lead`, then straight to the throat; and
/// the same with the route point beyond the splice before it, to judge the join.
fn lay_curve(ent: &RawEntry, (sp_pt, sp_t, sp_seg): (Pt, Pt, usize), lead: Pt, f: &Frame, obs: &ApproachObstacles) -> (Vec<Pt>, Vec<Pt>) {
    let (mut curve, _) = solve_smooth_dry_approach(sp_pt, sp_t, lead, [-f.ex[0], -f.ex[1]], obs);
    append_straight_lead(&mut curve, lead, f.throat_pt);
    let mut chk = Vec::with_capacity(curve.len() + 1);
    if sp_seg + 1 < ent.pts.len() {
        chk.push(ent.pts[sp_seg + 1]);
    }
    chk.extend_from_slice(&curve);
    (curve, chk)
}

impl Solver<'_, '_> {
    /// Entry `idx` solved on its own.
    pub(super) fn direct(&mut self, idx: usize, f: &Frame) -> Spliced {
        let ent = &self.entries[idx];
        let base_s = base_splice_s(ent, f, self.site.hub);
        let mut best: Option<Choice> = None;
        for s in candidate_splices(base_s, f) {
            self.try_splice(ent, f, s, &mut best);
        }
        let mut best = best.expect("at least one splice is tried");
        if best.curve_cost() > 55_000.0 {
            self.relaxed_retry(ent, f, &mut best);
        }
        let app = CityRailApproach {
            route_id: ent.route_id,
            end: ent.end,
            splice_meters: best.sp_pt,
            station_end_meters: ent.pts[0],
            pts: best.curve,
            junction_idx: None,
        };
        (app, best.s, best.seg)
    }

    /// Whether a river between the splice and `lead` lies on one bank of the line (an obstacle)
    /// rather than across it.
    pub(super) fn same_bank(&self, ent: &RawEntry, f: &Frame, sp_pt: Pt, sp_seg: usize, lead: Pt) -> bool {
        f.sb_comp.is_some() || points_same_bank(&self.b.q, sp_pt, lead, &ent.pts[..=(sp_seg + 1).min(ent.pts.len() - 1)])
    }

    /// Lays the curve from `s` metres out and keeps it in `best` if it costs less.
    fn try_splice(&self, ent: &RawEntry, f: &Frame, s: f64, best: &mut Option<Choice>) {
        let (sp_pt, sp_t, sp_seg) = sample_at_arc(&ent.pts, &ent.cum, s);
        let obs = self.obs(self.same_bank(ent, f, sp_pt, sp_seg, f.lead_pt));
        let sp_blocked = obs.point_blocked(sp_pt[0], sp_pt[1], 4.0)
            || splice_wrong_bank(&self.b.q, sp_pt, f.sb_comp)
            || f.min_dry_s.is_some_and(|ds| s + 5.0 < ds);
        if sp_blocked && best.as_ref().is_some_and(|c| c.curve_cost() < 50_000.0) {
            return;
        }
        let (curve, chk) = lay_curve(ent, (sp_pt, sp_t, sp_seg), f.lead_pt, f, &obs);
        let (_, mut cost) = evaluate_curve_tiered_cost(&chk, &obs);
        let kept = kept_route_cost(ent, (sp_pt, sp_seg), f.max_s);
        cost += kept;
        if sp_blocked {
            cost += 15_000_000.0;
        }
        if is_sharp_raw_neighborhood(&ent.pts, sp_seg) {
            cost += 2_500.0;
        }
        if best.as_ref().is_none_or(|c| cost < c.cost) {
            *best = Some(Choice { curve, sp_pt, s, seg: sp_seg, cost, kept });
        }
    }

    /// No splice laid a cheap curve: tries further out, a shorter lead, and the plaza ring itself
    /// rather than its comfort margin.
    fn relaxed_retry(&self, ent: &RawEntry, f: &Frame, best: &mut Choice) {
        let hub = self.site.hub;
        let best_s = best.s;
        let far_s = (best_s + 560.0).min(f.max_s);
        let short_lead = [hub[0] + f.ex[0] * (f.throat_len + 20.0), hub[1] + f.ex[1] * (f.throat_len + 20.0)];
        for &(s, lp, relax_plaza) in &[
            (best_s, f.lead_pt, true),
            (far_s, f.lead_pt, true),
            (best_s, short_lead, false),
            (far_s, short_lead, false),
            (far_s, short_lead, true),
        ] {
            if relax_plaza && !self.check_plaza {
                continue;
            }
            let (sp_pt, sp_t, sp_seg) = sample_at_arc(&ent.pts, &ent.cum, s);
            let mut obs = self.obs(self.same_bank(ent, f, sp_pt, sp_seg, lp));
            if relax_plaza {
                // Keep strictly outside the realized civic plaza, 2 m beyond its furthest corner.
                obs.plaza_r = super::rail_approach_curve::plaza_reach_m(self.b.base_radius_m) + 2.0;
            }
            let (curve, chk) = lay_curve(ent, (sp_pt, sp_t, sp_seg), lp, f, &obs);
            let (m, cost) = evaluate_curve_tiered_cost(&chk, &obs);
            let kept = kept_route_cost(ent, (sp_pt, sp_seg), f.max_s);
            let cost = cost + kept;
            if m.min_radius_m >= 112.0 && cost < best.cost {
                *best = Choice { curve, sp_pt, s, seg: sp_seg, cost, kept };
            }
        }
    }
}
