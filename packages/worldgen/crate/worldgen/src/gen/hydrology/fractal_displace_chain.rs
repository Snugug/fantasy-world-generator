//! Fractal displace chain helpers (`clamp`, `is_on_map_boundary`, `fractal_displace_chain`) for hydrology.

use crate::gen::spline::Point2D;


pub const SYLLABLES_A: &[&str] = &[
    "Al", "Bel", "Cor", "Dan", "El", "Fae", "Gar", "Hal", "Is", "Kel", "Lor", "Mor", "Nar", "Or", "Pel", "Rhi", "Sil", "Tor", "Val",
    "Wyr",
];

pub const SYLLABLES_B: &[&str] = &["uin", "ar", "en", "is", "on", "ia", "eth", "or", "an", "ir", "os", "yn"];

#[inline]
pub fn clamp(v: f64, lo: f64, hi: f64) -> f64 {
    if v < lo {
        lo
    } else if v > hi {
        hi
    } else {
        v
    }
}

#[inline]
fn imul(a: u32, b: u32) -> u32 {
    a.wrapping_mul(b)
}

fn edge_jitter_hash(x0: f64, y0: f64, x1: f64, y1: f64, seed: u32) -> f64 {
    let qx0 = ((x0 * 100_000.0).round()) as i64 as i32;
    let qy0 = ((y0 * 100_000.0).round()) as i64 as i32;
    let qx1 = ((x1 * 100_000.0).round()) as i64 as i32;
    let qy1 = ((y1 * 100_000.0).round()) as i64 as i32;
    let lo_x = f64::min(qx0 as f64, qx1 as f64) as i32;
    let hi_x = f64::max(qx0 as f64, qx1 as f64) as i32;
    let lo_y = f64::min(qy0 as f64, qy1 as f64) as i32;
    let hi_y = f64::max(qy0 as f64, qy1 as f64) as i32;
    let mut h: u32 = seed
        ^ imul((lo_x as u32) ^ 0x5bd1e995, 0x9e3779b1)
        ^ imul((hi_x as u32) ^ 0x27d4eb2d, 0x85ebca77)
        ^ imul(((lo_y as f64 + 17.0) as i64 as i32) as u32, 0xc2b2ae35)
        ^ imul(((hi_y as f64 + 31.0) as i64 as i32) as u32, 0x165667b1);
    h ^= h >> 15;
    h = imul(h, 0x2c1b3c6d);
    h ^= h >> 12;
    h as f64 / 4294967296.0 - 0.5
}

#[allow(clippy::too_many_arguments)]
pub fn is_on_map_boundary(
    lon: f64,
    lat: f64,
    min_lon: f64,
    min_lat: f64,
    max_lon: f64,
    max_lat: f64,
    eps_lon: f64,
    eps_lat: f64,
) -> bool {
    (lon - min_lon).abs() <= eps_lon
        || (lon - max_lon).abs() <= eps_lon
        || (lat - min_lat).abs() <= eps_lat
        || (lat - max_lat).abs() <= eps_lat
}

fn round_chain_corners(pts: &[Point2D], closed: bool, min_lon: f64, min_lat: f64, max_lon: f64, max_lat: f64) -> Vec<Point2D> {
    let n = pts.len();
    if n < 3 {
        return pts.to_vec();
    }

    if closed {
        let mut out: Vec<Point2D> = Vec::with_capacity(n * 2);
        for i in 0..n {
            let p0 = pts[i];
            let p1 = pts[(i + 1) % n];
            out.push([clamp(p0[0] * 0.75 + p1[0] * 0.25, min_lon, max_lon), clamp(p0[1] * 0.75 + p1[1] * 0.25, min_lat, max_lat)]);
            out.push([clamp(p0[0] * 0.25 + p1[0] * 0.75, min_lon, max_lon), clamp(p0[1] * 0.25 + p1[1] * 0.75, min_lat, max_lat)]);
        }
        return out;
    }

    let mut out: Vec<Point2D> = vec![pts[0]];
    for i in 0..n - 1 {
        let p0 = pts[i];
        let p1 = pts[i + 1];
        if i > 0 {
            out.push([clamp(p0[0] * 0.75 + p1[0] * 0.25, min_lon, max_lon), clamp(p0[1] * 0.75 + p1[1] * 0.25, min_lat, max_lat)]);
        }
        if i < n - 2 {
            out.push([clamp(p0[0] * 0.25 + p1[0] * 0.75, min_lon, max_lon), clamp(p0[1] * 0.25 + p1[1] * 0.75, min_lat, max_lat)]);
        }
    }
    out.push(pts[n - 1]);
    out
}

pub fn fractal_displace_chain(
    pts: &[Point2D],
    closed: bool,
    seed: u32,
    min_lon: f64,
    min_lat: f64,
    max_lon: f64,
    max_lat: f64,
) -> Vec<Point2D> {
    let mut cur = round_chain_corners(pts, closed, min_lon, min_lat, max_lon, max_lat);
    cur = round_chain_corners(&cur, closed, min_lon, min_lat, max_lon, max_lat);
    let scales = [0.095, 0.035];

    for (pass, &scale) in scales.iter().enumerate() {
        let pass_seed = seed.wrapping_add((pass as u32).wrapping_mul(0x9e3779b9));
        let mut next: Vec<Point2D> = Vec::with_capacity(cur.len() * 2 + 1);
        let seg_count = if closed { cur.len() as i64 } else { cur.len() as i64 - 1 };

        let mut i = 0i64;
        while i < seg_count {
            let iu = i as usize;
            let p0 = cur[iu];
            let p1 = cur[(iu + 1) % cur.len()];
            next.push(p0);

            let dx = p1[0] - p0[0];
            let dy = p1[1] - p0[1];
            let jit = edge_jitter_hash(p0[0], p0[1], p1[0], p1[1], pass_seed) * scale;
            let mx = clamp((p0[0] + p1[0]) * 0.5 - dy * jit, min_lon, max_lon);
            let my = clamp((p0[1] + p1[1]) * 0.5 + dx * jit, min_lat, max_lat);
            next.push([mx, my]);
            i += 1;
        }

        if !closed && !cur.is_empty() {
            next.push(cur[cur.len() - 1]);
        }

        let len = next.len();
        let mut relaxed: Vec<Point2D> = Vec::with_capacity(len);
        for i in 0..len {
            if !closed && (i == 0 || i == len - 1) {
                relaxed.push(next[i]);
                continue;
            }
            let prev = next[(i + len - 1) % len];
            let c = next[i];
            let nxt = next[(i + 1) % len];
            relaxed.push([
                clamp(prev[0] * 0.16 + c[0] * 0.68 + nxt[0] * 0.16, min_lon, max_lon),
                clamp(prev[1] * 0.16 + c[1] * 0.68 + nxt[1] * 0.16, min_lat, max_lat),
            ]);
        }
        cur = relaxed;
    }

    cur
}
