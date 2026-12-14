//! Thalweg-safe river polyline extraction and island/gravel-bar deflection for river trade routes.

use super::land_clearance_at::DEG_TO_RAD;
use crate::core::River;
use crate::gen::det_math::det_cos;
use crate::gen::hydrology::ring_spatial::YStripRing;
use crate::gen::spline::Point2D;
use fmg_js::fround;

/// Even-odd point-in-ring test for a flat `[lon0, lat0, lon1, lat1, ...]` `Float32Array` ring.
pub fn point_in_flat_ring(x: f64, y: f64, ring: &[f32]) -> bool {
    let n = ring.len() / 2;
    if n < 3 {
        return false;
    }
    let mut inside = false;
    let mut j = n - 1;
    for i in 0..n {
        let xi = ring[i * 2] as f64;
        let yi = ring[i * 2 + 1] as f64;
        let xj = ring[j * 2] as f64;
        let yj = ring[j * 2 + 1] as f64;
        if ((yi > y) != (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi) {
            inside = !inside;
        }
        j = i;
    }
    inside
}

struct IslandPolyRef {
    outer: YStripRing,
    islands: Vec<YStripRing>,
}

fn collect_island_polys(rv: &River) -> Vec<IslandPolyRef> {
    let Some(ref polys) = rv.water_polygons else { return Vec::new() };
    let mut out = Vec::new();
    for poly in polys {
        if poly.islands.is_empty() {
            continue;
        }
        let outer = YStripRing::from_f32_flat(&poly.outer_ring[..]);
        if outer.is_empty() {
            continue;
        }
        let islands = poly
            .islands
            .iter()
            .map(|r| YStripRing::from_f32_flat(&r[..]))
            .filter(|ys| !ys.is_empty())
            .collect();
        out.push(IslandPolyRef { outer, islands });
    }
    out
}

fn inside_any_island(x: f64, y: f64, polys: &[IslandPolyRef]) -> Option<usize> {
    for (pi, p) in polys.iter().enumerate() {
        let bb = p.outer.bb;
        if x < bb[0] || x > bb[2] || y < bb[1] || y > bb[3] {
            continue;
        }
        for isl in &p.islands {
            if isl.contains(x, y) {
                return Some(pi);
            }
        }
    }
    None
}

fn is_open_water_in_poly(x: f64, y: f64, p: &IslandPolyRef) -> bool {
    if !p.outer.contains(x, y) {
        return false;
    }
    for isl in &p.islands {
        if isl.contains(x, y) {
            return false;
        }
    }
    true
}

/// Deflects a point inside an island hole onto the widest open-water thalweg channel of `poly`.
fn deflect_point_to_thalweg(
    pt: Point2D,
    tangent: Point2D,
    width_m: f64,
    m_per_deg_lat: f64,
    poly: &IslandPolyRef,
) -> Point2D {
    let cos_lat = det_cos(pt[1] * DEG_TO_RAD).max(0.15);
    let m_per_deg_lon = m_per_deg_lat * cos_lat;
    let tx = tangent[0] * m_per_deg_lon;
    let ty = tangent[1] * m_per_deg_lat;
    let t_len = (tx * tx + ty * ty).sqrt();
    let (nx, ny) = if t_len > 1e-6 { (-ty / t_len, tx / t_len) } else { (0.0, 1.0) };

    let max_probe = (width_m * 3.5).clamp(180.0, 3200.0);
    let step_m = (max_probe / 64.0).clamp(8.0, 45.0);
    let steps = (max_probe / step_m).ceil() as usize;

    let mut best_span = 0usize;
    let mut best_pt: Option<Point2D> = None;

    for sgn in [-1.0f64, 1.0] {
        let mut run_start: Option<usize> = None;
        let mut cur_best_len = 0usize;
        let mut cur_best_mid = 0usize;
        for k in 1..=steps {
            let d = k as f64 * step_m * sgn;
            let cx = pt[0] + (nx * d) / m_per_deg_lon;
            let cy = pt[1] + (ny * d) / m_per_deg_lat;
            if is_open_water_in_poly(cx, cy, poly) {
                if run_start.is_none() {
                    run_start = Some(k);
                }
            } else if let Some(rs) = run_start.take() {
                let len = k - rs;
                if len > cur_best_len {
                    cur_best_len = len;
                    cur_best_mid = (rs + k - 1) / 2;
                }
            }
        }
        if let Some(rs) = run_start {
            let len = steps + 1 - rs;
            if len > cur_best_len {
                cur_best_len = len;
                cur_best_mid = (rs + steps) / 2;
            }
        }
        if cur_best_len > best_span {
            best_span = cur_best_len;
            let d = cur_best_mid as f64 * step_m * sgn;
            best_pt = Some([
                fround(pt[0] + (nx * d) / m_per_deg_lon),
                fround(pt[1] + (ny * d) / m_per_deg_lat),
            ]);
        }
    }
    best_pt.unwrap_or(pt)
}

/// Appends `[pt[0], pt[1]]` as f32 only if it differs from the current tail by `> 1e-6` deg.
pub fn push_dedup_f32(out: &mut Vec<f32>, pt: Point2D) {
    let fx = fround(pt[0]) as f32;
    let fy = fround(pt[1]) as f32;
    if out.len() >= 2 {
        let lx = out[out.len() - 2];
        let ly = out[out.len() - 1];
        if (fx - lx).abs() < 1e-6 && (fy - ly).abs() < 1e-6 {
            return;
        }
    }
    out.push(fx);
    out.push(fy);
}

/// Appends river span `from_vi..=to_vi` to `out`, deflecting any vertex inside a `water_polygons`
/// island/gravel-bar hole smoothly onto the open-water thalweg.
pub fn append_river_span_thalweg(
    rv: &River,
    from_vi: usize,
    to_vi: usize,
    planet_radius_meters: f64,
    out: &mut Vec<f32>,
) {
    if from_vi > to_vi {
        return;
    }
    let start = if !out.is_empty() { from_vi + 1 } else { from_vi };
    if start > to_vi {
        return;
    }
    let v_count = rv.coordinates.len() / 2;
    let end = to_vi.min(v_count.saturating_sub(1));
    if start > end {
        return;
    }

    let island_polys = collect_island_polys(rv);
    let m_per_deg_lat = std::f64::consts::PI * planet_radius_meters / 180.0;
    let mut span_pts: Vec<Point2D> = Vec::with_capacity(end - start + 1);
    let mut deflected_mask: Vec<bool> = Vec::with_capacity(end - start + 1);

    for vi in start..=end {
        let pt: Point2D = [rv.coordinates[vi * 2] as f64, rv.coordinates[vi * 2 + 1] as f64];
        if let Some(pi) = inside_any_island(pt[0], pt[1], &island_polys) {
            let prev_i = vi.saturating_sub(1);
            let next_i = (vi + 1).min(v_count - 1);
            let tangent = [
                rv.coordinates[next_i * 2] as f64 - rv.coordinates[prev_i * 2] as f64,
                rv.coordinates[next_i * 2 + 1] as f64 - rv.coordinates[prev_i * 2 + 1] as f64,
            ];
            let width_m = rv
                .width_meters_at_vertex
                .as_ref()
                .and_then(|w| w.get(vi).copied())
                .map_or(140.0, |w| w as f64);
            let moved = deflect_point_to_thalweg(pt, tangent, width_m, m_per_deg_lat, &island_polys[pi]);
            span_pts.push(moved);
            deflected_mask.push(true);
        } else {
            span_pts.push(pt);
            deflected_mask.push(false);
        }
    }

    if deflected_mask.iter().any(|&d| d) && span_pts.len() >= 3 {
        for _ in 0..2 {
            let prev_pts = span_pts.clone();
            for i in 1..span_pts.len() - 1 {
                if !(deflected_mask[i] || deflected_mask[i - 1] || deflected_mask[i + 1]) {
                    continue;
                }
                let cand: Point2D = [
                    fround(prev_pts[i - 1][0] * 0.25 + prev_pts[i][0] * 0.5 + prev_pts[i + 1][0] * 0.25),
                    fround(prev_pts[i - 1][1] * 0.25 + prev_pts[i][1] * 0.5 + prev_pts[i + 1][1] * 0.25),
                ];
                if inside_any_island(cand[0], cand[1], &island_polys).is_none() {
                    span_pts[i] = cand;
                }
            }
        }
    }

    for p in span_pts {
        push_dedup_f32(out, p);
    }
}
