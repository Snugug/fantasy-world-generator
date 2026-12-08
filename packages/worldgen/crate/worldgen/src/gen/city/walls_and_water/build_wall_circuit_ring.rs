//! Port of packages/generator/src/city/walls-and-water/build-wall-circuit-ring.ts.
//!
//! INTERFACE SETTLED BY THE CITY LEAD: `WaterAreaMask` and `WallsAndWaterResult`.

use crate::core::{ArchitecturalStyle, CityFortNode, CityWallSegment, CityWaterArea, CityWaterLine, Prng};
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

pub fn build_wall_circuit_ring(ctx: &CitySiteContext, profile: &CityStyleProfile, radius_scale: f64, rng: &mut Prng) -> Vec<Pt> {
    let center = ctx.center;
    let base_radius_m = ctx.base_radius_m;
    let primary_axis_rad = ctx.primary_axis_rad;
    let dry_envelope = &ctx.dry_envelope;
    let [cx, cy] = center;
    let r = base_radius_m * radius_scale;

    if profile.wall_shape == WallShape::Rect {
        return rect_poly(r * 1.82, r * 1.62, primary_axis_rad, cx, cy);
    }
    if profile.wall_shape == WallShape::Octagon {
        return regular_poly(8.0, r * 0.96, primary_axis_rad + PI / 8.0, cx, cy);
    }
    if profile.wall_shape == WallShape::ConcentricCircle {
        return regular_poly(20.0, r * 0.94, primary_axis_rad, cx, cy);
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
        return pts;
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
            return sampled;
        }
    }
    regular_poly(12.0, r * 0.92, primary_axis_rad, cx, cy)
}
