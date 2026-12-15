//! Port of packages/generator/src/city/cadastral-fields/split-poly-against-corridor-segment.ts.

use crate::gen::city::geom_helpers::{dist_point_to_segment_sq, ensure_winding, Pt};
use fmg_js::math;

#[derive(Clone, Copy, Debug)]
pub struct PolyStats {
    pub area: f64,
    pub cx: f64,
    pub cy: f64,
    pub min_x: f64,
    pub min_y: f64,
    pub max_x: f64,
    pub max_y: f64,
}

/// Computes unsigned area, centroid, and bounding box of a simple polygon.
pub fn polygon_stats(poly: &[Pt]) -> PolyStats {
    let n = poly.len();
    if n < 3 {
        return PolyStats { area: 0.0, cx: 0.0, cy: 0.0, min_x: 0.0, min_y: 0.0, max_x: 0.0, max_y: 0.0 };
    }
    let mut double_area = 0.0;
    let mut cx = 0.0;
    let mut cy = 0.0;
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for i in 0..n {
        let a = poly[i];
        let b = poly[(i + 1) % n];
        let cross = a[0] * b[1] - b[0] * a[1];
        double_area += cross;
        cx += (a[0] + b[0]) * cross;
        cy += (a[1] + b[1]) * cross;
        if a[0] < min_x {
            min_x = a[0];
        }
        if a[1] < min_y {
            min_y = a[1];
        }
        if a[0] > max_x {
            max_x = a[0];
        }
        if a[1] > max_y {
            max_y = a[1];
        }
    }
    let area = double_area.abs() * 0.5;
    if double_area.abs() < 1e-6 {
        let mut sx = 0.0;
        let mut sy = 0.0;
        for p in poly {
            sx += p[0];
            sy += p[1];
        }
        return PolyStats { area: 0.0, cx: sx / n as f64, cy: sy / n as f64, min_x, min_y, max_x, max_y };
    }
    PolyStats { area, cx: cx / (3.0 * double_area), cy: cy / (3.0 * double_area), min_x, min_y, max_x, max_y }
}

/// Exact Sutherland–Hodgman half-plane clip: keeps `(x - px) * nx + (y - py) * ny >= 0`.
pub fn clip_polygon_half_plane(poly: &[Pt], px: f64, py: f64, nx: f64, ny: f64) -> Vec<Pt> {
    let n = poly.len();
    if n < 3 {
        return Vec::new();
    }
    let mut out: Vec<Pt> = Vec::with_capacity(n + 2);
    let mut prev = poly[n - 1];
    let mut prev_dist = (prev[0] - px) * nx + (prev[1] - py) * ny;
    for &cur in poly.iter() {
        let cur_dist = (cur[0] - px) * nx + (cur[1] - py) * ny;
        let prev_in = prev_dist >= 0.0;
        let cur_in = cur_dist >= 0.0;
        if prev_in != cur_in {
            let denom = prev_dist - cur_dist;
            let t = if denom.abs() > 1e-12 { prev_dist / denom } else { 0.5 };
            out.push([prev[0] + (cur[0] - prev[0]) * t, prev[1] + (cur[1] - prev[1]) * t]);
        }
        if cur_in {
            out.push(cur);
        }
        prev = cur;
        prev_dist = cur_dist;
    }
    if out.len() >= 3 {
        out
    } else {
        Vec::new()
    }
}

/// Insets a CCW convex polygon by `dist` meters cleanly without self-intersections.
pub fn inset_convex_poly(poly: &[Pt], dist: f64) -> Vec<Pt> {
    if poly.len() < 3 || dist <= 0.0 {
        return poly.to_vec();
    }
    let mut cur: Vec<Pt> = ensure_winding(poly, true);
    let n = cur.len();
    let mut edges: Vec<(Pt, Pt)> = Vec::with_capacity(n);
    for i in 0..n {
        edges.push((cur[i], cur[(i + 1) % n]));
    }
    for (a, b) in edges {
        let dx = b[0] - a[0];
        let dy = b[1] - a[1];
        let len = math::hypot2(dx, dy);
        if len < 1e-6 {
            continue;
        }
        // Inward normal for CCW polygon is (-dy / len, dx / len)
        let nx = -dy / len;
        let ny = dx / len;
        cur = clip_polygon_half_plane(&cur, a[0] + nx * dist, a[1] + ny * dist, nx, ny);
        if cur.len() < 3 {
            return Vec::new();
        }
    }
    cur
}

/// Ray-cast point-in-polygon test.
pub fn point_in_poly(x: f64, y: f64, poly: &[Pt]) -> bool {
    let mut inside = false;
    let n = poly.len();
    if n == 0 {
        return false;
    }
    let mut j = n - 1;
    for i in 0..n {
        let xi = poly[i][0];
        let yi = poly[i][1];
        let xj = poly[j][0];
        let yj = poly[j][1];
        let intersect = (yi > y) != (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-12) + xi;
        if intersect {
            inside = !inside;
        }
        j = i;
    }
    inside
}

fn poly_bbox(poly: &[Pt]) -> (f64, f64, f64, f64) {
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for p in poly {
        if p[0] < min_x {
            min_x = p[0];
        }
        if p[1] < min_y {
            min_y = p[1];
        }
        if p[0] > max_x {
            max_x = p[0];
        }
        if p[1] > max_y {
            max_y = p[1];
        }
    }
    (min_x, min_y, max_x, max_y)
}

/// The shared "fast AABB reject against segment + clearance" test.
#[allow(clippy::too_many_arguments)]
pub(crate) fn bbox_misses_segment(poly: &[Pt], ax: f64, ay: f64, bx: f64, by: f64, clear_half_w: f64) -> bool {
    let (min_x, min_y, max_x, max_y) = poly_bbox(poly);
    max_x < fmg_js::min(ax, bx) - clear_half_w
        || min_x > fmg_js::max(ax, bx) + clear_half_w
        || max_y < fmg_js::min(ay, by) - clear_half_w
        || min_y > fmg_js::max(ay, by) + clear_half_w
}

/// Clips a convex parcel polygon cleanly along a linear corridor (road, river, or rail segment)
/// whenever the polygon touches or crosses the corridor's clearance envelope, keeping the side
/// on which `(seedX, seedY)` resides.
#[allow(clippy::too_many_arguments)]
pub fn clip_poly_against_corridor_segment(
    poly: &[Pt],
    seed_x: f64,
    seed_y: f64,
    ax: f64,
    ay: f64,
    bx: f64,
    by: f64,
    clear_half_w: f64,
) -> Vec<Pt> {
    if poly.len() < 3 {
        return Vec::new();
    }
    let dx = bx - ax;
    let dy = by - ay;
    let len_sq = dx * dx + dy * dy;
    if len_sq < 1e-4 {
        return poly.to_vec();
    }
    let len = len_sq.sqrt();

    if bbox_misses_segment(poly, ax, ay, bx, by, clear_half_w) {
        return poly.to_vec();
    }

    let nx0 = -dy / len;
    let ny0 = dx / len;
    let seed_side = (seed_x - ax) * nx0 + (seed_y - ay) * ny0;
    let mut t_min = f64::INFINITY;
    let mut t_max = f64::NEG_INFINITY;
    let mut min_signed = f64::INFINITY;
    let mut max_signed = f64::NEG_INFINITY;
    let mut near_seg = false;
    let clear_sq = clear_half_w * clear_half_w;
    for p in poly {
        let t = ((p[0] - ax) * dx + (p[1] - ay) * dy) / len_sq;
        if t < t_min {
            t_min = t;
        }
        if t > t_max {
            t_max = t;
        }
        let sd = (p[0] - ax) * nx0 + (p[1] - ay) * ny0;
        if sd < min_signed {
            min_signed = sd;
        }
        if sd > max_signed {
            max_signed = sd;
        }
        if dist_point_to_segment_sq(p[0], p[1], ax, ay, bx, by) < clear_sq {
            near_seg = true;
        }
    }
    if t_max < -0.05 || t_min > 1.05 {
        return poly.to_vec();
    }
    let straddles = min_signed < clear_half_w && max_signed > -clear_half_w;
    if !near_seg && !straddles {
        return poly.to_vec();
    }

    let sign = if seed_side >= 0.0 { 1.0 } else { -1.0 };
    let nx = nx0 * sign;
    let ny = ny0 * sign;
    clip_polygon_half_plane(poly, ax + nx * clear_half_w, ay + ny * clear_half_w, nx, ny)
}

/// Splits a convex polygon on BOTH sides of a corridor segment with a clearance margin
/// `clearHalfW`, preserving both abutting halves. `minArea` defaults to 550 in TS.
#[allow(clippy::too_many_arguments)]
pub fn split_poly_against_corridor_segment(
    poly: &[Pt],
    ax: f64,
    ay: f64,
    bx: f64,
    by: f64,
    clear_half_w: f64,
    min_area: f64,
) -> Vec<Vec<Pt>> {
    if poly.len() < 3 {
        return Vec::new();
    }
    let dx = bx - ax;
    let dy = by - ay;
    let len_sq = dx * dx + dy * dy;
    if len_sq < 1e-4 {
        return vec![poly.to_vec()];
    }
    let len = len_sq.sqrt();

    if bbox_misses_segment(poly, ax, ay, bx, by, clear_half_w) {
        return vec![poly.to_vec()];
    }

    let nx0 = -dy / len;
    let ny0 = dx / len;
    let mut t_min = f64::INFINITY;
    let mut t_max = f64::NEG_INFINITY;
    let mut min_signed = f64::INFINITY;
    let mut max_signed = f64::NEG_INFINITY;
    let mut near_seg = false;
    let clear_sq = clear_half_w * clear_half_w;
    for p in poly {
        let t = ((p[0] - ax) * dx + (p[1] - ay) * dy) / len_sq;
        if t < t_min {
            t_min = t;
        }
        if t > t_max {
            t_max = t;
        }
        let sd = (p[0] - ax) * nx0 + (p[1] - ay) * ny0;
        if sd < min_signed {
            min_signed = sd;
        }
        if sd > max_signed {
            max_signed = sd;
        }
        if dist_point_to_segment_sq(p[0], p[1], ax, ay, bx, by) < clear_sq {
            near_seg = true;
        }
    }
    if t_max < -0.02 || t_min > 1.02 {
        return vec![poly.to_vec()];
    }
    let straddles = min_signed < clear_half_w && max_signed > -clear_half_w;
    if !near_seg && !straddles {
        return vec![poly.to_vec()];
    }

    let mut out: Vec<Vec<Pt>> = Vec::new();
    // Preserve intact field caps strictly behind open corridor endpoints (e.g., river source tips
    // at Ingen / Wuwei) so finite segments NEVER project blank trenches past their endpoints!
    let ux = dx / len;
    let uy = dy / len;
    let end_t_pad = clear_half_w / len;
    let mut body: Vec<Pt> = poly.to_vec();
    if t_min < -end_t_pad - 0.01 {
        let cap_a = clip_polygon_half_plane(&body, ax - ux * clear_half_w, ay - uy * clear_half_w, -ux, -uy);
        if cap_a.len() >= 3 && polygon_stats(&cap_a).area >= min_area {
            out.push(cap_a);
        }
        body = clip_polygon_half_plane(&body, ax - ux * clear_half_w, ay - uy * clear_half_w, ux, uy);
    }
    if body.len() >= 3 && t_max > 1.0 + end_t_pad + 0.01 {
        let cap_b = clip_polygon_half_plane(&body, bx + ux * clear_half_w, by + uy * clear_half_w, ux, uy);
        if cap_b.len() >= 3 && polygon_stats(&cap_b).area >= min_area {
            out.push(cap_b);
        }
        body = clip_polygon_half_plane(&body, bx + ux * clear_half_w, by + uy * clear_half_w, -ux, -uy);
    }
    if body.len() >= 3 {
        if max_signed > clear_half_w {
            let pos = clip_polygon_half_plane(&body, ax + nx0 * clear_half_w, ay + ny0 * clear_half_w, nx0, ny0);
            if pos.len() >= 3 && polygon_stats(&pos).area >= min_area {
                out.push(pos);
            }
        }
        if min_signed < -clear_half_w {
            let neg = clip_polygon_half_plane(&body, ax - nx0 * clear_half_w, ay - ny0 * clear_half_w, -nx0, -ny0);
            if neg.len() >= 3 && polygon_stats(&neg).area >= min_area {
                out.push(neg);
            }
        }
    }
    out
}
