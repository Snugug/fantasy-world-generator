//! Clip ring to square box helpers (`polygon_signed_area`, `ensure_winding`, `ensure_closed_unique_ring`) for geom helpers.


/// `Pt = [number, number]`.
pub type Pt = [f64; 2];

pub fn polygon_signed_area(pts: &[Pt]) -> f64 {
    let mut area = 0.0;
    let n = pts.len();
    if n == 0 {
        return area * 0.5;
    }
    let mut j = n - 1;
    for i in 0..n {
        area += pts[j][0] * pts[i][1] - pts[i][0] * pts[j][1];
        j = i;
    }
    area * 0.5
}

pub fn ensure_winding(pts: &[Pt], want_ccw: bool) -> Vec<Pt> {
    let mut copy: Vec<Pt> = pts.to_vec();
    let area = polygon_signed_area(&copy);
    if (area > 0.0) != want_ccw {
        copy.reverse();
    }
    copy
}

/// `ensureClosedUniqueRing(pts, minArea = 1.0)`.
pub fn ensure_closed_unique_ring(pts: &[Pt], min_area: f64) -> Option<Vec<Pt>> {
    let mut clean: Vec<Pt> = Vec::with_capacity(pts.len());
    for p in pts {
        if !p[0].is_finite() || !p[1].is_finite() {
            continue;
        }
        match clean.last() {
            None => clean.push(*p),
            Some(prev) => {
                if crate::math::len2(p[0] - prev[0], p[1] - prev[1]) >= 0.25 {
                    clean.push(*p);
                }
            }
        }
    }
    if clean.len() >= 2 {
        let first = clean[0];
        let last = clean[clean.len() - 1];
        if crate::math::len2(first[0] - last[0], first[1] - last[1]) < 0.25 {
            clean.pop();
        }
    }
    if clean.len() < 3 {
        return None;
    }
    let area = polygon_signed_area(&clean);
    if area.abs() < min_area {
        return None;
    }
    if area < 0.0 {
        clean.reverse();
    }
    Some(clean)
}

pub fn polygon_centroid(pts: &[Pt]) -> Pt {
    let n = pts.len();
    if n == 0 {
        return [0.0, 0.0];
    }
    let mut area2 = 0.0;
    let mut cx = 0.0;
    let mut cy = 0.0;
    let mut j = n - 1;
    for i in 0..n {
        let x0 = pts[j][0];
        let y0 = pts[j][1];
        let x1 = pts[i][0];
        let y1 = pts[i][1];
        let cross = x0 * y1 - x1 * y0;
        area2 += cross;
        cx += (x0 + x1) * cross;
        cy += (y0 + y1) * cross;
        j = i;
    }
    if area2.abs() < 1e-4 {
        let mut sx = 0.0;
        let mut sy = 0.0;
        for p in pts {
            sx += p[0];
            sy += p[1];
        }
        return [sx / n as f64, sy / n as f64];
    }
    [cx / (3.0 * area2), cy / (3.0 * area2)]
}

pub fn point_in_poly(x: f64, y: f64, ring: &[Pt]) -> bool {
    let n = ring.len();
    if n < 3 {
        return false;
    }
    let mut inside = false;
    let mut j = n - 1;
    for i in 0..n {
        let xi = ring[i][0];
        let yi = ring[i][1];
        let xj = ring[j][0];
        let yj = ring[j][1];
        let intersect = (yi > y) != (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
        if intersect {
            inside = !inside;
        }
        j = i;
    }
    inside
}

pub fn ring_bbox(pts: &[Pt]) -> [f64; 4] {
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for &[x, y] in pts {
        if x < min_x {
            min_x = x;
        }
        if y < min_y {
            min_y = y;
        }
        if x > max_x {
            max_x = x;
        }
        if y > max_y {
            max_y = y;
        }
    }
    [min_x, min_y, max_x, max_y]
}

/// `b[0] - a[0] || 1e-9`.
#[inline]
fn or_eps(d: f64) -> f64 {
    if crate::truthy(d) {
        d
    } else {
        1e-9
    }
}

fn clip_edge(poly: &[Pt], inside: impl Fn(&Pt) -> bool, intersect: impl Fn(&Pt, &Pt) -> Pt) -> Vec<Pt> {
    if poly.is_empty() {
        return Vec::new();
    }
    let mut res: Vec<Pt> = Vec::with_capacity(poly.len() + 4);
    for i in 0..poly.len() {
        let a = &poly[i];
        let b = &poly[(i + 1) % poly.len()];
        let a_in = inside(a);
        let b_in = inside(b);
        if a_in && b_in {
            res.push(*b);
        } else if a_in && !b_in {
            res.push(intersect(a, b));
        } else if !a_in && b_in {
            res.push(intersect(a, b));
            res.push(*b);
        }
    }
    res
}

/// Sutherland-Hodgman polygon clip against axis-aligned box [-bound, bound]^2.
pub fn clip_ring_to_square_box(pts: &[Pt], bound: f64) -> Vec<Pt> {
    let mut out: Vec<Pt> = pts.to_vec();
    out = clip_edge(
        &out,
        |p| p[0] >= -bound,
        |a, b| {
            let t = (-bound - a[0]) / or_eps(b[0] - a[0]);
            [-bound, a[1] + t * (b[1] - a[1])]
        },
    );
    out = clip_edge(
        &out,
        |p| p[0] <= bound,
        |a, b| {
            let t = (bound - a[0]) / or_eps(b[0] - a[0]);
            [bound, a[1] + t * (b[1] - a[1])]
        },
    );
    out = clip_edge(
        &out,
        |p| p[1] >= -bound,
        |a, b| {
            let t = (-bound - a[1]) / or_eps(b[1] - a[1]);
            [a[0] + t * (b[0] - a[0]), -bound]
        },
    );
    out = clip_edge(
        &out,
        |p| p[1] <= bound,
        |a, b| {
            let t = (bound - a[1]) / or_eps(b[1] - a[1]);
            [a[0] + t * (b[0] - a[0]), bound]
        },
    );
    out
}

pub fn rotate_translate(local_pts: &[Pt], angle_rad: f64, cx: f64, cy: f64) -> Vec<Pt> {
    let c = f64::cos(angle_rad);
    let s = f64::sin(angle_rad);
    local_pts.iter().map(|&[lx, ly]| [cx + lx * c - ly * s, cy + lx * s + ly * c]).collect()
}

pub fn rect_poly(w: f64, h: f64, angle_rad: f64, cx: f64, cy: f64) -> Vec<Pt> {
    let hw = w * 0.5;
    let hh = h * 0.5;
    let c = f64::cos(angle_rad);
    let s = f64::sin(angle_rad);
    let hwc = hw * c;
    let hws = hw * s;
    let hhc = hh * c;
    let hhs = hh * s;
    vec![
        [cx - hwc + hhs, cy - hws - hhc],
        [cx + hwc + hhs, cy + hws - hhc],
        [cx + hwc - hhs, cy + hws + hhc],
        [cx - hwc - hhs, cy - hws + hhc],
    ]
}

pub fn trapezoid_poly(w_bottom: f64, w_top: f64, h: f64, angle_rad: f64, cx: f64, cy: f64) -> Vec<Pt> {
    let hb = w_bottom * 0.5;
    let ht = w_top * 0.5;
    let hh = h * 0.5;
    rotate_translate(&[[-hb, -hh], [hb, -hh], [ht, hh], [-ht, hh]], angle_rad, cx, cy)
}

pub fn regular_poly(sides: f64, radius: f64, angle_rad: f64, cx: f64, cy: f64) -> Vec<Pt> {
    let mut pts: Vec<Pt> = Vec::new();
    let mut i = 0.0;
    while i < sides {
        let a = angle_rad + (i / sides) * std::f64::consts::PI * 2.0;
        pts.push([cx + f64::cos(a) * radius, cy + f64::sin(a) * radius]);
        i += 1.0;
    }
    pts
}

pub fn ellipse_poly(rx: f64, ry: f64, segments: f64, angle_rad: f64, cx: f64, cy: f64) -> Vec<Pt> {
    let mut local: Vec<Pt> = Vec::new();
    let mut i = 0.0;
    while i < segments {
        let a = (i / segments) * std::f64::consts::PI * 2.0;
        local.push([f64::cos(a) * rx, f64::sin(a) * ry]);
        i += 1.0;
    }
    rotate_translate(&local, angle_rad, cx, cy)
}

pub fn l_shape_poly(w: f64, h: f64, arm_frac_x: f64, arm_frac_y: f64, angle_rad: f64, cx: f64, cy: f64) -> Vec<Pt> {
    let hw = w * 0.5;
    let hh = h * 0.5;
    let cut_x = -hw + w * arm_frac_x;
    let cut_y = -hh + h * arm_frac_y;
    rotate_translate(
        &[[-hw, -hh], [hw, -hh], [hw, cut_y], [cut_x, cut_y], [cut_x, hh], [-hw, hh]],
        angle_rad,
        cx,
        cy,
    )
}
