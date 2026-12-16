//! Port of packages/generator/src/city/walls-and-water/build-wall-circuit-ring.ts.
//!
//! INTERFACE SETTLED BY THE CITY LEAD: `WaterAreaMask` and `WallsAndWaterResult`.

use crate::core::{
    ArchitecturalStyle, CityFortNode, CityWallSegment, CityWaterArea, CityWaterLine, Prng,
};
use crate::gen::city::geom_helpers::{inset_poly, rect_poly, regular_poly, Pt};
use crate::gen::city::site_context::CitySiteContext;
use crate::gen::city::style_profiles::{CityStyleProfile, WallShape};
use fmg_js::math;
use std::f64::consts::PI;

#[derive(Clone, Debug, PartialEq)]
pub struct WaterAreaMask {
    pub ring: Vec<Pt>,
    pub hole: Option<Vec<Pt>>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct WallsAndWaterResult {
    pub walls: Vec<CityWallSegment>,
    pub fort_nodes: Vec<CityFortNode>,
    pub water_areas: Vec<CityWaterArea>,
    pub water_lines: Vec<CityWaterLine>,
    pub wall_radii: Vec<f64>,
    pub water_area_rings: Vec<WaterAreaMask>,
}

/// `ALWAYS_UNWALLED_STYLES.has(style)`.
pub fn always_unwalled_styles_has(style: ArchitecturalStyle) -> bool {
    matches!(
        style,
        ArchitecturalStyle::Maya
            | ArchitecturalStyle::Polynesian
            | ArchitecturalStyle::HillsideBurrow
            | ArchitecturalStyle::SylvanCanopy
            | ArchitecturalStyle::NagaAmphibious
    )
}

fn subdivide_ring_edges(ring: &[Pt], segs_per_edge: usize) -> Vec<Pt> {
    let n = ring.len();
    if n < 3 || segs_per_edge <= 1 {
        return ring.to_vec();
    }
    let mut out = Vec::with_capacity(n * segs_per_edge);
    for i in 0..n {
        let a = ring[i];
        let b = ring[(i + 1) % n];
        for s in 0..segs_per_edge {
            let t = s as f64 / segs_per_edge as f64;
            out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
        }
    }
    out
}

/// Pulls wall ring vertices that fall into ocean/lake/river water or onto a forbidden bank cleanly
/// radially inward toward `ctx.center` onto dry `is_on_allowed_bank` land so walled peninsula and
/// coastal capitals (`Valentia` class) ALWAYS realize continuous landward wall circuits!
fn clamp_wall_ring_to_dry_bank(ctx: &CitySiteContext, pts: Vec<Pt>) -> Vec<Pt> {
    if ctx.all_dry && !ctx.is_single_bank_estuary() {
        return pts;
    }
    let [cx, cy] = ctx.center;
    let blocked = |x: f64, y: f64| -> bool {
        ctx.is_in_ocean_or_lake(x, y) || ctx.is_in_river(x, y, 10.0) || !ctx.is_on_allowed_bank(x, y)
    };
    pts.into_iter()
        .map(|[vx, vy]| {
            if !blocked(vx, vy) {
                return [vx, vy];
            }
            let mut lo = 0.06;
            let mut hi = 1.0;
            for _ in 0..10 {
                let mid = (lo + hi) * 0.5;
                let px = cx + (vx - cx) * mid;
                let py = cy + (vy - cy) * mid;
                if blocked(px, py) {
                    hi = mid;
                } else {
                    lo = mid;
                }
            }
            let pull = lo * 0.94;
            let cand = [cx + (vx - cx) * pull, cy + (vy - cy) * pull];
            if !blocked(cand[0], cand[1]) {
                cand
            } else {
                [cx + (vx - cx) * lo, cy + (vy - cy) * lo]
            }
        })
        .collect()
}

pub fn build_wall_circuit_ring(ctx: &CitySiteContext, profile: &CityStyleProfile, radius_scale: f64, rng: &mut Prng) -> Vec<Pt> {
    let center = ctx.center;
    let base_radius_m = ctx.base_radius_m;
    let primary_axis_rad = ctx.primary_axis_rad;
    let dry_envelope = &ctx.dry_envelope;
    let [cx, cy] = center;
    let r = base_radius_m * radius_scale;

    if profile.wall_shape == WallShape::Rect {
        // Place outer rectangular walls cleanly outside the `EastAsian` / `CardinalWardGrid`
        // perimeter boulevard (`0.72 * base_r` x `0.64 * base_r`) so road clearance never erases them!
        let (w, h) = if radius_scale >= 0.70 {
            let hw = fmg_js::max(r * 0.94, base_radius_m * 0.72 + 26.0);
            let hh = fmg_js::max(r * 0.84, base_radius_m * 0.64 + 26.0);
            (hw * 2.0, hh * 2.0)
        } else {
            (r * 1.82, r * 1.62)
        };
        let base = rect_poly(w, h, primary_axis_rad, cx, cy);
        let ring = if ctx.all_dry && !ctx.is_single_bank_estuary() { base } else { subdivide_ring_edges(&base, 4) };
        return clamp_wall_ring_to_dry_bank(ctx, ring);
    }
    if profile.wall_shape == WallShape::Octagon {
        let base = regular_poly(8.0, r * 0.96, primary_axis_rad + PI / 8.0, cx, cy);
        let ring = if ctx.all_dry && !ctx.is_single_bank_estuary() { base } else { subdivide_ring_edges(&base, 2) };
        return clamp_wall_ring_to_dry_bank(ctx, ring);
    }
    if profile.wall_shape == WallShape::ConcentricCircle {
        let ring = regular_poly(20.0, r * 0.94, primary_axis_rad, cx, cy);
        return clamp_wall_ring_to_dry_bank(ctx, ring);
    }
    if profile.wall_shape == WallShape::Semicircle {
        // Trelleborg semicircular earthwork facing landward from the waterfront
        let shore_ang = ctx.water_bearing_rad.unwrap_or(primary_axis_rad - PI * 0.5);
        let mut pts: Vec<Pt> = Vec::with_capacity(15);
        let steps = 14;
        for i in 0..=steps {
            let a = shore_ang + PI * 0.45 + (i as f64 / steps as f64) * PI * 1.1;
            pts.push([cx + math::cos(a) * r * 0.92, cy + math::sin(a) * r * 0.92]);
        }
        return clamp_wall_ring_to_dry_bank(ctx, pts);
    }

    // Organic / polygon circuit hugging dryEnvelope scaled inward cleanly
    if dry_envelope.len() >= 6 {
        let scaled = inset_poly(dry_envelope, radius_scale, Some(center));
        let mut sampled: Vec<Pt> = Vec::with_capacity(17);
        let stride = 1.max(scaled.len() / 16);
        let mut i = 0;
        while i < scaled.len() {
            let p = scaled[i];
            let dx = p[0] - cx;
            let dy = p[1] - cy;
            let jit = 1.0 + rng.range(-0.04, 0.04);
            sampled.push([cx + dx * jit, cy + dy * jit]);
            i += stride;
        }
        if sampled.len() >= 6 {
            return clamp_wall_ring_to_dry_bank(ctx, sampled);
        }
    }
    clamp_wall_ring_to_dry_bank(ctx, regular_poly(12.0, r * 0.92, primary_axis_rad, cx, cy))
}

