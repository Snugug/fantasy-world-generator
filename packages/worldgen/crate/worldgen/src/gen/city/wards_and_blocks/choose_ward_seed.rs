//! Ward seed placement, Voronoi half-plane clipping, central plaza geometry, and extramural sprawl rules.

use crate::core::{
    dequantize_city_meters, encode_meter_ring, CityGroundArea, CityWardPolygon, Prng, SettlementScaleBand, WallTopology,
    Ward,
};
use crate::gen::architectural_styles::WardPlacementRule;
use crate::gen::city::geom_helpers::{
    ellipse_poly, ensure_closed_unique_ring, rect_poly, regular_poly, trapezoid_poly, Pt,
};
use crate::gen::city::site_context::CitySiteContext;
use crate::gen::city::style_profiles::{CityStyleProfile, PlazaShape};
use crate::gen::city::walls_and_water::build_wall_circuit_ring::{always_unwalled_styles_has, WallsAndWaterResult};
use std::f64::consts::PI;

#[derive(Clone, Debug, PartialEq)]
pub struct WardPartitionResult {
    pub wards: Vec<CityWardPolygon>,
    /// Each ward's ring in metres, parallel to `wards`.
    pub ward_rings: Vec<Vec<Pt>>,
    pub ground_areas: Vec<CityGroundArea>,
    pub plaza_center: Pt,
    pub plaza_radius_m: f64,
    pub plaza_ring: Vec<Pt>,
}

/// Clips convex/star polygon `poly` against half-plane (p - mid) . n <= 0 (keeps closer to `seedA` than `seedB`).
pub fn clip_polygon_by_bisector(poly: &[Pt], seed_a: Pt, seed_b: Pt) -> Vec<Pt> {
    let mx = (seed_a[0] + seed_b[0]) * 0.5;
    let my = (seed_a[1] + seed_b[1]) * 0.5;
    let nx = seed_b[0] - seed_a[0];
    let ny = seed_b[1] - seed_a[1];
    if crate::math::len2(nx, ny) < 1e-4 {
        return poly.to_vec();
    }

    let is_inside = |p: &Pt| -> bool { (p[0] - mx) * nx + (p[1] - my) * ny <= 0.0 };
    let mut out: Vec<Pt> = Vec::with_capacity(poly.len() + 2);
    let count = poly.len();
    for i in 0..count {
        let a = poly[i];
        let b = poly[(i + 1) % count];
        let a_in = is_inside(&a);
        let b_in = is_inside(&b);
        if a_in && b_in {
            out.push([b[0], b[1]]);
        } else if a_in && !b_in {
            let da = (a[0] - mx) * nx + (a[1] - my) * ny;
            let db = (b[0] - mx) * nx + (b[1] - my) * ny;
            let t = if (da - db).abs() > 1e-9 { da / (da - db) } else { 0.5 };
            out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
        } else if !a_in && b_in {
            let da = (a[0] - mx) * nx + (a[1] - my) * ny;
            let db = (b[0] - mx) * nx + (b[1] - my) * ny;
            let t = if (da - db).abs() > 1e-9 { da / (da - db) } else { 0.5 };
            out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
            out.push([b[0], b[1]]);
        }
    }
    out
}

pub fn find_matching_ward_rule<'r>(ward: &Ward, rules: &'r [WardPlacementRule]) -> Option<&'r WardPlacementRule> {
    rules.iter().find(|r| r.land_use == ward.land_use)
}

pub fn choose_ward_seed(
    ward: &Ward,
    idx: usize,
    total: usize,
    ctx: &CitySiteContext,
    rule: Option<&WardPlacementRule>,
    rng: &mut Prng,
) -> Pt {
    if total == 1 {
        return [ctx.center[0], ctx.center[1]];
    }

    let center_bias = match rule {
        Some(r) => r.center_bias,
        None => {
            if ward.enclosure_rank >= 2 {
                0.6
            } else if ward.enclosure_rank == 0 {
                -0.4
            } else {
                0.1
            }
        }
    };
    let is_outer_sprawl = ward.name == "Outer Sprawl" && ward.enclosure_rank == 0;
    let is_walled = ctx.scale_band != SettlementScaleBand::Village
        && ctx.settlement.physical_form.wall_topology != WallTopology::Unwalled
        && !always_unwalled_styles_has(ctx.palimpsest.wall_style());
    let r_norm = if is_outer_sprawl && is_walled {
        0.94
    } else {
        crate::math::clamp_nan_hi(0.45 - center_bias * 0.3, 0.12, 0.76)
    };
    let r = ctx.base_radius_m * r_norm;

    let mut angle = ctx.primary_axis_rad + (idx as f64 / total as f64) * PI * 2.0 + rng.range(-0.22, 0.22);
    let water_bias = rule.map(|r| r.water_bias).unwrap_or(0.0);
    let elevation_bias = rule.map(|r| r.elevation_bias).unwrap_or(0.0);
    let route_approach_bias = rule.map(|r| r.route_approach_bias).unwrap_or(0.0);
    if let (true, Some(water_bearing_rad)) = (water_bias > 0.35, ctx.water_bearing_rad) {
        angle = water_bearing_rad + rng.range(-0.35, 0.35);
    } else if elevation_bias > 0.35 {
        angle = ctx.uphill_angle_rad + rng.range(-0.35, 0.35);
    } else if elevation_bias < -0.35 {
        angle = ctx.uphill_angle_rad + PI + rng.range(-0.35, 0.35);
    } else if route_approach_bias > 0.35 && !ctx.land_bearings.is_empty() {
        angle = ctx.land_bearings[idx % ctx.land_bearings.len()] + rng.range(-0.25, 0.25);
    }

    let sx = ctx.center[0] + f64::cos(angle) * r;
    let sy = ctx.center[1] + f64::sin(angle) * r;
    if ctx.is_in_water(sx, sy, 0.0) {
        return seed_out_of_water(ctx, [sx, sy], angle, r, is_outer_sprawl && is_walled);
    }
    [sx, sy]
}

/// Moves a seed that fell in water: an extramural one around the wall at the same radius to dry
/// ground on the allowed bank, any other toward the center. Stays put when nothing better is found.
fn seed_out_of_water(ctx: &CitySiteContext, seed: Pt, angle: f64, r: f64, extramural: bool) -> Pt {
    let [mut sx, mut sy] = seed;
    if extramural {
        // Search dry extramural bearings strictly outside the wall radius first.
        for &da in &[0.35, -0.35, 0.75, -0.75, 1.25, -1.25, 1.85, -1.85, 2.5, -2.5, PI] {
            let tx = ctx.center[0] + f64::cos(angle + da) * r;
            let ty = ctx.center[1] + f64::sin(angle + da) * r;
            if ctx.is_dry(tx, ty, 10.0) && ctx.is_on_allowed_bank(tx, ty) {
                sx = tx;
                sy = ty;
                break;
            }
        }
    } else {
        for frac in [0.55, 0.3, 0.1] {
            let tx = ctx.center[0] + (sx - ctx.center[0]) * frac;
            let ty = ctx.center[1] + (sy - ctx.center[1]) * frac;
            if !ctx.is_in_water(tx, ty, 0.0) {
                sx = tx;
                sy = ty;
                break;
            }
        }
    }
    [sx, sy]
}

/// Ensures zero `"Outer Sprawl"` wards ever have centroids inside realized city walls: relocates
/// their centroid/polygon strictly outside the realized outer wall circuit on dry extramural land,
/// or reclassifies an enclosed island ward cleanly as `"Lower Ward"` when no dry extramural land
/// exists outside the wall.
pub fn enforce_outer_sprawl_outside_walls(
    ctx: &CitySiteContext,
    walls_water: &WallsAndWaterResult,
    ward_part: &mut WardPartitionResult,
) {
    if walls_water.walls.is_empty() || walls_water.wall_radii.is_empty() {
        return;
    }
    let [cx, cy] = ctx.center;
    let mut outer_wall_r = walls_water.wall_radii.iter().copied().fold(0.0_f64, f64::max);
    for wall in &walls_water.walls {
        if wall.enclosure_rank != 1 {
            continue;
        }
        let n_pts = wall.coords.len() >> 1;
        for i in 0..n_pts {
            let wx = dequantize_city_meters(wall.coords[i * 2] as f64);
            let wy = dequantize_city_meters(wall.coords[i * 2 + 1] as f64);
            outer_wall_r = outer_wall_r.max(crate::math::len2(wx - cx, wy - cy));
        }
    }
    if outer_wall_r <= 0.0 {
        return;
    }
    for (w, ward_ring) in ward_part.wards.iter_mut().zip(&mut ward_part.ward_rings) {
        if w.name != "Outer Sprawl" {
            continue;
        }
        let d = crate::math::len2(w.centroid[0] - cx, w.centroid[1] - cy);
        if d > outer_wall_r + 12.0 {
            continue;
        }
        let base_ang = if d > 2.0 {
            f64::atan2(w.centroid[1] - cy, w.centroid[0] - cx)
        } else {
            ctx.primary_axis_rad + PI
        };
        let target_r = outer_wall_r + f64::max(55.0, ctx.base_radius_m * 0.14);
        let mut relocated = None;
        for &da in &[0.0_f64, 0.32, -0.32, 0.68, -0.68, 1.15, -1.15, 1.70, -1.70, 2.30, -2.30, PI] {
            let a = base_ang + da;
            let px = cx + a.cos() * target_r;
            let py = cy + a.sin() * target_r;
            if ctx.is_dry(px, py, 14.0) && ctx.is_on_allowed_bank(px, py) {
                relocated = Some([px, py]);
                break;
            }
        }
        if let Some(new_c) = relocated {
            let patch_r = f64::max(45.0, ctx.base_radius_m * 0.16);
            let poly = regular_poly(10.0, patch_r, base_ang, new_c[0], new_c[1]);
            w.centroid = new_c;
            w.ring = encode_meter_ring(&poly);
            *ward_ring = poly;
        } else {
            w.name = "Lower Ward".to_string();
        }
    }
}

/// Geometry and radius of the central city plaza.
pub struct PlazaRing {
    pub ring: Vec<Pt>,
    pub radius_m: f64,
}

pub fn build_plaza_ring(ctx: &CitySiteContext, profile: &CityStyleProfile, center: Pt) -> PlazaRing {
    let scale_factor = match ctx.scale_band {
        SettlementScaleBand::Metropolis => 0.09,
        SettlementScaleBand::City => 0.11,
        SettlementScaleBand::Town => 0.13,
        _ => 0.16,
    };
    let r = crate::math::clamp_nan_hi(ctx.base_radius_m * scale_factor, 16.0, 84.0);
    let ang = ctx.primary_axis_rad;
    let raw: Vec<Pt> = match profile.plaza_shape {
        PlazaShape::Square => rect_poly(r * 1.85, r * 1.85, ang, center[0], center[1]),
        PlazaShape::Rect => rect_poly(r * 2.1, r * 1.45, ang, center[0], center[1]),
        PlazaShape::Trapezoid => trapezoid_poly(r * 2.1, r * 1.35, r * 1.65, ang, center[0], center[1]),
        PlazaShape::Octagon => regular_poly(8.0, r * 1.05, ang + PI / 8.0, center[0], center[1]),
        PlazaShape::Oval => ellipse_poly(r * 1.25, r * 0.88, 16.0, ang, center[0], center[1]),
        PlazaShape::Circle => regular_poly(16.0, r, ang, center[0], center[1]),
    };
    PlazaRing {
        ring: ensure_closed_unique_ring(&raw, 20.0).unwrap_or_else(|| regular_poly(8.0, r, ang, center[0], center[1])),
        radius_m: r,
    }
}
