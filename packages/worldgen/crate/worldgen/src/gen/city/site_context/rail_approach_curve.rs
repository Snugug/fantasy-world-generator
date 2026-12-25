//! Obstacle-aware, minimum-curve-radius railway approach curve synthesis (C1 cubic Hermite,
//! 1-waypoint composite spline, and dry-preserving curvature fairing).

use super::get_world_water_index::HarborWaterfront;
use super::dry_grid_route::dry_grid_fallback_curve;
use super::rail_approach_grid::{polish_approach_curve, signed_turn_rad};
use super::rail_approach_sweep::search_hermite_and_waypoint;
use super::rail_approach_helpers::{point_near_harbor_quay, resample_uniform, ACCEPTABLE_RADIUS_M};
use super::site_queries::SiteQueries;
use crate::gen::city::geom_helpers::Pt;
use crate::gen::polities::rendered_dry_land_index::RenderedDryLandIndex;

#[derive(Clone, Copy)]
pub(crate) struct ApproachObstacles<'a> {
    pub q: &'a SiteQueries,
    pub dry_idx: &'a RenderedDryLandIndex,
    pub origin_lon: f64,
    pub origin_lat: f64,
    pub m_per_deg_lon: f64,
    pub m_per_deg_lat: f64,
    pub clip_bound_m: f64,
    pub base_radius_m: f64,
    pub center: Pt,
    pub plaza_r: f64,
    pub check_plaza: bool,
    pub harbor: Option<&'a HarborWaterfront>,
    pub quay_pad: f64,
    pub same_bank_river: bool,
}

/// How far from the town's centre its civic plaza can reach (m), whatever its shape
/// (`build_plaza_ring`): the wide corners of a trapezoid one, `2.1` plaza radii wide and `1.65`
/// deep, lie furthest out; no other shape reaches as far.
pub(crate) fn plaza_reach_m(base_radius_m: f64) -> f64 {
    crate::math::clamp_nan_hi(base_radius_m * 0.16, 16.0, 84.0) * crate::math::len2(2.1 * 0.5, 1.65 * 0.5)
}

impl ApproachObstacles<'_> {
    pub(crate) fn soft_copy(&self) -> Self {
        let mut s = *self;
        s.plaza_r = plaza_reach_m(self.base_radius_m) + 2.0;
        s.quay_pad = 12.0;
        s
    }

    pub(crate) fn is_ocean_or_lake_world(&self, x: f64, y: f64) -> bool {
        let lim = self.clip_bound_m - 16.0;
        if x.abs() < lim && y.abs() < lim {
            return self.q.is_in_ocean_or_lake(x, y);
        }
        let lon = self.origin_lon + x / self.m_per_deg_lon;
        let lat = self.origin_lat + y / self.m_per_deg_lat;
        !self.dry_idx.is_land_not_ocean_or_lake(lon, lat)
    }

    pub(crate) fn near_quay(&self, x: f64, y: f64, pad: f64) -> bool {
        self.harbor.is_some_and(|hw| point_near_harbor_quay(hw, self.base_radius_m, x, y, pad))
    }

    pub(crate) fn point_blocked(&self, x: f64, y: f64, margin_m: f64) -> bool {
        if self.is_ocean_or_lake_world(x, y) {
            return true;
        }
        if margin_m > 0.0 && (!self.q.full_box_dry_land || x.abs() >= self.clip_bound_m - 24.0 || y.abs() >= self.clip_bound_m - 24.0) {
            for &(ox, oy) in &[(margin_m, 0.0), (-margin_m, 0.0), (0.0, margin_m), (0.0, -margin_m)] {
                if self.is_ocean_or_lake_world(x + ox, y + oy) {
                    return true;
                }
            }
        }
        if self.check_plaza && crate::math::len2(x - self.center[0], y - self.center[1]) < self.plaza_r {
            return true;
        }
        if self.near_quay(x, y, self.quay_pad) {
            return true;
        }
        if self.same_bank_river && self.q.is_in_river(x, y, margin_m.max(5.5)) {
            return true;
        }
        false
    }

    pub(crate) fn segment_blocked(&self, a: Pt, b: Pt, margin_m: f64) -> bool {
        let d = crate::math::len2(b[0] - a[0], b[1] - a[1]);
        let steps = ((d / 14.0).ceil() as usize).clamp(1, 32);
        for s in 0..=steps {
            let t = s as f64 / steps as f64;
            if self.point_blocked(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, margin_m) {
                return true;
            }
        }
        false
    }
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct CurveMetrics {
    pub blocked: usize,
    pub max_vtx_deg: f64,
    pub max_30m_deg: f64,
    pub min_radius_m: f64,
    pub zigzags: usize,
    pub max_win_cum_deg: f64,
    pub length_m: f64,
}

impl CurveMetrics {
    pub(crate) fn is_ideal(&self) -> bool {
        self.blocked == 0 && self.max_vtx_deg <= 24.0 && self.max_30m_deg <= 18.0
            && self.min_radius_m >= 160.0 && self.zigzags == 0 && self.max_win_cum_deg <= 85.0
    }

    pub(crate) fn is_acceptable(&self) -> bool {
        self.blocked == 0 && self.max_vtx_deg <= 32.0 && self.max_30m_deg <= 22.0
            && self.min_radius_m >= ACCEPTABLE_RADIUS_M && self.zigzags == 0 && self.max_win_cum_deg <= 95.0
    }

    pub(crate) fn cost(&self) -> f64 {
        let mut c = self.blocked as f64 * 10_000_000.0 + self.length_m * 0.20;
        if self.min_radius_m < 190.0 {
            c += (190.0 - self.min_radius_m).powi(2) * 12.0;
        }
        if self.max_30m_deg > 16.0 {
            c += (self.max_30m_deg - 16.0).powi(2) * 220.0;
        }
        if self.max_vtx_deg > 24.0 {
            c += (self.max_vtx_deg - 24.0).powi(2) * 240.0;
        }
        c += self.zigzags as f64 * 80_000.0;
        if self.max_win_cum_deg > 85.0 {
            c += (self.max_win_cum_deg - 85.0).powi(2) * 140.0;
        }
        c
    }
}

pub(crate) fn evaluate_curve(pts: &[Pt], obs: &ApproachObstacles, margin_m: f64) -> CurveMetrics {
    let res = resample_uniform(pts, 30.0);
    let mut m = shape_of(pts, &res);
    // Count blocked 30 m interior spans so obstacle cost is invariant to input vertex density.
    m.blocked = res
        .windows(2)
        .enumerate()
        .filter(|&(i, w)| i > 0 && i + 1 < res.len() - 1 && obs.segment_blocked(w[0], w[1], margin_m))
        .count();
    m
}

/// The shape of `pts` (its turns, radius and length), whatever is in its way.
pub(crate) fn curve_shape(pts: &[Pt]) -> CurveMetrics {
    shape_of(pts, &resample_uniform(pts, 30.0))
}

/// The shape of `pts`, given it resampled every 30 m as `res`.
fn shape_of(pts: &[Pt], res: &[Pt]) -> CurveMetrics {
    let mut length_m = 0.0;
    let mut max_vtx_deg = 0.0f64;
    for w in pts.windows(2) {
        length_m += crate::math::len2(w[1][0] - w[0][0], w[1][1] - w[0][1]);
    }
    for w in pts.windows(3) {
        let d1 = crate::math::len2(w[1][0] - w[0][0], w[1][1] - w[0][1]);
        let d2 = crate::math::len2(w[2][0] - w[1][0], w[2][1] - w[1][1]);
        if d1 >= 3.0 && d2 >= 3.0 {
            max_vtx_deg = max_vtx_deg.max(signed_turn_rad(w[0], w[1], w[2]).abs().to_degrees());
        }
    }
    let mut turns = Vec::with_capacity(res.len());
    let mut max_30m_deg = 0.0f64;
    let mut min_radius_m = f64::INFINITY;
    for res_step in [30.0_f64, 20.0] {
        let rpts = if res_step == 30.0 { res } else { &resample_uniform(pts, res_step) };
        for w in rpts.windows(3) {
            let tr = signed_turn_rad(w[0], w[1], w[2]);
            if tr.abs() > 1e-4 {
                let ch = 0.5 * (crate::math::len2(w[1][0] - w[0][0], w[1][1] - w[0][1]) + crate::math::len2(w[2][0] - w[1][0], w[2][1] - w[1][1]));
                min_radius_m = min_radius_m.min(ch / (2.0 * (tr.abs() * 0.5).sin().max(1e-6)));
            }
        }
    }
    for w in res.windows(3) {
        let deg = signed_turn_rad(w[0], w[1], w[2]).to_degrees();
        turns.push(deg);
        max_30m_deg = max_30m_deg.max(deg.abs());
    }
    let mut max_win_cum_deg = 0.0f64;
    for i in 0..turns.len() {
        let end = (i + 10).min(turns.len());
        let sum: f64 = turns[i..end].iter().map(|t| t.abs()).sum();
        max_win_cum_deg = max_win_cum_deg.max(sum);
    }
    let mut zigzags = 0usize;
    for i in 0..turns.len() {
        if turns[i].abs() < 18.0 {
            continue;
        }
        for j in (i + 1)..(i + 4).min(turns.len()) {
            if turns[j].abs() >= 18.0 && turns[i] * turns[j] < 0.0 {
                zigzags += 1;
                break;
            }
        }
    }
    CurveMetrics { blocked: 0, max_vtx_deg, max_30m_deg, min_radius_m, zigzags, max_win_cum_deg, length_m }
}

/// Evaluates `curve` including virtual tangent extensions (`p0 - 40*t0` before start, `p1 + 40*t1`
/// after end) so joint kinks at BOTH `splice_pt` and `lead_pt` are strictly penalized.
pub(crate) fn eval_with_end_tangents(curve: &[Pt], t0: Pt, t1: Pt, obs: &ApproachObstacles, margin: f64) -> CurveMetrics {
    if curve.len() < 2 {
        return evaluate_curve(curve, obs, margin);
    }
    let p0 = curve[0];
    let p1 = *curve.last().unwrap();
    let mut ext = Vec::with_capacity(curve.len() + 2);
    ext.push([p0[0] - t0[0] * 40.0, p0[1] - t0[1] * 40.0]);
    ext.extend_from_slice(curve);
    ext.push([p1[0] + t1[0] * 40.0, p1[1] + t1[1] * 40.0]);
    evaluate_curve(&ext, obs, margin)
}

/// Solves a smooth, minimum-curve-radius dry railway curve from `p0` (unit tangent `t0`) to `p1`
/// (unit tangent `t1`). Hermite handle weights center around `1.0–1.25 * chord` (constant-speed
/// circular-arc velocity) so endpoints never pinch to tight radii.
pub(crate) fn solve_smooth_dry_approach(
    p0: Pt,
    t0: Pt,
    p1: Pt,
    t1: Pt,
    obs: &ApproachObstacles,
) -> (Vec<Pt>, CurveMetrics) {
    let margin = 6.0;
    let (mut best_pts, best_m, _) = search_hermite_and_waypoint(p0, t0, p1, t1, obs, margin);
    if best_m.is_ideal() {
        return (best_pts, best_m);
    }
    if best_m.is_acceptable() {
        return polish_approach_curve(best_pts, t0, t1, obs, margin, 32);
    }
    let (pol_pts, pol_m) = polish_approach_curve(best_pts, t0, t1, obs, margin, 80);
    if pol_m.is_acceptable() {
        return (pol_pts, pol_m);
    }
    best_pts = pol_pts;
    let best_cost = pol_m.cost();
    if let Some(grid_pts) = dry_grid_fallback_curve(p0, t0, p1, t1, obs, margin) {
        let (gp, gm) = polish_approach_curve(grid_pts, t0, t1, obs, margin, 80);
        if gm.cost() < best_cost {
            best_pts = gp;
        }
    }
    let mut fm = eval_with_end_tangents(&best_pts, t0, t1, obs, margin);
    if fm.min_radius_m < 124.0 {
        let soft_obs = obs.soft_copy();
        let (sp, _, _) = search_hermite_and_waypoint(p0, t0, p1, t1, &soft_obs, 3.5);
        let (sp, sm) = polish_approach_curve(sp, t0, t1, &soft_obs, 3.5, 96);
        if sm.blocked == 0 && sm.min_radius_m > fm.min_radius_m {
            best_pts = sp;
            fm = sm;
        }
        let (gp, gm) = polish_approach_curve(best_pts.clone(), t0, t1, &soft_obs, 3.5, 140);
        if gm.blocked == 0 && gm.min_radius_m > fm.min_radius_m {
            best_pts = gp;
            fm = gm;
        }
    }
    (best_pts, fm)
}
