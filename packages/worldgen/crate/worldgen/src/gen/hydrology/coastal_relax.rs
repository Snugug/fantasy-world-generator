//! Estuary funnel curvature relaxation (`R1`, `R13`) and oblique/hooked coastal final-approach
//! straightening (`R31`, `R32`, `R43`) for non-delta ocean mouths.

use super::coastal_approach::{compute_dist_back, effective_half_width};
use super::terrain_surface::HydroSurface;
use crate::core::RiverMouthKind;
use crate::gen::spline::Point2D;

/// The lower funnel of an estuary: the stem from vertex `est_start` down to the shoreline point
/// `sp` (outward normal `wn`), with each vertex's distance back from the mouth.
struct EstuaryFunnelReach<'a> {
    surf: &'a HydroSurface<'a>,
    widths: &'a [f64],
    db: Vec<f64>,
    est_start: usize,
    sp: Point2D,
    wn: [f64; 2],
}

/// Gently relaxes tight S-bends over the lower estuary funnel (`0..0.78 * L_b`, capped at `9 km`)
/// strictly inland and clear of coastline setback, so estuaries open as smooth trumpet funnels.
pub fn relax_estuary_funnel(
    surf: &HydroSurface<'_>,
    pts: &mut [Point2D],
    widths: &[f64],
    min_start: usize,
    last_conf_idx: Option<usize>,
    sp: Point2D,
    wn: [f64; 2],
) {
    let n = pts.len();
    if n < 8 {
        return;
    }
    let db = compute_dist_back(surf, pts);
    let total_len = db[0].max(1000.0);
    let lb = (widths[n - 1].max(24.0) * 40.0).clamp(4_500.0, 14_000.0).min(total_len * 0.22);
    let reach = (lb * 0.78).min(9_000.0);
    let floor_k = last_conf_idx.map(|c| c + 2).unwrap_or(min_start + 1).max(3);
    let est_start = db.iter().position(|&d| d <= reach).unwrap_or(n - 1).max(floor_k);
    if est_start + 3 >= n {
        return;
    }
    let funnel = EstuaryFunnelReach { surf, widths, db, est_start, sp, wn };
    funnel.pull_toward_trumpet_axis(pts);

    // Guide `pts[n-2]` gently along `-wn` so the funnel mouth aims straight seaward.
    let ds_last = surf.dist_m(pts[n - 2], sp).clamp(180.0, 480.0);
    let ideal_pre = surf.offset_m(sp, -wn[0] * ds_last, -wn[1] * ds_last);
    for &blend in &[0.65_f64, 0.40, 0.20] {
        let cand = [
            pts[n - 2][0] + (ideal_pre[0] - pts[n - 2][0]) * blend,
            pts[n - 2][1] + (ideal_pre[1] - pts[n - 2][1]) * blend,
        ];
        if surf.is_strictly_inland(cand, surf.nearest_cell(cand[0], cand[1], 0)) {
            pts[n - 2] = cand;
            break;
        }
    }

    funnel.smooth_curvature(pts);
}

impl EstuaryFunnelReach<'_> {
    /// First gently unwind multi-kilometer S-bends / hairpins in the lower estuary funnel toward
    /// a C¹ cubic Hermite trumpet axis from `(pts[est_start], t_in)` to `(sp, wn)`, preserving
    /// natural gentle curvature while eliminating pinched S-bends (`R1`, `R13`, etc.).
    fn pull_toward_trumpet_axis(&self, pts: &mut [Point2D]) {
        let (surf, est_start, sp, wn) = (self.surf, self.est_start, self.sp, self.wn);
        let m_lon = surf.m_per_deg_lon(sp[1]);
        let p0 = pts[est_start];
        let p_pre = pts[est_start.saturating_sub(1)];
        let mut t0x = (p0[0] - p_pre[0]) * m_lon;
        let mut t0y = (p0[1] - p_pre[1]) * surf.m_per_deg_lat;
        let t0l = crate::math::len2(t0x, t0y).max(1.0);
        t0x /= t0l;
        t0y /= t0l;
        let chord_m = surf.dist_m(p0, sp).max(400.0);
        let handle_m = (chord_m * 0.65).clamp(400.0, 4500.0);
        let tan0 = [t0x * handle_m / m_lon, t0y * handle_m / surf.m_per_deg_lat];
        let tan1 = [wn[0] * handle_m / m_lon, wn[1] * handle_m / surf.m_per_deg_lat];

        for &max_blend in &[0.62_f64, 0.42, 0.24] {
            if let Some(cand_pts) = self.blended_toward_axis(pts, tan0, tan1, max_blend) {
                for (k, p) in cand_pts.into_iter().enumerate() {
                    pts[est_start + 1 + k] = p;
                }
                break;
            }
        }
    }

    /// The funnel's interior vertices moved up to `max_blend` of the way onto the Hermite axis
    /// with end tangents `tan0`/`tan1`; `None` if any moved vertex would leave dry land, cross
    /// the shoreline, or crowd it.
    fn blended_toward_axis(&self, pts: &[Point2D], tan0: [f64; 2], tan1: [f64; 2], max_blend: f64) -> Option<Vec<Point2D>> {
        let (surf, db, est_start, sp) = (self.surf, &self.db, self.est_start, self.sp);
        let n = pts.len();
        let p0 = pts[est_start];
        let span_d = db[est_start].max(1.0);
        let mut cand_pts: Vec<Point2D> = Vec::with_capacity(n - 1 - est_start);
        let mut prev_p = p0;
        for i in (est_start + 1)..(n - 1) {
            let u = ((span_d - db[i]) / span_d).clamp(0.0, 1.0);
            let h00 = 2.0 * u * u * u - 3.0 * u * u + 1.0;
            let h10 = u * u * u - 2.0 * u * u + u;
            let h01 = -2.0 * u * u * u + 3.0 * u * u;
            let h11 = u * u * u - u * u;
            let hx = h00 * p0[0] + h10 * tan0[0] + h01 * sp[0] + h11 * tan1[0];
            let hy = h00 * p0[1] + h10 * tan0[1] + h01 * sp[1] + h11 * tan1[1];
            let w = max_blend * (u * u * (3.0 - 2.0 * u));
            let cand = [pts[i][0] + (hx - pts[i][0]) * w, pts[i][1] + (hy - pts[i][1]) * w];
            let c = surf.nearest_cell(cand[0], cand[1], 0);
            if !surf.is_strictly_inland(cand, c)
                || surf.water_boundary.exact_segment_crossing(surf.state, prev_p, cand, 0).is_some()
            {
                return None;
            }
            if db[i] >= 550.0 {
                let clear = (effective_half_width(self.widths, db, i, RiverMouthKind::Estuary) * 1.15).max(170.0);
                if surf.water_boundary.has_shoreline_within(cand, clear, 0) {
                    return None;
                }
            }
            cand_pts.push(cand);
            prev_p = cand;
        }
        Some(cand_pts)
    }

    /// 14 passes of curvature-relaxing smoothing over the lower estuary funnel (pinning `est_start` & `sp`).
    fn smooth_curvature(&self, pts: &mut [Point2D]) {
        let (surf, db) = (self.surf, &self.db);
        let n = pts.len();
        for _ in 0..14 {
            let prev = pts.to_vec();
            for i in (self.est_start + 1)..(n - 1) {
                let mid = [0.5 * (prev[i - 1][0] + prev[i + 1][0]), 0.5 * (prev[i - 1][1] + prev[i + 1][1])];
                let cand = [prev[i][0] + (mid[0] - prev[i][0]) * 0.48, prev[i][1] + (mid[1] - prev[i][1]) * 0.48];
                let c = surf.nearest_cell(cand[0], cand[1], 0);
                if !surf.is_strictly_inland(cand, c) {
                    continue;
                }
                if db[i] >= 550.0 {
                    let clear = (effective_half_width(self.widths, db, i, RiverMouthKind::Estuary) * 1.15).max(170.0);
                    if surf.water_boundary.has_shoreline_within(cand, clear, 0)
                        && !surf.water_boundary.has_shoreline_within(prev[i], clear, 0)
                    {
                        continue;
                    }
                }
                pts[i] = cand;
            }
        }
    }
}

/// Straightens oblique (`< 42°`) or sharply hooked (`> 46°`) final coastal approaches on Simple/Ria
/// mouths via a smooth dry-land quadratic Bezier into `sp` along `wn`, with dry-smoothing fallback.
pub fn straighten_final_approach(
    surf: &HydroSurface<'_>,
    pts: &mut [Point2D],
    min_start: usize,
    last_conf_idx: Option<usize>,
    sp: Point2D,
    wn: [f64; 2],
) {
    let n = pts.len();
    if n < 6 {
        return;
    }
    let (cos_n, worst_hook) = approach_incidence_and_worst_hook(surf, pts, sp, wn);
    if cos_n >= 0.67 && worst_hook <= 46.0 {
        return;
    }

    let floor_k = last_conf_idx.map(|c| c + 2).unwrap_or(min_start + 1).max(2);
    let anchor_k = n.saturating_sub(7).max(floor_k);
    let steps = (n - 1).saturating_sub(anchor_k);
    if steps >= 2 {
        let p_anc = pts[anchor_k];
        for &pull_len in &[520.0_f64, 380.0, 260.0, 160.0] {
            let land_entry = surf.offset_m(sp, -wn[0] * pull_len, -wn[1] * pull_len);
            if !surf.is_strictly_inland(land_entry, surf.nearest_cell(land_entry[0], land_entry[1], 0)) {
                continue;
            }
            if let Some(cand_tail) = inland_bezier_interior(surf, p_anc, land_entry, sp, steps) {
                for (k, p) in cand_tail.into_iter().enumerate() {
                    pts[anchor_k + 1 + k] = p;
                }
                return;
            }
        }
    }

    for _ in 0..4 {
        let prev = pts.to_vec();
        for i in (anchor_k + 1)..(n - 1) {
            let cand = [
                0.25 * prev[i - 1][0] + 0.50 * prev[i][0] + 0.25 * prev[i + 1][0],
                0.25 * prev[i - 1][1] + 0.50 * prev[i][1] + 0.25 * prev[i + 1][1],
            ];
            if surf.is_strictly_inland(cand, surf.nearest_cell(cand[0], cand[1], 0)) {
                pts[i] = cand;
            }
        }
    }
}

/// How squarely the last segment meets the shore (cosine against the outward normal `wn`) and
/// the sharpest bend, in degrees, over the last five interior vertices.
fn approach_incidence_and_worst_hook(surf: &HydroSurface<'_>, pts: &[Point2D], sp: Point2D, wn: [f64; 2]) -> (f64, f64) {
    let n = pts.len();
    let m_lon = surf.m_per_deg_lon(sp[1]);
    let p_prev = pts[n - 2];
    let vx = (sp[0] - p_prev[0]) * m_lon;
    let vy = (sp[1] - p_prev[1]) * surf.m_per_deg_lat;
    let vl = crate::math::len2(vx, vy).max(1.0);
    let cos_n = ((vx * wn[0] + vy * wn[1]) / vl).clamp(-1.0, 1.0);

    let mut worst_hook = 0.0_f64;
    for i in n.saturating_sub(6).max(1)..(n - 1) {
        let ax = (pts[i][0] - pts[i - 1][0]) * m_lon;
        let ay = (pts[i][1] - pts[i - 1][1]) * surf.m_per_deg_lat;
        let bx = (pts[i + 1][0] - pts[i][0]) * m_lon;
        let by = (pts[i + 1][1] - pts[i][1]) * surf.m_per_deg_lat;
        let la = crate::math::len2(ax, ay).max(1.0);
        let lb = crate::math::len2(bx, by).max(1.0);
        let deg = ((ax * bx + ay * by) / (la * lb)).clamp(-1.0, 1.0).acos().to_degrees();
        worst_hook = worst_hook.max(deg);
    }
    (cos_n, worst_hook)
}

/// The `steps - 1` interior points of the quadratic Bezier `p_anc -> land_entry -> sp`; `None`
/// if any of them is not strictly inland.
pub(super) fn inland_bezier_interior(
    surf: &HydroSurface<'_>,
    p_anc: Point2D,
    land_entry: Point2D,
    sp: Point2D,
    steps: usize,
) -> Option<Vec<Point2D>> {
    let mut cand_tail = Vec::with_capacity(steps);
    for s in 1..steps {
        let t = s as f64 / steps as f64;
        let om = 1.0 - t;
        let p = [
            om * om * p_anc[0] + 2.0 * om * t * land_entry[0] + t * t * sp[0],
            om * om * p_anc[1] + 2.0 * om * t * land_entry[1] + t * t * sp[1],
        ];
        if !surf.is_strictly_inland(p, surf.nearest_cell(p[0], p[1], 0)) {
            return None;
        }
        cand_tail.push(p);
    }
    Some(cand_tail)
}
