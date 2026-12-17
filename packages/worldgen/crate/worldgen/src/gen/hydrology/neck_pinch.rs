//! Exact earliest neck pinch on a meandering centerline: the first pair of vertices far apart
//! along the channel but closer across the neck than the cutoff distance, by an x-sorted sweep.

use super::terrain_surface::HydroSurface;
use crate::gen::spline::Point2D;

thread_local! {
    /// Per-thread arc-length, cut-distance and x-order buffers of `find_first_neck_pinch`.
    static NECK: std::cell::RefCell<(Vec<f64>, Vec<f64>, Vec<usize>)> =
        const { std::cell::RefCell::new((Vec::new(), Vec::new(), Vec::new())) };
}

/// Exact lexicographically earliest `(i, j)` (`1 <= i`, `j >= i + min_sep`, `j < n - 1`) with
/// `surf.dist_m(pts[i], pts[j]) < cut_m(i)`, using X-sorted vertex sweep bounded by `max_cut_m`.
pub fn find_first_neck_pinch(
    surf: &HydroSurface<'_>,
    pts: &[Point2D],
    widths: &[f64],
    cutoff_scale: f64,
    min_sep: usize,
    tail_excl_m: f64,
) -> Option<(usize, usize)> {
    let n = pts.len();
    if n < min_sep + 3 {
        return None;
    }
    let max_cut_m = 1450.0_f64;
    let mut max_abs_lat = 0.0_f64;
    for p in &pts[1..(n - 1)] {
        max_abs_lat = max_abs_lat.max(p[1].abs());
    }
    let m_lon_min = surf.m_per_deg_lon(max_abs_lat);
    let m_lat = surf.m_per_deg_lat;
    let max_dx_deg = max_cut_m / m_lon_min + 1e-6;
    let max_dy_deg = max_cut_m / m_lat + 1e-6;

    NECK.with(|cell| {
        let (mut cum_s, mut cut_by_i, mut order) = cell.take();
        let r = neck_pinch_in(surf, pts, widths, cutoff_scale, (min_sep, tail_excl_m), [max_dx_deg, max_dy_deg, max_cut_m], (&mut cum_s, &mut cut_by_i, &mut order));
        cell.replace((cum_s, cut_by_i, order));
        r
    })
}

/// `find_first_neck_pinch` in the thread's buffers.
fn neck_pinch_in(
    surf: &HydroSurface<'_>,
    pts: &[Point2D],
    widths: &[f64],
    cutoff_scale: f64,
    (min_sep, tail_excl_m): (usize, f64),
    [max_dx_deg, max_dy_deg, max_cut_m]: [f64; 3],
    (cum_s, cut_by_i, order): (&mut Vec<f64>, &mut Vec<f64>, &mut Vec<usize>),
) -> Option<(usize, usize)> {
    let n = pts.len();
    cum_s.clear();
    cum_s.resize(n, 0.0);
    for i in 1..n {
        cum_s[i] = cum_s[i - 1] + surf.dist_m(pts[i - 1], pts[i]);
    }
    let total_s = cum_s[n - 1];
    cut_by_i.clear();
    cut_by_i.resize(n, 0.0);
    for i in 1..(n - 1) {
        let ds_loc = surf.dist_m(pts[i - 1], pts[i + 1]) * 0.5;
        let base_cut = (widths[i] * cutoff_scale).max(ds_loc * 2.1);
        cut_by_i[i] = base_cut.clamp(460.0, max_cut_m);
    }

    order.clear();
    order.extend(1..(n - 1));
    order.sort_unstable_by(|&u, &v| pts[u][0].total_cmp(&pts[v][0]));

    let mut best: Option<(usize, usize)> = None;
    let m = order.len();
    for a_pos in 0..m {
        let u = order[a_pos];
        let ux = pts[u][0];
        let uy = pts[u][1];
        for &v in &order[(a_pos + 1)..m] {
            if pts[v][0] - ux > max_dx_deg {
                break;
            }
            if (pts[v][1] - uy).abs() > max_dy_deg {
                continue;
            }
            let (i, j) = if u < v { (u, v) } else { (v, u) };
            if j < i + min_sep || (tail_excl_m > 0.0 && total_s - cum_s[j] < tail_excl_m) {
                continue;
            }
            if let Some((bi, bj)) = best {
                if (i, j) >= (bi, bj) {
                    continue;
                }
            }
            let neck_d = surf.dist_m(pts[i], pts[j]);
            let loop_arc = cum_s[j] - cum_s[i];
            // Only pinch off genuine mature horseshoe loops (`arc / neck >= 2.55`), never shallow bends!
            if neck_d < cut_by_i[i] && loop_arc >= (neck_d * 2.55).max(1450.0) {
                best = Some((i, j));
            }
        }
    }
    best
}
