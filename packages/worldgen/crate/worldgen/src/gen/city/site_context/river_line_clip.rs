//! Local-meter line clipping with interpolated per-vertex half-widths and mouth blends.

use crate::core::compute_river_half_width_m;
use crate::gen::city::geom_helpers::Pt;

fn clip_seg_with_t(ax: f64, ay: f64, bx: f64, by: f64, bound: f64) -> Option<(Pt, Pt, f64, f64)> {
    let dx = bx - ax;
    let dy = by - ay;
    let mut t0 = 0.0;
    let mut t1 = 1.0;
    let mut check = |p: f64, q: f64| -> bool {
        if p.abs() < 1e-12 {
            return q >= 0.0;
        }
        let r = q / p;
        if p < 0.0 {
            if r > t1 { return false; }
            if r > t0 { t0 = r; }
        } else {
            if r < t0 { return false; }
            if r < t1 { t1 = r; }
        }
        true
    };
    if !check(-dx, ax + bound) || !check(dx, bound - ax) || !check(-dy, ay + bound) || !check(dy, bound - ay) {
        return None;
    }
    Some(([ax + t0 * dx, ay + t0 * dy], [ax + t1 * dx, ay + t1 * dy], t0, t1))
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn clip_river_line_with_attrs(
    coords: &[f32],
    discharges: &[f32],
    widths: Option<&[f32]>,
    mouth_blends: Option<&[f32]>,
    map_width_km: f64,
    origin_lon: f64,
    origin_lat: f64,
    m_per_deg_lon: f64,
    m_per_deg_lat: f64,
    bound_m: f64,
) -> Vec<(Vec<Pt>, Vec<f64>, Vec<f64>)> {
    let count = coords.len() >> 1;
    if count < 2 {
        return Vec::new();
    }
    let hw_at = |i: usize| -> f64 {
        widths
            .and_then(|w| w.get(i).copied())
            .filter(|&w| w > 0.0)
            .map(|w| (w as f64) * 0.5)
            .unwrap_or_else(|| {
                let q = discharges.get(i).copied().unwrap_or(0.6) as f64;
                compute_river_half_width_m(q, map_width_km)
            })
    };
    let mb_at = |i: usize| -> f64 { mouth_blends.and_then(|m| m.get(i).copied()).unwrap_or(0.0) as f64 };

    let mut runs = Vec::new();
    let mut cur_pts: Vec<Pt> = Vec::new();
    let mut cur_hw: Vec<f64> = Vec::new();
    let mut cur_mb: Vec<f64> = Vec::new();

    for i in 0..count - 1 {
        let ax = (coords[i * 2] as f64 - origin_lon) * m_per_deg_lon;
        let ay = (coords[i * 2 + 1] as f64 - origin_lat) * m_per_deg_lat;
        let bx = (coords[(i + 1) * 2] as f64 - origin_lon) * m_per_deg_lon;
        let by = (coords[(i + 1) * 2 + 1] as f64 - origin_lat) * m_per_deg_lat;
        if ax.max(bx) < -bound_m || ax.min(bx) > bound_m || ay.max(by) < -bound_m || ay.min(by) > bound_m {
            if cur_pts.len() >= 2 {
                runs.push((std::mem::take(&mut cur_pts), std::mem::take(&mut cur_hw), std::mem::take(&mut cur_mb)));
            } else {
                cur_pts.clear();
                cur_hw.clear();
                cur_mb.clear();
            }
            continue;
        }
        let Some((p0, p1, t0, t1)) = clip_seg_with_t(ax, ay, bx, by, bound_m) else {
            if cur_pts.len() >= 2 {
                runs.push((std::mem::take(&mut cur_pts), std::mem::take(&mut cur_hw), std::mem::take(&mut cur_mb)));
            } else {
                cur_pts.clear();
                cur_hw.clear();
                cur_mb.clear();
            }
            continue;
        };
        let hw_a = hw_at(i);
        let hw_b = hw_at(i + 1);
        let mb_a = mb_at(i);
        let mb_b = mb_at(i + 1);
        let h0 = hw_a + (hw_b - hw_a) * t0;
        let h1 = hw_a + (hw_b - hw_a) * t1;
        let m0 = mb_a + (mb_b - mb_a) * t0;
        let m1 = mb_a + (mb_b - mb_a) * t1;

        if cur_pts.is_empty() {
            cur_pts.push(p0);
            cur_pts.push(p1);
            cur_hw.push(h0);
            cur_hw.push(h1);
            cur_mb.push(m0);
            cur_mb.push(m1);
        } else {
            let prev = *cur_pts.last().unwrap();
            if crate::math::len2(prev[0] - p0[0], prev[1] - p0[1]) < 0.5 {
                if crate::math::len2(prev[0] - p1[0], prev[1] - p1[1]) >= 0.25 {
                    cur_pts.push(p1);
                    cur_hw.push(h1);
                    cur_mb.push(m1);
                }
            } else {
                if cur_pts.len() >= 2 {
                    runs.push((std::mem::take(&mut cur_pts), std::mem::take(&mut cur_hw), std::mem::take(&mut cur_mb)));
                }
                cur_pts = vec![p0, p1];
                cur_hw = vec![h0, h1];
                cur_mb = vec![m0, m1];
            }
        }
    }
    if cur_pts.len() >= 2 {
        runs.push((cur_pts, cur_hw, cur_mb));
    }
    runs
}
