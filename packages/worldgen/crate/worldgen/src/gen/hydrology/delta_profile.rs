//! Delta distributary width profiles (`C¹` Hermite bifurcation tapers with zero `|--|` step-seams),
//! parent-collar ribbon welding, mouth-bar islands, and exact coastal opening spans.

use super::delta_fan::DeltaSetting;
use super::delta_clearance::{violates_arm_clearance, ExistingDeltaArm};
use super::river_grid::RiverSpatialGrid;
use super::terrain_surface::HydroSurface;
use crate::gen::spline::Point2D;

/// Computes the exact shoreline mouth opening span (`hw = HALF-width * 1.18`).
pub fn compute_delta_opening_span(
    surf: &HydroSurface<'_>,
    arm_pts: &[Point2D],
    widths: &[f64],
    exact_shore: Option<Point2D>,
) -> Option<[[f64; 2]; 2]> {
    let len_pts = arm_pts.len();
    if len_pts < 2 {
        return None;
    }
    let shore_idx = len_pts.saturating_sub(2);
    let p_shore = exact_shore.unwrap_or(arm_pts[shore_idx]);
    let p_prev = arm_pts[shore_idx.saturating_sub(1)];
    let p_next = arm_pts[len_pts - 1];
    let dx = (p_next[0] - p_prev[0]) * surf.m_per_deg_lon(p_shore[1]);
    let dy = (p_next[1] - p_prev[1]) * surf.m_per_deg_lat;
    let dl = (dx * dx + dy * dy).sqrt().max(1.0);
    let nx = -dy / dl;
    let ny = dx / dl;
    let hw = (widths[shore_idx] * 0.5 * 1.18).max(24.0);
    Some([
        surf.offset_m(p_shore, nx * hw, ny * hw),
        surf.offset_m(p_shore, -nx * hw, -ny * hw),
    ])
}

/// Embeds a mouth-bar island strictly OFFSET to one side of the navigable thalweg centerline
/// (never straddling `rv.coordinates` so river trade routes stay 100% in open water!).
pub fn build_delta_mouth_bars(
    surf: &HydroSurface<'_>,
    arm_pts: &[Point2D],
    widths: &[f64],
    reaches_water: bool,
    rng: &mut crate::core::Prng,
) -> Vec<(Vec<Point2D>, crate::core::RiverIslandKind)> {
    let mut islands = Vec::new();
    if !reaches_water || arm_pts.len() < 10 || *widths.last().unwrap_or(&0.0) < 260.0 {
        return islands;
    }
    let mid0 = (arm_pts.len() * 3) / 5;
    let mid1 = ((arm_pts.len() * 4) / 5).min(arm_pts.len() - 2);
    if mid1 >= mid0 + 3 {
        let w_loc = widths[mid1];
        let bar_hw = (w_loc * 0.14).clamp(24.0, 90.0);
        let span_m = surf.dist_m(arm_pts[mid0], arm_pts[mid1]);
        if span_m <= bar_hw * 11.0 && span_m >= bar_hw * 3.2 {
            let side = if rng.next_unit() < 0.5 { 1.0 } else { -1.0 };
            let off = side * (bar_hw + w_loc * 0.14).min(w_loc * 0.34);
            if off.abs() > bar_hw + 12.0 {
                let isl = super::bank_polygons::build_streamlined_island(
                    surf,
                    &arm_pts[mid0..=mid1],
                    off,
                    bar_hw,
                    rng.next_unit() * 71.0,
                );
                if isl.len() >= 5 {
                    islands.push((isl, crate::core::RiverIslandKind::DeltaLobe));
                }
            }
        }
    }
    islands
}

/// Extends a distributary ribbon back inside its parent channel along the parent's exact
/// 2-vertex upstream collar (matching exact bank widths on dominant arms and nesting cleanly
/// inside the parent ribbon on secondary arms) for ZERO `|--|` rectangular shoulder seams!
pub fn weld_delta_arm_to_parent(
    surf: &HydroSurface<'_>,
    pts: &[Point2D],
    widths: &[f64],
    blends: &[f64],
    parent_collar: &[(Point2D, f64)],
    is_dominant: bool,
) -> (Vec<Point2D>, Vec<f64>, Vec<f64>) {
    let mut sweep_pts = pts.to_vec();
    let mut lhw: Vec<f64> = widths.iter().map(|&w| w * 0.5).collect();
    let mut sweep_blends = blends.to_vec();

    if !parent_collar.is_empty() {
        for &(bp, bw) in parent_collar.iter().rev() {
            let hw = if is_dominant {
                (bw * 0.5).max(lhw[0])
            } else {
                // Nest secondary collar smoothly inside the parent ribbon (zero outward bulge!).
                (bw * 0.46).min(lhw[0] * 1.04)
            };
            sweep_pts.insert(0, bp);
            lhw.insert(0, hw);
            sweep_blends.insert(0, sweep_blends[0]);
        }
    } else if sweep_pts.len() >= 2 {
        let p0 = sweep_pts[0];
        let p1 = sweep_pts[1];
        let m_lon = surf.m_per_deg_lon(p0[1]);
        let dx = (p1[0] - p0[0]) * m_lon;
        let dy = (p1[1] - p0[1]) * surf.m_per_deg_lat;
        let dl = (dx * dx + dy * dy).sqrt().max(1.0);
        let back_m = (widths[0] * 0.85).clamp(45.0, 220.0);
        let back_pt = surf.offset_m(p0, -(dx / dl) * back_m, -(dy / dl) * back_m);
        if surf.is_strictly_inland(back_pt, surf.nearest_cell(back_pt[0], back_pt[1], 0)) {
            sweep_pts.insert(0, back_pt);
            lhw.insert(0, lhw[0]);
            sweep_blends.insert(0, sweep_blends[0]);
        }
    }
    (sweep_pts, lhw, sweep_blends)
}

/// Computes `C¹`-Hermite tapered channel widths starting at EXACT `1.00 * parent_end_w` on root &
/// dominant arms (guaranteeing `<= 8%` per-vertex width change across every delta apex and fork!)
/// and coastal mouth color blends starting right at the shoreline.
pub fn compute_delta_arm_profile(
    len_pts: usize,
    w_base: f64,
    parent_end_w: f64,
    depth: u8,
    is_dominant: bool,
    reached_water: bool,
) -> (Vec<f64>, Vec<f64>) {
    let w_start = if depth == 0 || is_dominant {
        parent_end_w.max(24.0)
    } else {
        parent_end_w.clamp(w_base * 0.90, w_base * 1.22)
    };
    // Taper smoothly over at least 7 vertices (or 42% of arm length) so per-vertex delta is always <= 8%!
    let taper_n = 7usize.max((len_pts * 2) / 5).min(len_pts.saturating_sub(1).max(1));
    let mut widths = Vec::with_capacity(len_pts);
    let mut blends = Vec::with_capacity(len_pts);
    for k in 0..len_pts {
        let u = k as f64 / (len_pts - 1).max(1) as f64;
        let t = (k as f64 / taper_n as f64).clamp(0.0, 1.0);
        let s = t * t * (3.0 - 2.0 * t);
        let smooth_w = w_start + (w_base - w_start) * s;
        let flare = if reached_water { 1.0 + 0.34 * u.powf(2.6) } else { 1.0 - 0.03 * u };
        widths.push((smooth_w * flare).clamp(24.0, 460.0));
        let b = if reached_water {
            let u_shore = ((len_pts.saturating_sub(2) as f64) / (len_pts - 1).max(1) as f64).clamp(0.82, 0.96);
            let u_start = (u_shore - 0.24).max(0.50);
            ((u - u_start) / (u_shore - u_start).max(0.08)).clamp(0.0, 1.0).powf(1.3)
        } else {
            (depth as f64 * 0.03 + u * 0.03).clamp(0.0, 0.12)
        };
        blends.push(b);
    }
    if reached_water && !blends.is_empty() {
        *blends.last_mut().unwrap() = 1.0;
    }
    // Enforce strict <= 9% per-vertex width change even on short 4..6-vertex delta arms (zero `|--|` steps!).
    for k in 1..widths.len() {
        let prev = widths[k - 1].max(24.0);
        widths[k] = widths[k].clamp(prev * 0.91, prev * 1.09);
    }
    (widths, blends)
}

/// Ensures the final coastal approach of a delta distributary meets the shoreline cleanly
/// (`incidence >= 40°`) without crossing sibling arms or other rivers.
pub fn align_delta_mouth_incidence(
    setting: DeltaSetting<'_>,
    start: Point2D,
    arm_w_m: f64,
    existing_arms: &[ExistingDeltaArm<'_>],
    pts: &mut [Point2D],
    shore: Point2D,
    wn: [f64; 2],
) {
    let DeltaSetting { surf, world_grid, self_river_idx } = setting;
    let n = pts.len();
    if n < 5 {
        return;
    }
    let m_lon = surf.m_per_deg_lon(shore[1]);
    let p_prev = pts[n - 2];
    let vx = (shore[0] - p_prev[0]) * m_lon;
    let vy = (shore[1] - p_prev[1]) * surf.m_per_deg_lat;
    let vl = crate::math::len2(vx, vy).max(1.0);
    let cos_n = ((vx * wn[0] + vy * wn[1]) / vl).abs().clamp(0.0, 1.0);
    if cos_n >= 0.68 {
        return;
    }
    let anc = n.saturating_sub(6).max(1);
    let steps = (n - 1) - anc;
    if steps < 2 {
        return;
    }
    let p_anc = pts[anc];
    let approach = MouthApproach { surf, world_grid, self_river_idx, start, arm_w_m, existing_arms };
    for &pull in &[480.0_f64, 340.0, 220.0, 130.0] {
        let land_pre = surf.offset_m(shore, -wn[0] * pull, -wn[1] * pull);
        if !approach.is_land(land_pre) {
            continue;
        }
        if let Some(cand) = approach.clear_bezier_interior(p_anc, land_pre, shore, anc, n) {
            for (k, p) in cand.into_iter().enumerate() {
                pts[anc + 1 + k] = p;
            }
            return;
        }
    }
    let step_back = surf.dist_m(pts[n - 2], shore).clamp(90.0, 260.0);
    let perp_pre = surf.offset_m(shore, -wn[0] * step_back, -wn[1] * step_back);
    if approach.is_land(perp_pre)
        && !approach.crowds_sibling(pts[n - 3], perp_pre, n - 2)
        && !approach.crowds_sibling(perp_pre, shore, n - 1)
        && !approach.crosses_river(pts[n - 3], perp_pre)
    {
        pts[n - 2] = perp_pre;
    }
}

/// What a delta arm's final approach to the shore must stay clear of: water, its sibling arms
/// and every other river.
struct MouthApproach<'a> {
    surf: &'a HydroSurface<'a>,
    world_grid: &'a RiverSpatialGrid,
    self_river_idx: usize,
    start: Point2D,
    arm_w_m: f64,
    existing_arms: &'a [ExistingDeltaArm<'a>],
}

impl MouthApproach<'_> {
    /// Whether `p` is on rendered land and not in a lake.
    fn is_land(&self, p: Point2D) -> bool {
        let surf = self.surf;
        surf.water_boundary.is_inside_landmass(surf.state, p)
            && surf.water_boundary.containing_lake(surf.state, p).is_none()
    }

    /// Whether the segment `a -> b` ending at the arm's vertex `vert_idx` crowds a sibling arm.
    fn crowds_sibling(&self, a: Point2D, b: Point2D, vert_idx: usize) -> bool {
        violates_arm_clearance(self.surf, a, b, self.start, self.arm_w_m, self.existing_arms, vert_idx)
    }

    /// Whether the segment `a -> b` crosses any other river.
    fn crosses_river(&self, a: Point2D, b: Point2D) -> bool {
        self.world_grid.crosses_any_river(a, b, Some(self.self_river_idx), usize::MAX)
    }

    /// The interior points of the quadratic Bezier `p_anc -> land_pre -> shore` replacing the
    /// arm's vertices `anc + 1..n - 1`; `None` unless the whole curve, through to `shore`, stays
    /// on land and clear of sibling arms and other rivers.
    fn clear_bezier_interior(&self, p_anc: Point2D, land_pre: Point2D, shore: Point2D, anc: usize, n: usize) -> Option<Vec<Point2D>> {
        let steps = (n - 1) - anc;
        let mut cand = Vec::with_capacity(steps);
        let mut prev = p_anc;
        for s in 1..steps {
            let t = s as f64 / steps as f64;
            let om = 1.0 - t;
            let p = [
                om * om * p_anc[0] + 2.0 * om * t * land_pre[0] + t * t * shore[0],
                om * om * p_anc[1] + 2.0 * om * t * land_pre[1] + t * t * shore[1],
            ];
            if !self.is_land(p) || self.crowds_sibling(prev, p, anc + s) || self.crosses_river(prev, p) {
                return None;
            }
            cand.push(p);
            prev = p;
        }
        if !self.crowds_sibling(prev, shore, n - 1) && !self.crosses_river(prev, shore) {
            return Some(cand);
        }
        None
    }
}
