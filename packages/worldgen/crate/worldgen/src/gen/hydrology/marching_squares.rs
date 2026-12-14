//! Asymptotic-decider Marching Squares (0-iso-contour) and Taubin closed-ring smoothing
//! for smooth geomorphic lake shoreline extraction.

use crate::gen::spline::Point2D;
use rustc_hash::FxHashMap;

pub fn taubin_smooth_closed(pts: &mut [Point2D], passes: usize) {
    let n = pts.len();
    if n < 5 {
        return;
    }
    for _ in 0..passes {
        for &lambda in &[0.32_f64, -0.28_f64] {
            let prev = pts.to_vec();
            for i in 0..n {
                let a = prev[(i + n - 1) % n];
                let b = prev[i];
                let c = prev[(i + 1) % n];
                let mx = 0.5 * (a[0] + c[0]);
                let my = 0.5 * (a[1] + c[1]);
                pts[i] = [b[0] + (mx - b[0]) * lambda, b[1] + (my - b[1]) * lambda];
            }
        }
    }
}

#[inline]
fn h_edge_key(i: usize, j: usize, nx: usize) -> u64 {
    ((j * nx + i) as u64) * 2
}

#[inline]
fn v_edge_key(i: usize, j: usize, nx: usize) -> u64 {
    ((j * nx + i) as u64) * 2 + 1
}

/// Traces closed 0-iso-contour loops (`field < 0` on LEFT = CCW outer rings) with exact
/// sub-cell linear interpolation (no `0.05` snap quantization that creates flat grid walls!).
pub fn trace_marching_squares(
    field: &[f64],
    nx: usize,
    ny: usize,
    x0: f64,
    y0: f64,
    dx: f64,
    dy: f64,
) -> Vec<Vec<Point2D>> {
    let mut next_edge: FxHashMap<u64, u64> = FxHashMap::default();
    let mut edge_pt: FxHashMap<u64, Point2D> = FxHashMap::default();

    let interp = |va: f64, vb: f64| -> f64 {
        let d = vb - va;
        if d.abs() < 1e-12 {
            0.5
        } else {
            (-va / d).clamp(1e-4, 1.0 - 1e-4)
        }
    };

    for j in 0..ny - 1 {
        let y_bot = y0 + j as f64 * dy;
        let y_top = y_bot + dy;
        for i in 0..nx - 1 {
            let x_left = x0 + i as f64 * dx;
            let x_right = x_left + dx;
            // Corners: 0=BL, 1=BR, 2=TR, 3=TL. Bit = 1 iff inside (phi < 0).
            let v0 = field[j * nx + i];
            let v1 = field[j * nx + (i + 1)];
            let v2 = field[(j + 1) * nx + (i + 1)];
            let v3 = field[(j + 1) * nx + i];
            let mask = (usize::from(v0 < 0.0))
                | (usize::from(v1 < 0.0) << 1)
                | (usize::from(v2 < 0.0) << 2)
                | (usize::from(v3 < 0.0) << 3);
            if mask == 0 || mask == 15 {
                continue;
            }
            let kb = h_edge_key(i, j, nx);
            let kr = v_edge_key(i + 1, j, nx);
            let kt = h_edge_key(i, j + 1, nx);
            let kl = v_edge_key(i, j, nx);

            let pb = [x_left + interp(v0, v1) * dx, y_bot];
            let pr = [x_right, y_bot + interp(v1, v2) * dy];
            let pt = [x_left + interp(v3, v2) * dx, y_top];
            let pl = [x_left, y_bot + interp(v0, v3) * dy];

            let mut add = |k_from: u64, p_from: Point2D, k_to: u64, p_to: Point2D| {
                edge_pt.entry(k_from).or_insert(p_from);
                edge_pt.entry(k_to).or_insert(p_to);
                next_edge.insert(k_from, k_to);
            };

            let center_inside = (v0 + v1 + v2 + v3) * 0.25 < 0.0;
            match mask {
                1 => add(kl, pl, kb, pb),
                2 => add(kb, pb, kr, pr),
                3 => add(kl, pl, kr, pr),
                4 => add(kr, pr, kt, pt),
                5 => {
                    if center_inside {
                        add(kl, pl, kt, pt);
                        add(kr, pr, kb, pb);
                    } else {
                        add(kl, pl, kb, pb);
                        add(kr, pr, kt, pt);
                    }
                }
                6 => add(kb, pb, kt, pt),
                7 => add(kl, pl, kt, pt),
                8 => add(kt, pt, kl, pl),
                9 => add(kt, pt, kb, pb),
                10 => {
                    if center_inside {
                        add(kb, pb, kl, pl);
                        add(kt, pt, kr, pr);
                    } else {
                        add(kb, pb, kr, pr);
                        add(kt, pt, kl, pl);
                    }
                }
                11 => add(kt, pt, kr, pr),
                12 => add(kr, pr, kl, pl),
                13 => add(kr, pr, kb, pb),
                14 => add(kb, pb, kl, pl),
                _ => {}
            }
        }
    }

    let mut visited: FxHashMap<u64, bool> = FxHashMap::default();
    let mut loops: Vec<Vec<Point2D>> = Vec::new();
    let keys: Vec<u64> = next_edge.keys().copied().collect();
    for start in keys {
        if visited.contains_key(&start) {
            continue;
        }
        let mut ring = Vec::new();
        let mut cur = start;
        let mut closed = false;
        for _ in 0..next_edge.len() + 2 {
            if visited.insert(cur, true).is_some() {
                closed = cur == start;
                break;
            }
            if let Some(&p) = edge_pt.get(&cur) {
                ring.push(p);
            }
            let Some(&nxt) = next_edge.get(&cur) else { break };
            cur = nxt;
            if cur == start {
                closed = true;
                break;
            }
        }
        if closed && ring.len() >= 6 {
            loops.push(ring);
        }
    }
    loops
}
