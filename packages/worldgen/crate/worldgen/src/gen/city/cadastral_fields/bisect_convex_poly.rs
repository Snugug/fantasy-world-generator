//! Port of packages/generator/src/city/cadastral-fields/bisect-convex-poly.ts.

use super::split_poly_against_corridor_segment::{bbox_misses_segment, clip_polygon_half_plane, polygon_stats};
use crate::core::prng::Prng;
use crate::core::TradeGood;
use crate::gen::city::geom_helpers::{ensure_winding, Pt};
use crate::gen::vendor::d3_delaunay::Delaunay;
use fmg_js::math;

/// Clips a convex polygon strictly onto the OUTSIDE of a wall segment (away from `centerX, centerY`)
/// so an exterior field or pasture NEVER gets sliced through by a city wall curtain.
#[allow(clippy::too_many_arguments)]
pub fn clip_poly_outside_wall_segment(
    poly: &[Pt],
    center_x: f64,
    center_y: f64,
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
    let center_side = (center_x - ax) * nx0 + (center_y - ay) * ny0;
    // Outward normal points AWAY from the city center
    let out_sign = if center_side >= 0.0 { -1.0 } else { 1.0 };
    let nx = nx0 * out_sign;
    let ny = ny0 * out_sign;

    let mut t_min = f64::INFINITY;
    let mut t_max = f64::NEG_INFINITY;
    let mut min_out = f64::INFINITY;
    for p in poly {
        let t = ((p[0] - ax) * dx + (p[1] - ay) * dy) / len_sq;
        if t < t_min {
            t_min = t;
        }
        if t > t_max {
            t_max = t;
        }
        let sd = (p[0] - ax) * nx + (p[1] - ay) * ny;
        if sd < min_out {
            min_out = sd;
        }
    }
    // Do not clip exterior parcels that lie strictly past either endpoint of this wall segment
    // (otherwise long straight walls carve 50 m corner wedges out of farmland outside adjacent wall faces).
    if t_max <= 0.0 || t_min >= 1.0 {
        return poly.to_vec();
    }
    if min_out >= clear_half_w {
        return poly.to_vec();
    }
    clip_polygon_half_plane(poly, ax + nx * clear_half_w, ay + ny * clear_half_w, nx, ny)
}

/// Slices an organic convex polygon into `count` parallel abutting strips/terraces oriented along
/// `angleRad`, separated by a narrow `gapM` balk/ditch/wall gap.
pub fn slice_convex_poly_into_strips(poly: &[Pt], angle_rad: f64, count: f64, gap_m: f64) -> Vec<Vec<Pt>> {
    let mut count = count;
    if poly.len() < 3 || count <= 1.0 {
        return if poly.len() >= 3 { vec![poly.to_vec()] } else { Vec::new() };
    }
    let nx = -math::sin(angle_rad);
    let ny = math::cos(angle_rad);
    let mut u_min = f64::INFINITY;
    let mut u_max = f64::NEG_INFINITY;
    for p in poly {
        let u = p[0] * nx + p[1] * ny;
        if u < u_min {
            u_min = u;
        }
        if u > u_max {
            u_max = u;
        }
    }
    let span = u_max - u_min;
    if span < count * (gap_m + 14.0) {
        let reduced = fmg_js::max(1.0, (span / (gap_m + 16.0)).floor());
        if reduced <= 1.0 {
            return vec![poly.to_vec()];
        }
        count = reduced;
    }

    let mut out: Vec<Vec<Pt>> = Vec::new();
    let band_w = span / count;
    let half_gap = gap_m * 0.5;
    let mut i = 0.0;
    while i < count {
        let lo = u_min + i * band_w + (if i > 0.0 { half_gap } else { 0.0 });
        let hi = u_min + (i + 1.0) * band_w - (if i < count - 1.0 { half_gap } else { 0.0 });
        if hi - lo < 10.0 {
            i += 1.0;
            continue;
        }
        let mut strip = clip_polygon_half_plane(poly, nx * lo, ny * lo, nx, ny);
        strip = clip_polygon_half_plane(&strip, nx * hi, ny * hi, -nx, -ny);
        // Keep valid corner strips down to 160 m² so convex-parcel end-caps never leave 30 m blank notches.
        if strip.len() >= 3 && polygon_stats(&strip).area >= 160.0 {
            out.push(strip);
        }
        i += 1.0;
    }
    if !out.is_empty() {
        out
    } else {
        vec![poly.to_vec()]
    }
}

fn convex_poly_perimeter(poly: &[Pt]) -> f64 {
    let mut p = 0.0;
    let n = poly.len();
    for i in 0..n {
        let a = poly[i];
        let b = poly[(i + 1) % n];
        p += math::hypot2(b[0] - a[0], b[1] - a[1]);
    }
    p
}

/// Recursively bisects an organic convex polygon across its longest axis into interlocking
/// irregular sub-parcels. TS defaults: `minPieceAreaM2 = 1050`, `minPieceWidthM = 15`.
pub fn bisect_convex_poly(
    poly: &[Pt],
    depth: f64,
    gap_m: f64,
    rng: &mut Prng,
    min_piece_area_m2: f64,
    min_piece_width_m: f64,
) -> Vec<Vec<Pt>> {
    if depth <= 0.0 || poly.len() < 3 {
        return if poly.len() >= 3 { vec![poly.to_vec()] } else { Vec::new() };
    }
    let stats = polygon_stats(poly);
    if stats.area < min_piece_area_m2 * 2.2 {
        return vec![poly.to_vec()];
    }

    // Find axis with maximum span across 4 candidate angles
    let mut best_angle = 0.0;
    let mut best_span = 0.0;
    let mut best_lo = 0.0;
    for k in 0..4 {
        let ang = (k as f64 * std::f64::consts::PI) / 4.0;
        let ux = math::cos(ang);
        let uy = math::sin(ang);
        let mut lo = f64::INFINITY;
        let mut hi = f64::NEG_INFINITY;
        for p in poly {
            let u = p[0] * ux + p[1] * uy;
            if u < lo {
                lo = u;
            }
            if u > hi {
                hi = u;
            }
        }
        if hi - lo > best_span {
            best_span = hi - lo;
            best_angle = ang;
            best_lo = lo;
        }
    }
    if best_span < gap_m + min_piece_width_m * 2.2 {
        return vec![poly.to_vec()];
    }

    let ux = math::cos(best_angle);
    let uy = math::sin(best_angle);
    let split_frac = rng.range(0.42, 0.58);
    let mid = best_lo + best_span * split_frac;
    let half_gap = gap_m * 0.5;

    let left = clip_polygon_half_plane(poly, ux * (mid - half_gap), uy * (mid - half_gap), -ux, -uy);
    let right = clip_polygon_half_plane(poly, ux * (mid + half_gap), uy * (mid + half_gap), ux, uy);
    let is_piece_valid = |p: &[Pt]| -> bool {
        if p.len() < 3 {
            return false;
        }
        let area = polygon_stats(p).area;
        if area < min_piece_area_m2 {
            return false;
        }
        let perim = convex_poly_perimeter(p);
        perim > 0.0 && (2.0 * area) / perim >= min_piece_width_m * 0.65
    };
    if !is_piece_valid(&left) || !is_piece_valid(&right) {
        return vec![poly.to_vec()];
    }
    let mut out = bisect_convex_poly(&left, depth - 1.0, gap_m, rng, min_piece_area_m2, min_piece_width_m);
    out.extend(bisect_convex_poly(&right, depth - 1.0, gap_m, rng, min_piece_area_m2, min_piece_width_m));
    out
}

#[derive(Clone, Copy, Debug)]
pub struct VoronoiParcelSeed {
    pub x: f64,
    pub y: f64,
    /// 0 = inner edge, 1 = outer edge
    pub ring_frac: f64,
    pub is_guard: bool,
}

#[derive(Clone, Debug)]
pub struct OrganicVoronoiCell {
    pub seed: VoronoiParcelSeed,
    pub poly: Vec<Pt>,
}

/// Generates an organic, contiguous Voronoi tessellation from parcel + guard seeds using
/// `d3-delaunay`. Only non-guard cells are returned, guaranteed convex and CCW.
pub fn build_organic_voronoi_cells(seeds: &[VoronoiParcelSeed], bounds: [f64; 4]) -> Vec<OrganicVoronoiCell> {
    if seeds.len() < 4 {
        return Vec::new();
    }
    let mut coords = vec![0.0f64; seeds.len() * 2];
    for (i, s) in seeds.iter().enumerate() {
        coords[i * 2] = s.x;
        coords[i * 2 + 1] = s.y;
    }
    let delaunay = Delaunay::new(coords);
    let voronoi = delaunay.voronoi(bounds);
    let mut out: Vec<OrganicVoronoiCell> = Vec::new();
    for (i, seed) in seeds.iter().enumerate() {
        if seed.is_guard {
            continue;
        }
        let raw = match voronoi.cell_polygon(i) {
            Some(r) if r.len() >= 4 => r,
            _ => continue,
        };
        // cellPolygon closes the ring (last === first); strip duplicate closing point
        let mut pts: Vec<Pt> = Vec::with_capacity(raw.len());
        for p in &raw[..raw.len() - 1] {
            match pts.last() {
                None => pts.push([p[0], p[1]]),
                Some(last) => {
                    if math::hypot2(p[0] - last[0], p[1] - last[1]) > 0.5 {
                        pts.push([p[0], p[1]]);
                    }
                }
            }
        }
        if pts.len() >= 3 {
            out.push(OrganicVoronoiCell { seed: *seed, poly: ensure_winding(&pts, true) });
        }
    }
    out
}

#[derive(Clone, Copy, Debug)]
pub struct ParcelProduceInfo {
    pub label: &'static str,
    pub form: &'static str,
    pub good: TradeGood,
    pub is_trellis: Option<bool>,
}

#[derive(Clone, Copy, Debug, Default)]
pub struct ParcelProduceContext {
    pub is_inner: Option<bool>,
    pub near_river: Option<bool>,
    pub is_draft_paddock: Option<bool>,
}
