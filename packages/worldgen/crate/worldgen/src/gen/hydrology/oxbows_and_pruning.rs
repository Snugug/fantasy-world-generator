//! Detached oxbow cutoff excision & sweeping, full-polyline self-crossing pruning,
//! and sharp-bend relaxation (`> 72°`) run strictly BEFORE polygon sweeping.

use super::neck_pinch::find_first_neck_pinch;
use super::sweep_intersect::find_first_open_crossing;
use super::terrain_surface::HydroSurface;
use crate::gen::spline::{eval_barry_goldman, Point2D};

/// An abandoned horseshoe meander bend genuinely excised during Howard–Knutson neck cutoff.
#[derive(Clone, Debug)]
pub struct ExcisedOxbow {
    pub pts: Vec<Point2D>,
    pub width_m: f64,
    pub slope: f64,
}

/// Checks if a single polyline has a neck cutoff (two non-adjacent vertices coming closer than
/// `cutoff_dist_m`), excises pinched loops cleanly, and returns scale-consistent excised arcs.
pub fn excise_neck_cutoffs(
    surf: &HydroSurface<'_>,
    pts: &mut Vec<Point2D>,
    flux: &mut Vec<f64>,
    widths: &mut Vec<f64>,
    cutoff_scale: f64,
    capture_oxbows: bool,
    tail_excl_m: f64,
) -> Vec<ExcisedOxbow> {
    let mut oxbows = Vec::new();
    let mut any_cut = false;
    let mut guard = 0usize;
    while pts.len() >= 10 && guard < 18 {
        guard += 1;
        let n = pts.len();
        // On the fine alluvial pass (`capture_oxbows`), detect genuine neck-pinch cutoffs FIRST
        // so rapidly closing limbs are captured before crossing; NEVER capture raw open crossings!
        let mut is_neck_pinch = false;
        let mut found = None;
        if capture_oxbows && n >= 11 {
            found = find_first_neck_pinch(surf, pts, widths, cutoff_scale, 5, tail_excl_m);
            is_neck_pinch = found.is_some();
        }
        if found.is_none() {
            found = find_first_open_crossing(pts).map(|(i, j)| (i, j + 1));
        }
        let Some((i, j)) = found else { break };
        any_cut = true;

        if capture_oxbows && is_neck_pinch && i >= 3 && j + 4 < n {
            oxbows.extend(abandoned_bend(surf, pts, widths, i, j));
        }
        // The channel takes the neck: vertices strictly between `i` and `j` go, and the flow below
        // carries at least what reached either end.
        let post_flux = flux[j].max(flux[i]);
        for f in &mut flux[j..] {
            *f = f.max(post_flux);
        }
        pts.drain(i + 1..j);
        flux.drain(i + 1..j);
        widths.drain(i + 1..j);

        smooth_cutoff_neck_alignment(surf, pts, widths, i);
    }
    if any_cut {
        let mut dummy_b = vec![0.0_f64; pts.len()];
        prune_local_self_crossings(pts, flux, widths, &mut dummy_b);
    }
    oxbows
}

/// The bend `pts[i..=j]` cut off at its neck, kept as an oxbow lake when it is a mature lowland
/// loop of a channel at least 30 m wide.
fn abandoned_bend(surf: &HydroSurface<'_>, pts: &[Point2D], widths: &[f64], i: usize, j: usize) -> Option<ExcisedOxbow> {
    let n = pts.len();
    let loop_slice = &pts[i..=j];
    let loop_len: f64 = loop_slice.windows(2).map(|w| surf.dist_m(w[0], w[1])).sum();
    let raw_w = (widths[i] + widths[j]) * 0.5;
    let avg_w = raw_w.clamp(24.0, 260.0);
    let i_up = i.saturating_sub(1);
    let j_dn = (j + 1).min(n - 1);
    let e_up = surf.sample_elev(pts[i_up][0], pts[i_up][1]);
    let e_dn = surf.sample_elev(pts[j_dn][0], pts[j_dn][1]);
    let slope_len = loop_len + surf.dist_m(pts[i_up], pts[i]) + surf.dist_m(pts[j], pts[j_dn]);
    let reach_slope = ((e_up - e_dn).abs()) / slope_len.max(400.0);
    let mature = raw_w >= 30.0
        && reach_slope <= 0.0032
        && (4..=54).contains(&loop_slice.len())
        && loop_len >= (avg_w * 4.5).max(750.0)
        // Abandoned loops run up to ~48 channel widths: cutoff lengths scale with the channel
        // (Constantine & Dunne 2008; Ucayali cutoffs remove 5–89 widths, Schwenk & Foufoula-Georgiou 2016).
        && loop_len <= (raw_w * 48.0).max(4400.0);
    if !mature {
        return None;
    }
    let fine_loop = resample_oxbow_arc(surf, loop_slice, (avg_w * 0.85).clamp(75.0, 140.0));
    (fine_loop.len() >= 6).then(|| ExcisedOxbow { pts: fine_loop, width_m: (raw_w * 0.88).max(30.0), slope: reach_slope })
}

/// Smooths a neck-cutoff seam across `±max(6, (3.0 * avg_w / ds) as usize)` vertices with a cubic
/// Hermite bridge + 8-pass dry-inland curvature relaxation so the active channel realigns smoothly
/// past the abandoned bend with zero sharp `V`-kinks.
fn smooth_cutoff_neck_alignment(surf: &HydroSurface<'_>, pts: &mut [Point2D], widths: &[f64], seam: usize) {
    let n = pts.len();
    if n < 5 || seam >= n {
        return;
    }
    let avg_w = widths.get(seam).copied().unwrap_or(60.0).clamp(24.0, 260.0);
    let ds_lo = seam.saturating_sub(4);
    let ds_hi = (seam + 4).min(n - 1);
    let mut ds_sum = 0.0;
    let mut ds_cnt = 0usize;
    for k in ds_lo..ds_hi {
        let d = surf.dist_m(pts[k], pts[k + 1]);
        if d > 1.0 {
            ds_sum += d;
            ds_cnt += 1;
        }
    }
    let ds = if ds_cnt > 0 { (ds_sum / ds_cnt as f64).max(40.0) } else { 150.0 };
    // Bridge physical neck width (`~3.2 * avg_w`, capped in meters so coarse macro resamples never
    // flatten 20 km of meanders while fine resamples span smoothly across the seam with 0 V-kinks).
    let bridge_half_m = (avg_w * 3.2).clamp(260.0, 820.0);
    let span = ((bridge_half_m / ds).ceil() as usize).clamp(2, 10);
    let lo = seam.saturating_sub(span).max(1);
    let hi = (seam + 1 + span).min(n.saturating_sub(2));

    if hi > lo + 1 {
        hermite_bridge(surf, pts, lo, hi);
    }
    relax_seam(surf, pts, lo, hi);
}

/// Replaces `pts[lo + 1..hi]` by a cubic Hermite curve from `pts[lo]` to `pts[hi]` that keeps the
/// channel's heading at both ends, when the whole curve stays strictly inland.
fn hermite_bridge(surf: &HydroSurface<'_>, pts: &mut [Point2D], lo: usize, hi: usize) {
    let p0 = pts[lo];
    let p1 = pts[hi];
    let chord = (crate::math::len2(p1[0] - p0[0], p1[1] - p0[1])).max(1e-7);
    let t0_raw = [p0[0] - pts[lo - 1][0], p0[1] - pts[lo - 1][1]];
    let t1_raw = [pts[hi + 1][0] - p1[0], pts[hi + 1][1] - p1[1]];
    let l0 = crate::math::len2(t0_raw[0], t0_raw[1]).max(1e-9);
    let l1 = crate::math::len2(t1_raw[0], t1_raw[1]).max(1e-9);
    let m0 = [(t0_raw[0] / l0) * chord * 0.55, (t0_raw[1] / l0) * chord * 0.55];
    let m1 = [(t1_raw[0] / l1) * chord * 0.55, (t1_raw[1] / l1) * chord * 0.55];

    let steps = hi - lo;
    let mut bridged = Vec::with_capacity(steps - 1);
    let mut all_inland = true;
    let mut hint = surf.nearest_cell(p0[0], p0[1], 0);
    for s in 1..steps {
        let u = s as f64 / steps as f64;
        let u2 = u * u;
        let u3 = u2 * u;
        let h00 = 2.0 * u3 - 3.0 * u2 + 1.0;
        let h10 = u3 - 2.0 * u2 + u;
        let h01 = -2.0 * u3 + 3.0 * u2;
        let h11 = u3 - u2;
        let c = [
            h00 * p0[0] + h10 * m0[0] + h01 * p1[0] + h11 * m1[0],
            h00 * p0[1] + h10 * m0[1] + h01 * p1[1] + h11 * m1[1],
        ];
        hint = surf.nearest_cell(c[0], c[1], hint);
        if !surf.is_strictly_inland_at_cell(c, hint) {
            all_inland = false;
            break;
        }
        bridged.push(c);
    }
    if all_inland {
        for (s, c) in bridged.into_iter().enumerate() {
            pts[lo + 1 + s] = c;
        }
    }
}

/// Relaxes `pts[lo..=hi]` toward its neighbors' midpoint on dry ground, at least 8 passes and until
/// no vertex turns more than 58° (at most 20 passes).
fn relax_seam(surf: &HydroSurface<'_>, pts: &mut [Point2D], lo: usize, hi: usize) {
    let win_start = lo - 1;
    let win_end = hi + 1;
    let mut prev_win = Vec::with_capacity(win_end - win_start + 1);
    for pass in 0..20 {
        let mut worst_turn = 0.0_f64;
        prev_win.clear();
        prev_win.extend_from_slice(&pts[win_start..=win_end]);
        for k in lo..=hi {
            let pk = k - win_start;
            let c = [
                0.25 * prev_win[pk - 1][0] + 0.5 * prev_win[pk][0] + 0.25 * prev_win[pk + 1][0],
                0.25 * prev_win[pk - 1][1] + 0.5 * prev_win[pk][1] + 0.25 * prev_win[pk + 1][1],
            ];
            let cell = surf.nearest_cell(c[0], c[1], 0);
            if surf.is_strictly_inland_at_cell(c, cell) {
                pts[k] = c;
            }
            let turn = vertex_turn_deg(surf, pts[k - 1], pts[k], pts[k + 1]);
            if turn > worst_turn {
                worst_turn = turn;
            }
        }
        if pass >= 7 && worst_turn <= 58.0 {
            break;
        }
    }
}

pub(super) fn vertex_turn_deg(surf: &HydroSurface<'_>, a: Point2D, b: Point2D, c: Point2D) -> f64 {
    let m_lon = surf.m_per_deg_lon(b[1]);
    let ax = (b[0] - a[0]) * m_lon;
    let ay = (b[1] - a[1]) * surf.m_per_deg_lat;
    let bx = (c[0] - b[0]) * m_lon;
    let by = (c[1] - b[1]) * surf.m_per_deg_lat;
    let la = crate::math::len2(ax, ay);
    let lb = crate::math::len2(bx, by);
    if la < 1.0 || lb < 1.0 {
        return 0.0;
    }
    (((ax * bx + ay * by) / (la * lb)).clamp(-1.0, 1.0)).acos().to_degrees()
}

fn resample_oxbow_arc(surf: &HydroSurface<'_>, raw: &[Point2D], ds_m: f64) -> Vec<Point2D> {
    let n = raw.len();
    if n < 3 {
        return raw.to_vec();
    }
    let mut dense = Vec::with_capacity(n * 4);
    dense.push(raw[0]);
    for i in 0..n - 1 {
        let p0 = if i > 0 { raw[i - 1] } else { raw[i] };
        let p1 = raw[i];
        let p2 = raw[i + 1];
        let p3 = if i + 2 < n { raw[i + 2] } else { raw[i + 1] };
        let sub = ((surf.dist_m(p1, p2) / ds_m.max(60.0)).ceil() as usize).clamp(1, 16);
        for s in 1..=sub {
            dense.push(eval_barry_goldman(p0, p1, p2, p3, s as f64 / sub as f64));
        }
    }
    dense
}

pub(super) fn uniform_centripetal_resample(surf: &HydroSurface<'_>, raw: &[Point2D], target_ds_m: f64) -> Vec<Point2D> {
    let n = raw.len();
    if n < 3 {
        return raw.to_vec();
    }
    let mut dense = Vec::with_capacity(n * 5);
    dense.push(raw[0]);
    for i in 0..n - 1 {
        let p0 = if i > 0 { raw[i - 1] } else { raw[i] };
        let p1 = raw[i];
        let p2 = raw[i + 1];
        let p3 = if i + 2 < n { raw[i + 2] } else { raw[i + 1] };
        let sub = ((surf.dist_m(p1, p2) / 40.0).ceil() as usize).clamp(2, 16);
        for s in 1..=sub {
            dense.push(eval_barry_goldman(p0, p1, p2, p3, s as f64 / sub as f64));
        }
    }
    let mut cum = Vec::with_capacity(dense.len());
    cum.push(0.0_f64);
    for w in dense.windows(2) {
        cum.push(*cum.last().unwrap() + surf.dist_m(w[0], w[1]));
    }
    let total = *cum.last().unwrap();
    let segs = ((total / target_ds_m.clamp(45.0, 120.0)).round() as usize).clamp(14, 60);
    let step = total / segs as f64;
    let mut out = Vec::with_capacity(segs + 1);
    out.push(dense[0]);
    let mut j = 0usize;
    for k in 1..segs {
        let target = step * k as f64;
        while j + 2 < dense.len() && cum[j + 1] < target {
            j += 1;
        }
        let span = (cum[j + 1] - cum[j]).max(1e-6);
        let t = ((target - cum[j]) / span).clamp(0.0, 1.0);
        out.push([
            dense[j][0] + (dense[j + 1][0] - dense[j][0]) * t,
            dense[j][1] + (dense[j + 1][1] - dense[j][1]) * t,
        ]);
    }
    out.push(*dense.last().unwrap());
    out
}

pub use super::centerline_sanitize::{prune_local_self_crossings, relax_sharp_bends};
