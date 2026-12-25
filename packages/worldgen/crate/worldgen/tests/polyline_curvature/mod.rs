//! Curvature measures of a rail polyline in meters, independent of its vertex density.

/// Resamples a 2D polyline in meters at approximately uniform `step_m` spacing
/// (keeping both endpoints) so curvature and turning-angle metrics are independent
/// of vertex density.
pub fn resample_polyline(pts: &[[f64; 2]], step_m: f64) -> Vec<[f64; 2]> {
    if pts.len() < 2 {
        return pts.to_vec();
    }
    let mut cum = Vec::with_capacity(pts.len());
    cum.push(0.0);
    for w in pts.windows(2) {
        let d = fmg_worldgen::math::len2(w[1][0] - w[0][0], w[1][1] - w[0][1]);
        cum.push(cum.last().copied().unwrap_or(0.0) + d);
    }
    let total = *cum.last().unwrap_or(&0.0);
    if total < step_m {
        return vec![pts[0], *pts.last().unwrap()];
    }
    let n = (total / step_m).round().max(2.0) as usize;
    let mut out = Vec::with_capacity(n + 1);
    let mut seg = 0usize;
    for i in 0..=n {
        let target = total * (i as f64 / n as f64);
        while seg + 1 < cum.len() - 1 && cum[seg + 1] < target {
            seg += 1;
        }
        let s0 = cum[seg];
        let s1 = cum[seg + 1];
        let t = if s1 > s0 + 1e-9 { ((target - s0) / (s1 - s0)).clamp(0.0, 1.0) } else { 0.0 };
        let a = pts[seg];
        let b = pts[seg + 1];
        out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
    out
}

/// Signed turn angle in radians in `[-PI, PI]` from `a -> b` to `b -> c`.
pub fn signed_turn_rad(a: [f64; 2], b: [f64; 2], c: [f64; 2]) -> f64 {
    let v1x = b[0] - a[0];
    let v1y = b[1] - a[1];
    let v2x = c[0] - b[0];
    let v2y = c[1] - b[1];
    let l1 = fmg_worldgen::math::len2(v1x, v1y);
    let l2 = fmg_worldgen::math::len2(v2x, v2y);
    if l1 < 1e-6 || l2 < 1e-6 {
        return 0.0;
    }
    let cross = (v1x * v2y - v1y * v2x) / (l1 * l2);
    let dot = ((v1x * v2x + v1y * v2y) / (l1 * l2)).clamp(-1.0, 1.0);
    cross.atan2(dot)
}

#[derive(Debug)]
pub struct PolylineCurvatureStats {
    pub max_vertex_turn_deg: f64,
    pub max_30m_turn_deg: f64,
    pub min_radius_m: f64,
    pub max_window_cum_turn_deg: f64,
    pub zigzag_count: usize,
}

pub fn measure_polyline_curvature(pts: &[[f64; 2]]) -> PolylineCurvatureStats {
    let mut max_vertex_turn_deg = 0.0f64;
    for w in pts.windows(3) {
        let d1 = fmg_worldgen::math::len2(w[1][0] - w[0][0], w[1][1] - w[0][1]);
        let d2 = fmg_worldgen::math::len2(w[2][0] - w[1][0], w[2][1] - w[1][1]);
        if d1 >= 4.0 && d2 >= 4.0 {
            let deg = signed_turn_rad(w[0], w[1], w[2]).abs().to_degrees();
            max_vertex_turn_deg = max_vertex_turn_deg.max(deg);
        }
    }

    let step = 30.0;
    let resampled = resample_polyline(pts, step);
    let mut turns: Vec<f64> = Vec::new();
    let mut max_30m_turn_deg = 0.0f64;
    let mut min_radius_m = f64::INFINITY;
    for w in resampled.windows(3) {
        let t_rad = signed_turn_rad(w[0], w[1], w[2]);
        let abs_t = t_rad.abs();
        turns.push(t_rad);
        max_30m_turn_deg = max_30m_turn_deg.max(abs_t.to_degrees());
        if abs_t > 1e-4 {
            let chord = 0.5 * (fmg_worldgen::math::len2(w[1][0] - w[0][0], w[1][1] - w[0][1]) + fmg_worldgen::math::len2(w[2][0] - w[1][0], w[2][1] - w[1][1]));
            let r = chord / (2.0 * (abs_t * 0.5).sin().max(1e-6));
            min_radius_m = min_radius_m.min(r);
        }
    }

    // Cumulative turning angle inside any 300 m sliding window (10 steps of 30 m)
    let mut max_window_cum_turn_deg = 0.0f64;
    let win = 10usize;
    for i in 0..turns.len() {
        let end = (i + win).min(turns.len());
        let sum_abs: f64 = turns[i..end].iter().map(|t| t.abs().to_degrees()).sum();
        max_window_cum_turn_deg = max_window_cum_turn_deg.max(sum_abs);
    }

    // Zigzag: two sharp opposite-sign turns (> 20 deg over 30 m) within 120 m (4 steps)
    let mut zigzag_count = 0usize;
    for i in 0..turns.len() {
        let ti = turns[i].to_degrees();
        if ti.abs() < 20.0 {
            continue;
        }
        for turn in turns.iter().take(i + 4).skip(i + 1) {
            let tj = turn.to_degrees();
            if tj.abs() >= 20.0 && ti * tj < 0.0 {
                zigzag_count += 1;
                break;
            }
        }
    }

    PolylineCurvatureStats {
        max_vertex_turn_deg,
        max_30m_turn_deg,
        min_radius_m,
        max_window_cum_turn_deg,
        zigzag_count,
    }
}
