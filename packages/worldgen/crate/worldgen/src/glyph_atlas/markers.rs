//! Town-rank and volcano marker glyphs, drawn from analytic signed distances (positive inside
//! the shape, in texels), and the stand-in text glyph for hosts without a canvas.

use super::jsmath::{hypot, texel};
use super::RenderedGlyph;

/// Side of every marker glyph bitmap, in texels.
const MARKER_SIZE: usize = 28;

/// A 28x28 marker glyph whose texel at offset `(dx, dy)` from the bitmap centre is `alpha(dx, dy)`.
pub(super) fn marker_glyph(alpha: impl Fn(f64, f64) -> u8) -> RenderedGlyph {
    let center = (MARKER_SIZE - 1) as f64 * 0.5;
    let mut data = Vec::with_capacity(MARKER_SIZE * MARKER_SIZE);
    for y in 0..MARKER_SIZE {
        for x in 0..MARKER_SIZE {
            data.push(alpha(x as f64 - center, y as f64 - center));
        }
    }
    RenderedGlyph { data, width: MARKER_SIZE, height: MARKER_SIZE, left: 3, top: 11, advance: 24 }
}

/// The shared marker encoding of a signed distance: ink inside, a flat halo band 2.1 texels
/// wide, then a fade to nothing.
pub(super) fn encode_signed_distance(sd: f64) -> u8 {
    if sd >= 0.0 {
        texel(194.0 + sd * 38.0)
    } else if sd >= -2.1 {
        172
    } else {
        texel(172.0 - (-sd - 2.1) * 38.0)
    }
}

/// Signed distance from `(px, py)` to the closed polygon `pts` (positive inside).
fn polygon_signed_distance(pts: &[[f64; 2]], px: f64, py: f64) -> f64 {
    let mut nearest = f64::INFINITY;
    let mut inside = false;
    let mut prev = pts[pts.len() - 1];
    for &cur in pts {
        let ([ax, ay], [bx, by]) = (prev, cur);
        let (ex, ey) = (bx - ax, by - ay);
        let t = (((px - ax) * ex + (py - ay) * ey) / (ex * ex + ey * ey)).clamp(0.0, 1.0);
        nearest = nearest.min(hypot(px - ax - t * ex, py - ay - t * ey));
        if (ay > py) != (by > py) && px < ((bx - ax) * (py - ay)) / (by - ay) + ax {
            inside = !inside;
        }
        prev = cur;
    }
    if inside {
        nearest
    } else {
        -nearest
    }
}

/// The capital's five-pointed star: outer radius 11, inner radius 4.5, first point straight up
/// (vertex `i` at `-90deg + 36deg * i`).
const STAR: [[f64; 2]; 10] = [
    [6.735557395310443e-16, -11.0],
    [2.6450336353161292, -3.6405764746872635],
    [10.461621679246688, -3.3991869381244215],
    [4.2797543233281905, 1.3905764746872633],
    [6.465637775217204, 8.899186938124423],
    [2.755455298081545e-16, 4.5],
    [-6.465637775217203, 8.899186938124423],
    [-4.2797543233281905, 1.3905764746872638],
    [-10.46162167924669, -3.39918693812442],
    [-2.6450336353161297, -3.640576474687263],
];

/// Texel of a ring-shaped stroke `half_width` either side of radius `mid`, at radius `r`.
fn ring(r: f64, mid: f64, half_width: f64) -> u8 {
    texel(191.0 + (half_width - (r - mid).abs()) * 38.0)
}

fn star_alpha(dx: f64, dy: f64) -> u8 {
    let sd = polygon_signed_distance(&STAR, dx, dy);
    if sd >= 0.0 {
        texel(192.0 + sd * 40.0)
    } else if sd >= -2.0 {
        172
    } else {
        texel(172.0 - (-sd - 2.0) * 40.0)
    }
}

/// Dot in a ring: a regional seat.
fn ringed_dot_alpha(r: f64) -> u8 {
    if r <= 3.2 {
        texel(192.0 + (3.2 - r) * 40.0)
    } else if r <= 5.7 {
        172
    } else if r <= 8.5 {
        ring(r, 7.1, 1.4)
    } else {
        texel(191.0 - (r - 8.5) * 34.0)
    }
}

/// Solid dot: a local seat.
fn dot_alpha(r: f64) -> u8 {
    if r <= 7.6 {
        texel(192.0 + (7.6 - r) * 40.0)
    } else {
        texel(191.0 - (r - 7.6) * 32.0)
    }
}

/// Hollow ring: any other town.
fn hollow_ring_alpha(r: f64) -> u8 {
    if r <= 5.0 {
        172
    } else if r <= 8.2 {
        ring(r, 6.6, 1.6)
    } else {
        texel(191.0 - (r - 8.2) * 32.0)
    }
}

/// The marker of a town of `rank` (1 other town, 2 local seat, 3 regional seat, 4 capital).
pub(super) fn rank_marker(rank: u8) -> RenderedGlyph {
    match rank {
        4 => marker_glyph(star_alpha),
        3 => marker_glyph(|dx, dy| ringed_dot_alpha(hypot(dx, dy))),
        2 => marker_glyph(|dx, dy| dot_alpha(hypot(dx, dy))),
        _ => marker_glyph(|dx, dy| hollow_ring_alpha(hypot(dx, dy))),
    }
}

/// A volcanic cone with a notched crater.
const VOLCANO_SILHOUETTE: [[f64; 2]; 5] = [[-10.2, 8.2], [10.2, 8.2], [3.6, -7.8], [0.0, -5.0], [-3.6, -7.8]];

/// Dormant volcano: the cone drawn hollow, as an outline with a pale interior and a faint halo.
fn dormant_volcano_alpha(sd: f64) -> u8 {
    let rim = 1.65 - (sd - 1.15).abs();
    if sd > 2.8 {
        172
    } else if rim >= 0.0 {
        texel(192.0 + rim * 38.0)
    } else if sd >= -1.8 {
        172
    } else {
        texel(172.0 - (-sd - 1.8) * 36.0)
    }
}

/// The volcano marker: a solid cone when `active`, an outlined one when dormant.
pub(super) fn volcano_marker(active: bool) -> RenderedGlyph {
    marker_glyph(|dx, dy| {
        let sd = polygon_signed_distance(&VOLCANO_SILHOUETTE, dx, dy);
        if active {
            encode_signed_distance(sd)
        } else {
            dormant_volcano_alpha(sd)
        }
    })
}

/// A round blob standing in for the text glyph of `ch` where no canvas can draw it (Node, native
/// tests): the same for every character but the space, which is empty.
pub fn synthetic_glyph(ch: char) -> RenderedGlyph {
    const SIZE: usize = 30;
    let is_space = ch == ' ';
    let mut data = vec![0u8; SIZE * SIZE];
    if !is_space {
        for (i, px) in data.iter_mut().enumerate() {
            let dist = hypot((i % SIZE) as f64 - 15.0, (i / SIZE) as f64 - 15.0);
            *px = texel(255.0 - dist * 14.0);
        }
    }
    RenderedGlyph { data, width: SIZE, height: SIZE, left: 1, top: 14, advance: if is_space { 8 } else { 15 } }
}
