//! Station throat geometry (`StationThroat`, `ThroatBetween`, `map_onto_station_axis`,
//! `subdivide_about_station`, and 40-step `split_at_throat` bisection) matching `split-at-throat.ts`.

use crate::math::len2;

pub const THROAT_LEAD_M: f64 = 60.0;
pub const THROAT_SWITCH_HEEL_M: f64 = 10.0;
pub const THROAT_BEND_MIN_M: f64 = 320.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ThroatBetween {
    Keep,
    Fade,
    Cut,
}

#[derive(Clone, Debug)]
pub struct StationThroat {
    pub cx: f64,
    pub cy: f64,
    pub sx: f64,
    pub sy: f64,
    pub bell_r: f64,
    pub hx: f64,
    pub hy: f64,
    pub ux: f64,
    pub uy: f64,
    pub la: f64,
    pub lb: f64,
    pub lead: f64,
    pub bend: f64,
    pub reach: f64,
    pub between: ThroatBetween,
}

#[inline]
fn throat_side_of(st: &StationThroat, dx: f64, dy: f64, forced_side: i8) -> i8 {
    if forced_side == 1 && st.la > 0.0 { return 1; }
    if forced_side == -1 && st.lb > 0.0 { return -1; }
    if st.la > 0.0 && st.lb > 0.0 {
        if dx * st.ux + dy * st.uy >= 0.0 { 1 } else { -1 }
    } else if st.la > 0.0 { 1 } else { -1 }
}

#[inline]
pub fn throat_end_radius(st: &StationThroat, dx: f64, dy: f64, forced_side: i8) -> f64 {
    if throat_side_of(st, dx, dy, forced_side) > 0 { st.la } else { st.lb }
}

pub fn map_onto_station_axis(st: &StationThroat, x: f64, y: f64, forced_side: i8) -> [f64; 2] {
    let (dx, dy) = (x - st.hx, y - st.hy);
    let r = len2(dx, dy);
    if r >= st.reach || r == 0.0 { return [x, y]; }
    let side = throat_side_of(st, dx, dy, forced_side);
    let (ex, ey) = (st.ux * side as f64, st.uy * side as f64);
    let inner = (if side > 0 { st.la } else { st.lb }) + st.lead;
    if r <= inner { return [st.hx + ex * r, st.hy + ey * r]; }
    if r >= inner + st.bend { return [x, y]; }
    let g = 0.5 * (1.0 + (std::f64::consts::PI * (r - inner) / st.bend).cos());
    let phi = (ex * dy - ey * dx).atan2(ex * dx + ey * dy) * (1.0 - g);
    let (c, s) = (phi.cos(), phi.sin());
    [st.hx + r * (c * ex - s * ey), st.hy + r * (c * ey + s * ex)]
}

#[inline]
pub fn inside_throat(st: &StationThroat, p: [f64; 2], forced_side: i8) -> bool {
    let (dx, dy) = (p[0] - st.hx, p[1] - st.hy);
    let len = throat_end_radius(st, dx, dy, forced_side);
    dx * dx + dy * dy < len * len
}

/// Subdivides a run finely about the station with exact throat-end, switch-heel, and lead crossings.
pub fn subdivide_about_station(pts: &[[f64; 2]], st: &StationThroat, step: f64) -> Vec<[f64; 2]> {
    let heel = (st.lead * 0.25).min((st.lead / THROAT_LEAD_M) * THROAT_SWITCH_HEEL_M);
    let mut radii = Vec::with_capacity(6);
    for r in [
        st.la,
        if st.la > 0.0 { st.la + heel } else { 0.0 },
        st.la + st.lead,
        st.lb,
        if st.lb > 0.0 { st.lb + heel } else { 0.0 },
        st.lb + st.lead,
    ] {
        if r > 0.0 && !radii.iter().any(|&x: &f64| (x - r).abs() < 1e-9) { radii.push(r); }
    }
    let step = step.max(1e-3);
    let mut out = vec![pts[0]];
    let mut ts = Vec::with_capacity(32);
    for win in pts.windows(2) {
        let (a, b) = (win[0], win[1]);
        let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
        let l2 = dx * dx + dy * dy;
        let (ax, ay) = (a[0] - st.hx, a[1] - st.hy);
        let u = if l2 > 1e-12 { (-(ax * dx + ay * dy) / l2).clamp(0.0, 1.0) } else { 0.0 };
        if l2 <= 1e-12 || len2(ax + u * dx, ay + u * dy) >= st.reach {
            out.push(b);
            continue;
        }
        ts.clear();
        let n = (l2.sqrt() / step).ceil().clamp(1.0, 400.0) as usize;
        for k in 1..n { ts.push(k as f64 / n as f64); }
        let bb = 2.0 * (ax * dx + ay * dy);
        let c0 = ax * ax + ay * ay;
        for &r in &radii {
            let disc = bb * bb - 4.0 * l2 * (c0 - r * r);
            if disc <= 0.0 { continue; }
            let sq = disc.sqrt();
            for t in [(-bb - sq) / (2.0 * l2), (-bb + sq) / (2.0 * l2)] {
                if t > 1e-9 && t < 1.0 - 1e-9 { ts.push(t); }
            }
        }
        ts.sort_by(|x, y| x.total_cmp(y));
        for &t in &ts { out.push([a[0] + dx * t, a[1] + dy * t]); }
        out.push(b);
    }
    out
}

/// Splits a run at the exact station throat boundary via 40-step bisection.
pub fn split_at_throat(
    pts: &[[f64; 2]],
    st: &StationThroat,
    outside: &mut Vec<Vec<[f64; 2]>>,
    mut inside: Option<&mut Vec<Vec<[f64; 2]>>>,
    forced_side: i8,
) {
    let mut cur: Vec<[f64; 2]> = Vec::new();
    let push = |cur: &mut Vec<[f64; 2]>, p: [f64; 2]| {
        if cur.last().is_none_or(|prev| (p[0] - prev[0]).abs() + (p[1] - prev[1]).abs() > 1e-6) {
            cur.push(p);
        }
    };
    let mut prev_in = inside_throat(st, pts[0], forced_side);
    if !prev_in || inside.is_some() { push(&mut cur, pts[0]); }
    for i in 1..pts.len() {
        let q = pts[i];
        let q_in = inside_throat(st, q, forced_side);
        if q_in != prev_in {
            let (mut lo, mut hi) = (pts[i - 1], q);
            for _ in 0..40 {
                let mid = [(lo[0] + hi[0]) * 0.5, (lo[1] + hi[1]) * 0.5];
                if inside_throat(st, mid, forced_side) == prev_in { lo = mid; } else { hi = mid; }
            }
            let edge = if prev_in { hi } else { lo };
            push(&mut cur, edge);
            if cur.len() >= 2 {
                if prev_in {
                    if let Some(ref mut ins) = inside { ins.push(std::mem::take(&mut cur)); } else { cur.clear(); }
                } else {
                    outside.push(std::mem::take(&mut cur));
                }
            } else {
                cur.clear();
            }
            prev_in = q_in;
            if !q_in || inside.is_some() { push(&mut cur, edge); push(&mut cur, q); }
        } else if !q_in || inside.is_some() {
            push(&mut cur, q);
        }
    }
    if cur.len() >= 2 {
        if prev_in {
            if let Some(ref mut ins) = inside { ins.push(cur); }
        } else {
            outside.push(cur);
        }
    }
}
