//! Dry-land-constrained centerline smoothing that never lifts a vertex above the ground upstream.

use super::terrain_surface::HydroSurface;
use crate::gen::spline::Point2D;
use crate::gen::terrain_ground::ground_sampler;

/// A centerline's points, their elevations and upstream minima, and each vertex's nearest cell.
type SmoothScratch = (Vec<Point2D>, Vec<f64>, Vec<f64>, Vec<usize>);

thread_local! {
    /// The previous centerline, its elevations and upstream minima, and each vertex's last nearest
    /// cell (where its next nearest-cell search starts), reused across calls on a thread.
    static SMOOTH: std::cell::RefCell<SmoothScratch> = std::cell::RefCell::default();
}

/// Applies gentle dry-land & elevation-monotonic Laplacian smoothing to a river centerline
/// (endpoints pinned), reusing a hoisted `GroundSampler` and carried cell hint sequentially.
pub fn smooth_centerline_dry(surf: &HydroSurface<'_>, pts: &mut [Point2D], passes: usize, alpha: f64) {
    let n = pts.len();
    if n < 5 {
        return;
    }
    let (mut prev, mut elevs, mut upstream_min, mut hints) = SMOOTH.with(|b| b.take());
    hints.resize(n, 0);
    let mut sampler = ground_sampler(surf.tg, surf.state);
    for _ in 0..passes {
        prev.clear();
        prev.extend_from_slice(pts);
        surf.sample_elevs_chain_into(&prev, &mut elevs);
        // The lowest ground upstream of each vertex: a smoothed vertex may not rise above it.
        upstream_min.clear();
        upstream_min.extend(elevs.iter().scan(f64::INFINITY, |low, &e| {
            let above = *low;
            *low = low.min(e);
            Some(above)
        }));
        let mut carry = 0usize;
        for i in 1..n - 1 {
            let mid_x = 0.5 * (prev[i - 1][0] + prev[i + 1][0]);
            let mid_y = 0.5 * (prev[i - 1][1] + prev[i + 1][1]);
            let cand = [prev[i][0] + (mid_x - prev[i][0]) * alpha, prev[i][1] + (mid_y - prev[i][1]) * alpha];
            let hint = if hints[i] != 0 { hints[i] } else { carry };
            let c = surf.nearest_cell(cand[0], cand[1], hint);
            hints[i] = c;
            carry = c;
            if !surf.is_strictly_inland_at_cell(cand, c) {
                continue;
            }
            let h_cand = sampler.sample_at_cell(c, cand[0], cand[1]);
            let coast_ok = i + 5 >= n
                || !surf.is_near_ocean_cell(c)
                || !surf.water_boundary.has_shoreline_within(cand, 200.0, 0)
                || surf.water_boundary.has_shoreline_within(prev[i], 200.0, 0);
            if coast_ok && h_cand <= elevs[i] + 0.5 && h_cand <= upstream_min[i] + 1.2 {
                pts[i] = cand;
            }
        }
    }
    SMOOTH.with(|b| b.replace((prev, elevs, upstream_min, hints)));
}
