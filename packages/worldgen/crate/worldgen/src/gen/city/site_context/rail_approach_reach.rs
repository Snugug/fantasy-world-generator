//! Whether the lines into a station sited somewhere can reach it at all: from a splice on each
//! line, the shortest way round at the tightest radius an approach curve may have (a turn, a
//! straight, a turn) to the lead beyond the throat, clear of what the approach must keep off. Laid
//! curves are no tighter than this, so where no such way is clear, no acceptable approach is.

use super::site_build::SiteBuild;
use super::rail_approach_curve::ApproachObstacles;
use super::rail_approach_direct::{base_splice_s, candidate_splices};
use super::rail_approach_helpers::{sample_at_arc, splice_wrong_bank, ACCEPTABLE_RADIUS_M};
use super::rail_approach_solver::{raw_entries, ApproachSite, Frame, RawEntry, Solver};
use crate::gen::city::geom_helpers::Pt;
use crate::gen::polities::rendered_dry_land_index::get_rendered_dry_land_index;
use std::f64::consts::{PI, TAU};

/// Points along a way round are tested this far apart, m (as a curve's spans are).
const STEP_M: f64 = 14.0;

/// The margin a curve keeps off its obstacles where it only grazes them, m (the soft tier of
/// `evaluate_curve_tiered_cost`, the most a curve is still acceptable with).
const SOFT_MARGIN_M: f64 = 3.5;

/// Whether every line into a station laid out at `site` that is not merged onto another's stem
/// has a way round, from some splice it may be spliced at, clear to the throat lead.
pub(crate) fn approaches_reachable(b: &SiteBuild<'_>, site: ApproachSite<'_>) -> bool {
    let ends = site.lay.throat_ends_m;
    if ends.a <= 0.0 && ends.b <= 0.0 {
        return true;
    }
    let entries = raw_entries(b, site);
    let dry_idx = get_rendered_dry_land_index(b.state);
    let s = Solver::new(b, site, &dry_idx, entries);
    (0..s.entries.len()).filter(|&i| s.shared_with[i].is_none()).all(|i| s.reachable(&s.entries[i]))
}

impl Solver<'_, '_> {
    /// Whether `ent` has a clear way round from one of its splices to the lead.
    fn reachable(&self, ent: &RawEntry) -> bool {
        let f = self.frame(ent);
        let base_s = base_splice_s(ent, &f, self.site.hub);
        candidate_splices(base_s, &f).into_iter().any(|s| self.reachable_from(ent, &f, s))
    }

    /// Whether `ent` spliced `s` metres out has a clear way round to the lead.
    fn reachable_from(&self, ent: &RawEntry, f: &Frame, s: f64) -> bool {
        let (sp_pt, sp_t, sp_seg) = sample_at_arc(&ent.pts, &ent.cum, s);
        let obs = self.obs(self.same_bank(ent, f, sp_pt, sp_seg, f.lead_pt));
        if obs.point_blocked(sp_pt[0], sp_pt[1], 4.0) || splice_wrong_bank(&self.b.q, sp_pt, f.sb_comp) || f.min_dry_s.is_some_and(|ds| s + 5.0 < ds) {
            return false;
        }
        let soft = obs.soft_copy();
        let end = (f.lead_pt, f64::atan2(-f.ex[1], -f.ex[0]));
        ways_round((sp_pt, f64::atan2(sp_t[1], sp_t[0])), end, ACCEPTABLE_RADIUS_M).into_iter().flatten().any(|w| w.clear(&soft))
    }
}

/// A way round from one heading to another: a turn on one circle, a straight, a turn on another.
pub(super) struct WayRound {
    /// For each turn: its centre, whether it is to the left, and the headings it runs between.
    turns: [(Pt, bool, f64, f64); 2],
    r: f64,
}

impl WayRound {
    /// Whether no point along it is blocked.
    fn clear(&self, obs: &ApproachObstacles) -> bool {
        let [t0, t1] = self.turns;
        let (a, b) = (on_circle(t0.0, t0.1, t0.3, self.r), on_circle(t1.0, t1.1, t1.2, self.r));
        let straight = crate::math::len2(b[0] - a[0], b[1] - a[1]);
        let n = ((straight / STEP_M).ceil() as usize).max(1);
        let along = (0..=n).map(|k| k as f64 / n as f64).map(|t| [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
        let mut pts = turn_points(t0, self.r).chain(along).chain(turn_points(t1, self.r));
        !pts.any(|p| obs.point_blocked(p[0], p[1], SOFT_MARGIN_M))
    }

    /// Samples this Dubins curve uniformly from `p0` to `p1` at approximately `step_m` spacing.
    pub(super) fn sample(&self, p0: Pt, p1: Pt, step_m: f64) -> Vec<Pt> {
        let [t0, t1] = self.turns;
        let (a, b) = (on_circle(t0.0, t0.1, t0.3, self.r), on_circle(t1.0, t1.1, t1.2, self.r));
        let straight = crate::math::len2(b[0] - a[0], b[1] - a[1]);
        let n_str = ((straight / step_m).ceil() as usize).max(1);
        let along = (0..=n_str).map(|k| k as f64 / n_str as f64).map(|t| [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
        let mut out: Vec<Pt> = Vec::new();
        let mut push = |p: Pt| {
            if out.last().is_none_or(|&q| crate::math::len2(p[0] - q[0], p[1] - q[1]) >= 1.5) {
                out.push(p);
            }
        };
        push(p0);
        for p in turn_points_step(t0, self.r, step_m).chain(along).chain(turn_points_step(t1, self.r, step_m)) {
            push(p);
        }
        if out.last().is_some_and(|&q| crate::math::len2(p1[0] - q[0], p1[1] - q[1]) >= 1e-3) {
            out.push(p1);
        }
        out
    }
}

/// The point on the circle round `c` (of radius `r`, turned round to the left or not) where the
/// heading is `h`.
fn on_circle(c: Pt, left: bool, h: f64, r: f64) -> Pt {
    let (s, co) = h.sin_cos();
    if left { [c[0] + r * s, c[1] - r * co] } else { [c[0] - r * s, c[1] + r * co] }
}

/// How far a turn to the left (or not) from heading `h0` to `h1` turns, in `[0, 2π)`.
fn turned(left: bool, h0: f64, h1: f64) -> f64 {
    (if left { h1 - h0 } else { h0 - h1 }).rem_euclid(TAU)
}

/// Points along the turn `(c, left, h0, h1)`.
fn turn_points(turn: (Pt, bool, f64, f64), r: f64) -> impl Iterator<Item = Pt> {
    turn_points_step(turn, r, STEP_M)
}

/// Points along the turn `(c, left, h0, h1)` spaced by `step_m`.
fn turn_points_step((c, left, h0, h1): (Pt, bool, f64, f64), r: f64, step_m: f64) -> impl Iterator<Item = Pt> {
    let sweep = turned(left, h0, h1);
    let n = ((sweep * r / step_m).ceil() as usize).max(1);
    let sign = if left { 1.0 } else { -1.0 };
    (0..=n).map(move |k| on_circle(c, left, h0 + sign * sweep * k as f64 / n as f64, r))
}

/// The centre of the circle of radius `r` turned round to the left (or not) from `p` heading `h`.
fn centre(p: Pt, h: f64, left: bool, r: f64) -> Pt {
    let (s, c) = h.sin_cos();
    let side = if left { 1.0 } else { -1.0 };
    [p[0] - side * r * s, p[1] + side * r * c]
}

/// The four ways round from `(p0, h0)` to `(p1, h1)` at radius `r` (left or right, straight, left
/// or right) that exist and turn no more than half round on either circle.
pub(super) fn ways_round((p0, h0): (Pt, f64), (p1, h1): (Pt, f64), r: f64) -> [Option<WayRound>; 4] {
    [(true, true), (false, false), (true, false), (false, true)].map(|(l0, l1)| {
        let (c0, c1) = (centre(p0, h0, l0, r), centre(p1, h1, l1, r));
        let d = [c1[0] - c0[0], c1[1] - c0[1]];
        let dist = crate::math::len2(d[0], d[1]);
        let beta = f64::atan2(d[1], d[0]);
        let h = match (l0, l1) {
            (true, true) | (false, false) => beta,
            _ if dist < 2.0 * r => return None,
            (true, false) => beta + (2.0 * r / dist).asin(),
            (false, true) => beta - (2.0 * r / dist).asin(),
        };
        (turned(l0, h0, h) <= PI && turned(l1, h, h1) <= PI).then_some(WayRound { turns: [(c0, l0, h0, h), (c1, l1, h, h1)], r })
    })
}
