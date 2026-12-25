//! Rural-site and natural-landmark marker glyphs, drawn from analytic signed distances.

use super::jsmath::hypot;
use super::markers::{encode_signed_distance, marker_glyph};
use super::RenderedGlyph;

/// Distance from `p` to the segment `a`-`b`.
fn segment_distance([px, py]: [f64; 2], [ax, ay]: [f64; 2], [bx, by]: [f64; 2]) -> f64 {
    let (vx, vy) = (bx - ax, by - ay);
    let len_sq = vx * vx + vy * vy;
    let t = if len_sq > 1e-9 { (((px - ax) * vx + (py - ay) * vy) / len_sq).clamp(0.0, 1.0) } else { 0.0 };
    hypot(px - (ax + t * vx), py - (ay + t * vy))
}

/// Signed distance from `p` to the triangle `a`, `b`, `c` (positive inside).
fn triangle(p: [f64; 2], a: [f64; 2], b: [f64; 2], c: [f64; 2]) -> f64 {
    let nearest = segment_distance(p, a, b).min(segment_distance(p, b, c)).min(segment_distance(p, c, a));
    let side = |[ux, uy]: [f64; 2], [vx, vy]: [f64; 2]| (vx - ux) * (p[1] - uy) - (vy - uy) * (p[0] - ux);
    let (c0, c1, c2) = (side(a, b), side(b, c), side(c, a));
    let inside = (c0 >= 0.0 && c1 >= 0.0 && c2 >= 0.0) || (c0 <= 0.0 && c1 <= 0.0 && c2 <= 0.0);
    if inside {
        nearest
    } else {
        -nearest
    }
}

/// Orchard: a trefoil canopy on a trunk.
fn orchard(dx: f64, dy: f64) -> f64 {
    let top = 4.2 - hypot(dx, dy + 3.2);
    let right = 3.8 - hypot(dx - 3.6, dy - 0.6);
    let left = 3.8 - hypot(dx + 3.6, dy - 0.6);
    let trunk = (1.6 - dx.abs()).min(4.0 - (dy - 5.0).abs());
    top.max(right).max(left).max(trunk)
}

/// Livestock: a square paddock rail round a central dot.
fn paddock(dx: f64, dy: f64) -> f64 {
    let reach = dx.abs().max(dy.abs());
    (7.4 - reach).min(reach - 4.4).max(2.4 - hypot(dx, dy))
}

/// The scale the crossed bars' diagonal axes are drawn at: the eight-digit decimal 0.70710678 the
/// glyphs were authored with, written as the exact ratio it stands for (not the constant 1/sqrt(2),
/// which differs from it in the last places and would move the rasterized edges).
const DIAGONAL_SCALE: f64 = 70_710_678.0 / 100_000_000.0;

/// Mining or quarry: two crossed bars on the diagonals.
fn crossed_picks(dx: f64, dy: f64) -> f64 {
    let (u, v) = ((dx + dy) * DIAGONAL_SCALE, (dx - dy) * DIAGONAL_SCALE);
    let bar = |across: f64, along: f64| (2.1 - across.abs()).min(8.6 - along.abs());
    bar(u, v).max(bar(v, u))
}

/// Rural industry: a six-toothed millwheel with a hub hole, its rim at `6.8 + 1.9 cos(6 * angle)`.
fn millwheel(dx: f64, dy: f64) -> f64 {
    let r = hypot(dx, dy);
    // cos(6t) as a polynomial in cos(t)^2: exact arithmetic only, so the same on every platform.
    let c2 = (dx / r) * (dx / r);
    let cos6 = ((32.0 * c2 - 48.0) * c2 + 18.0) * c2 - 1.0;
    (6.8 + 1.9 * cos6 - r).min(r - 2.6)
}

/// The marker of a rural site of `category` (40 agriculture, 41 orchard, 42 livestock,
/// 43 mining or quarry, 44 rural industry).
pub(super) fn rural_site_marker(category: u8) -> RenderedGlyph {
    let shape: fn(f64, f64) -> f64 = match category {
        40 => |dx, dy| 8.2 - (dx.abs() + dy.abs()),
        41 => orchard,
        42 => paddock,
        43 => crossed_picks,
        _ => millwheel,
    };
    marker_glyph(|dx, dy| encode_signed_distance(shape(dx, dy)))
}

/// The 17 sample columns of the lake and waterfall wave lines, evenly spaced over `-9.2..=9.2`.
fn wave_x(i: usize) -> f64 {
    -9.2 + (18.4 * i as f64) / 16.0
}

/// Lake ripple height `1.65 sin(0.56 x)` at each `wave_x`.
const RIPPLE_Y: [f64; 17] = [
    1.4931135068284085,
    1.6156555557050019,
    1.0909678170203794,
    0.12923960522692773,
    -0.8842618461906222,
    -1.5435290025336204,
    -1.584460186907344,
    -0.990658413163794,
    0.0,
    0.990658413163794,
    1.5844601869073442,
    1.5435290025336204,
    0.8842618461906222,
    -0.12923960522692773,
    -1.090967817020379,
    -1.615655555705002,
    -1.4931135068284085,
];

/// Waterfall plunge-pool height `7.2 + 1.15 cos(0.55 x)` at each `wave_x`.
const SPLASH_Y: [f64; 17] = [
    7.591750591323958,
    6.876791455460378,
    6.286880333221748,
    6.050251333196631,
    6.258455210831011,
    6.830938769846378,
    7.546210551872457,
    8.12753494129691,
    8.35,
    8.12753494129691,
    7.5462105518724565,
    6.830938769846378,
    6.258455210831011,
    6.050251333196631,
    6.286880333221748,
    6.876791455460379,
    7.591750591323958,
];

/// Distance from `p` to the polyline through `wave_x(i), ys[i] + lift`.
fn wave_distance(p: [f64; 2], ys: &[f64; 17], lift: f64) -> f64 {
    (0..16).fold(f64::INFINITY, |nearest, i| {
        nearest.min(segment_distance(p, [wave_x(i), ys[i] + lift], [wave_x(i + 1), ys[i + 1] + lift]))
    })
}

/// Mountain peak: a tall triangle with a lower shoulder.
fn peak(p: [f64; 2]) -> f64 {
    let main = triangle(p, [-1.5, -9.2], [-10.0, 8.2], [6.2, 8.2]);
    let side = triangle(p, [4.8, -5.0], [-0.8, 8.2], [10.2, 8.2]);
    main.max(side)
}

/// Forest: three conifer crowns, the middle one in front on a trunk.
fn forest(p: [f64; 2]) -> f64 {
    let center = triangle(p, [0.0, -10.2], [-4.7, 5.2], [4.7, 5.2]);
    let left = triangle(p, [-6.2, -4.6], [-10.4, 6.0], [-2.0, 6.0]);
    let right = triangle(p, [6.2, -4.6], [2.0, 6.0], [10.4, 6.0]);
    let sides = left.max(right).min(-(center + 1.45));
    let trunk = (1.55 - p[0].abs()).min(2.6 - (p[1] - 7.2).abs());
    center.max(trunk).max(sides)
}

/// Waterfall: a crest bar, three falling streams and the pool's splash line.
fn waterfall(p: [f64; 2]) -> f64 {
    let crest = 1.45 - segment_distance(p, [-7.8, -6.8], [7.8, -6.8]);
    let left = 1.35 - segment_distance(p, [-4.6, -6.4], [-5.6, 3.6]);
    let center = 1.45 - segment_distance(p, [0.0, -6.4], [0.0, 4.4]);
    let right = 1.35 - segment_distance(p, [4.6, -6.4], [5.6, 3.6]);
    crest.max(left).max(center).max(right).max(1.45 - wave_distance(p, &SPLASH_Y, 0.0))
}

/// Lake: two parallel ripple lines.
fn lake(p: [f64; 2]) -> f64 {
    1.68 - wave_distance(p, &RIPPLE_Y, -3.25).min(wave_distance(p, &RIPPLE_Y, 3.25))
}

/// The marker of a natural landmark of `category` (60 peak, 61 forest, 62 lake, 63 waterfall).
pub(super) fn natural_marker(category: u8) -> RenderedGlyph {
    let shape: fn([f64; 2]) -> f64 = match category {
        60 => peak,
        61 => forest,
        63 => waterfall,
        _ => lake,
    };
    marker_glyph(|dx, dy| encode_signed_distance(shape([dx, dy])))
}
