//! Shape measures the audits share: heading reversals, delta fan spread, and the medial axis of a
//! swept crescent oxbow.

use super::{dist_m, polyline_len_m};
use fmg_worldgen::core::WorldState;
use fmg_worldgen::gen::spline::Point2D;

/// The unwrapped heading (degrees) of each segment of `pts` of 5 m or more.
fn unwrapped_headings(state: &WorldState, pts: &[Point2D]) -> Vec<f64> {
    let m_lat = state.meta.planet_radius_meters * std::f64::consts::PI / 180.0;
    let mut unwrapped = Vec::with_capacity(pts.len() - 1);
    let mut prev_a: Option<f64> = None;
    let mut acc_a = 0.0_f64;
    for w in pts.windows(2) {
        let mid_lat = (w[0][1] + w[1][1]) * 0.5;
        let m_lon = m_lat * (mid_lat * std::f64::consts::PI / 180.0).cos().max(0.15);
        let dx = (w[1][0] - w[0][0]) * m_lon;
        let dy = (w[1][1] - w[0][1]) * m_lat;
        if fmg_worldgen::math::len2(dx, dy) < 5.0 {
            continue;
        }
        let a = dy.atan2(dx).to_degrees();
        if let Some(pa) = prev_a {
            let mut d = a - pa;
            while d > 180.0 {
                d -= 360.0;
            }
            while d <= -180.0 {
                d += 360.0;
            }
            acc_a += d;
        } else {
            acc_a = a;
        }
        prev_a = Some(a);
        unwrapped.push(acc_a);
    }
    unwrapped
}

/// Counts significant lateral heading sign reversals (inflection points with unwrapped heading
/// excursion `>= min_bend_deg`) along `pts`, returning `(reversals, total_len_m)`.
pub(super) fn count_heading_reversals(state: &WorldState, pts: &[Point2D], min_bend_deg: f64) -> (usize, f64) {
    let total_len = polyline_len_m(state, pts);
    if pts.len() < 4 {
        return (0, total_len);
    }
    let unwrapped = unwrapped_headings(state, pts);
    if unwrapped.len() < 3 {
        return (0, total_len);
    }
    let mut dir = 0i8;
    let mut min_v = unwrapped[0];
    let mut max_v = unwrapped[0];
    let mut ext = unwrapped[0];
    let mut reversals = 0usize;
    for &v in &unwrapped[1..] {
        if dir == 0 {
            min_v = min_v.min(v);
            max_v = max_v.max(v);
            if v - min_v >= min_bend_deg {
                dir = 1;
                ext = v;
            } else if max_v - v >= min_bend_deg {
                dir = -1;
                ext = v;
            }
        } else if (v - ext) * dir as f64 > 0.0 {
            ext = v;
        } else if (ext - v) * dir as f64 >= min_bend_deg {
            reversals += 1;
            dir = -dir;
            ext = v;
        }
    }
    (reversals, total_len)
}

pub(super) fn fan_spread_deg_from(state: &WorldState, apex: Point2D, mouths: &[Point2D]) -> f64 {
    if mouths.len() < 2 {
        return 0.0;
    }
    let m_lat = state.meta.planet_radius_meters * std::f64::consts::PI / 180.0;
    let m_lon = m_lat * (apex[1] * std::f64::consts::PI / 180.0).cos().max(0.15);
    let mut angs: Vec<f64> = mouths
        .iter()
        .map(|m| ((m[1] - apex[1]) * m_lat).atan2((m[0] - apex[0]) * m_lon))
        .collect();
    angs.sort_by(|a, b| a.total_cmp(b));
    let mut max_gap = 0.0_f64;
    for i in 0..angs.len() {
        let next = if i + 1 < angs.len() { angs[i + 1] } else { angs[0] + std::f64::consts::TAU };
        max_gap = max_gap.max(next - angs[i]);
    }
    (std::f64::consts::TAU - max_gap).to_degrees().max(0.0)
}

/// The ring's two end-cap edges: where the bank reverses direction across the cap
/// (`dot(prev_edge, next_edge) ≈ -1`), at least a third of the ring apart.
fn oxbow_caps(state: &WorldState, ring: &[Point2D]) -> Option<(usize, usize)> {
    let n = ring.len();
    let m_lat = state.meta.planet_radius_meters * std::f64::consts::PI / 180.0;
    let edge_dir = |i: usize| -> [f64; 2] {
        let a = ring[i % n];
        let b = ring[(i + 1) % n];
        let m_lon = m_lat * ((a[1] + b[1]) * 0.5 * std::f64::consts::PI / 180.0).cos().max(0.15);
        let dx = (b[0] - a[0]) * m_lon;
        let dy = (b[1] - a[1]) * m_lat;
        let l = fmg_worldgen::math::len2(dx, dy).max(1e-6);
        [dx / l, dy / l]
    };
    let mut cap_scores: Vec<(usize, f64)> = (0..n)
        .map(|i| {
            let prev_d = edge_dir(i + n - 1);
            let next_d = edge_dir(i + 1);
            let rev_dot = prev_d[0] * next_d[0] + prev_d[1] * next_d[1];
            (i, rev_dot)
        })
        .collect();
    cap_scores.sort_by(|u, v| u.1.total_cmp(&v.1));
    let e0 = cap_scores[0].0;
    let min_sep = (n / 3).max(3);
    let e1 = cap_scores.iter().find(|&&(idx, _)| {
        let d = idx.abs_diff(e0).min(n - idx.abs_diff(e0));
        d >= min_sep
    })?.0;
    Some((e0, e1))
}

/// `count` points spaced evenly by arc length along `poly`.
fn resample(state: &WorldState, poly: &[Point2D], count: usize) -> Vec<Point2D> {
    let mut cum = vec![0.0_f64; poly.len()];
    for i in 1..poly.len() {
        cum[i] = cum[i - 1] + dist_m(state, poly[i - 1], poly[i]);
    }
    let tot = *cum.last().unwrap_or(&1.0);
    let mut out = Vec::with_capacity(count);
    let mut j = 0usize;
    for s in 0..count {
        let target = tot * (s as f64 / (count - 1) as f64);
        while j + 2 < poly.len() && cum[j + 1] < target {
            j += 1;
        }
        let span = (cum[j + 1] - cum[j]).max(1e-6);
        let u = ((target - cum[j]) / span).clamp(0.0, 1.0);
        out.push([poly[j][0] + (poly[j + 1][0] - poly[j][0]) * u, poly[j][1] + (poly[j + 1][1] - poly[j][1]) * u]);
    }
    out
}

/// The ring's bank from cap `from` round to cap `to`, between the caps' midpoints.
fn bank_side(ring: &[Point2D], (from, to): (usize, usize), (from_mid, to_mid): (Point2D, Point2D)) -> Vec<Point2D> {
    let n = ring.len();
    let mut side: Vec<Point2D> = vec![from_mid];
    let mut k = (from + 1) % n;
    while k != to {
        side.push(ring[k]);
        k = (k + 1) % n;
    }
    side.push(ring[to]);
    side.push(to_mid);
    side
}

/// Recovers the medial centerline of a swept crescent oxbow ring by locating its two narrow
/// end-cap edges (where the bank reverses direction across the cap: `dot(prev_edge, next_edge) ≈ -1`)
/// and averaging the two opposing bank sides uniformly from horn 0 to horn 1.
pub(super) fn extract_oxbow_medial_axis(state: &WorldState, ring: &[Point2D]) -> Option<Vec<Point2D>> {
    let n = ring.len();
    if n < 8 {
        return None;
    }
    let (e0, e1) = oxbow_caps(state, ring)?;
    let cap0_mid = [(ring[e0][0] + ring[(e0 + 1) % n][0]) * 0.5, (ring[e0][1] + ring[(e0 + 1) % n][1]) * 0.5];
    let cap1_mid = [(ring[e1][0] + ring[(e1 + 1) % n][0]) * 0.5, (ring[e1][1] + ring[(e1 + 1) % n][1]) * 0.5];
    let side_a = bank_side(ring, (e0, e1), (cap0_mid, cap1_mid));
    let mut side_b = bank_side(ring, (e1, e0), (cap1_mid, cap0_mid));
    side_b.reverse();

    let samples = 20usize;
    let ra = resample(state, &side_a, samples);
    let rb = resample(state, &side_b, samples);
    let medial: Vec<Point2D> = (0..samples)
        .map(|i| [(ra[i][0] + rb[i][0]) * 0.5, (ra[i][1] + rb[i][1]) * 0.5])
        .collect();
    Some(medial)
}
