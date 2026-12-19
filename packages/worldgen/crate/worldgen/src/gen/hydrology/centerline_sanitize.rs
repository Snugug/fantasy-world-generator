//! Pre-sweep river centerline sanitization: full-stem self-crossing loop pruning and sharp-kink
//! Chaikin bevel relaxation (`> max_turn_deg`, e.g. `72°`) while preserving smooth horseshoe meanders.

use super::sweep_intersect::find_first_open_crossing;
use super::terrain_surface::HydroSurface;
use crate::gen::spline::Point2D;

/// Removes ANY self-crossing loop across the FULL polyline (no 32-vertex window cap!).
pub fn prune_local_self_crossings(
    pts: &mut Vec<Point2D>,
    flux: &mut Vec<f64>,
    widths: &mut Vec<f64>,
    blends: &mut Vec<f64>,
) {
    let mut guard = 0usize;
    while pts.len() >= 6 && guard < 32 {
        guard += 1;
        let Some((i, j_seg)) = find_first_open_crossing(pts) else { break };
        let j = j_seg + 1;
        pts.drain((i + 1)..j);
        flux.drain((i + 1)..j);
        widths.drain((i + 1)..j);
        if j <= blends.len() {
            blends.drain((i + 1)..j);
        }
    }
}

/// Eliminates hairpin reversal folds and relaxes any single-vertex sharp kink (`> max_turn_deg`,
/// e.g. `72°`) while preserving smooth multi-vertex horseshoe meanders.
pub fn relax_sharp_bends(
    surf: &HydroSurface<'_>,
    pts: &mut Vec<Point2D>,
    flux: &mut Vec<f64>,
    widths: &mut Vec<f64>,
    blends: &mut Vec<f64>,
    max_turn_deg: f64,
) {
    let cos_limit = max_turn_deg.to_radians().cos();
    for _pass in 0..10 {
        let mut changed = false;
        let mut i = 1usize;
        while i + 1 < pts.len() && pts.len() >= 4 {
            let a = pts[i - 1];
            let b = pts[i];
            let c = pts[i + 1];
            let m_lon = surf.m_per_deg_lon(b[1]);
            let ax = (b[0] - a[0]) * m_lon;
            let ay = (b[1] - a[1]) * surf.m_per_deg_lat;
            let bx = (c[0] - b[0]) * m_lon;
            let by = (c[1] - b[1]) * surf.m_per_deg_lat;
            let la = crate::math::len2(ax, ay);
            let lb = crate::math::len2(bx, by);
            if la < 1.5 || lb < 1.5 {
                remove_vertex(pts, flux, widths, blends, i);
                changed = true;
                continue;
            }
            let cos_t = ((ax * bx + ay * by) / (la * lb)).clamp(-1.0, 1.0);
            if cos_t <= -0.70 {
                // Acute hairpin spike (> 134 deg): delete spike vertex cleanly.
                remove_vertex(pts, flux, widths, blends, i);
                changed = true;
                if i > 1 {
                    i -= 1;
                }
                continue;
            }
            if cos_t < cos_limit {
                changed = true;
                if bevel_sharp_kink(pts, flux, widths, blends, i) {
                    i += 2;
                    continue;
                }
            }
            i += 1;
        }
        if !changed {
            break;
        }
    }
    for i in 1..flux.len() {
        if flux[i] < flux[i - 1] {
            flux[i] = flux[i - 1];
        }
    }
}

/// Removes vertex `i` from the centerline and its per-vertex values.
fn remove_vertex(pts: &mut Vec<Point2D>, flux: &mut Vec<f64>, widths: &mut Vec<f64>, blends: &mut Vec<f64>, i: usize) {
    pts.remove(i);
    flux.remove(i);
    widths.remove(i);
    if i < blends.len() {
        blends.remove(i);
    }
}

/// Sharp kink (72..134 deg): Chaikin bevel into 2 smooth points along the corner! Returns
/// whether the corner at vertex `i` was split in two; on a centerline already at its vertex
/// limit the vertex is only pulled toward its neighbours.
fn bevel_sharp_kink(pts: &mut Vec<Point2D>, flux: &mut Vec<f64>, widths: &mut Vec<f64>, blends: &mut Vec<f64>, i: usize) -> bool {
    let a = pts[i - 1];
    let b = pts[i];
    let c = pts[i + 1];
    let p_l = [0.30 * a[0] + 0.70 * b[0], 0.30 * a[1] + 0.70 * b[1]];
    let p_r = [0.70 * b[0] + 0.30 * c[0], 0.70 * b[1] + 0.30 * c[1]];
    let f_l = 0.30 * flux[i - 1] + 0.70 * flux[i];
    let f_r = 0.70 * flux[i] + 0.30 * flux[i + 1];
    let w_l = 0.30 * widths[i - 1] + 0.70 * widths[i];
    let w_r = 0.70 * widths[i] + 0.30 * widths[i + 1];
    let b_l = if i < blends.len() { 0.30 * blends[i - 1] + 0.70 * blends[i] } else { 0.0 };
    let b_r = if i + 1 < blends.len() { 0.70 * blends[i] + 0.30 * blends[i + 1] } else { 0.0 };
    if pts.len() < 2380 {
        pts[i] = p_l;
        flux[i] = f_l;
        widths[i] = w_l;
        if i < blends.len() {
            blends[i] = b_l;
        }
        pts.insert(i + 1, p_r);
        flux.insert(i + 1, f_r);
        widths.insert(i + 1, w_r);
        if i + 1 <= blends.len() {
            blends.insert(i + 1, b_r);
        }
        true
    } else {
        pts[i] = [0.25 * a[0] + 0.50 * b[0] + 0.25 * c[0], 0.25 * a[1] + 0.50 * b[1] + 0.25 * c[1]];
        false
    }
}
