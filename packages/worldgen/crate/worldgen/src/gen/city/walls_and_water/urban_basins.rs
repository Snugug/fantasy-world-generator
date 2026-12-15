//! Realizes `ManmadeWaterFeature::ArtificialLake` and style-appropriate `Reservoir` water basins
//! on dry parkland/palace wards, plus aqueduct terminal cistern basins.

use super::is_near_road_or_rail_corridor::WallsAndWaterIsNearRoadOrRailCorridor;
use crate::core::{
    ArchitecturalStyle, CityWaterKind, ManmadeWaterFeature, SettlementScaleBand,
};
use crate::gen::city::geom_helpers::{dist_point_to_segment_sq, ensure_closed_unique_ring, rect_poly, regular_poly, Pt};
use crate::gen::city::site_context::CitySiteContext;
use fmg_js::math;
use std::f64::consts::PI;

fn dist_to_wall_ring(px: f64, py: f64, ring: &[Pt]) -> f64 {
    if ring.len() < 2 {
        return f64::INFINITY;
    }
    let mut best_sq = f64::INFINITY;
    for i in 0..ring.len() {
        let a = ring[i];
        let b = ring[(i + 1) % ring.len()];
        let d2 = dist_point_to_segment_sq(px, py, a[0], a[1], b[0], b[1]);
        if d2 < best_sq {
            best_sq = d2;
        }
    }
    best_sq.sqrt()
}

fn find_dry_basin_site(
    part: &WallsAndWaterIsNearRoadOrRailCorridor<'_, '_>,
    ctx: &CitySiteContext,
    radius_m: f64,
    dist_fracs: &[f64],
    base_angle: f64,
) -> Option<Pt> {
    let (cx, cy) = (part.cx, part.cy);
    let base_r = part.base_radius_m;
    // Keep strictly clear of both `outer_wall_ring` and its flanking outer moat (`~32 m` band) + 20 m buffer!
    let wall_moat_clear = radius_m * 1.22 + 46.0;
    for &frac in dist_fracs {
        let d = fmg_js::max(radius_m + 65.0, base_r * frac);
        for k in 0..16 {
            let ang = base_angle + (k as f64) * (PI / 8.0);
            let px = cx + math::cos(ang) * d;
            let py = cy + math::sin(ang) * d;
            if !ctx.is_dry(px, py, radius_m + 12.0) {
                continue;
            }
            if dist_to_wall_ring(px, py, &part.outer_wall_ring) < wall_moat_clear {
                continue;
            }
            if part.is_near_road_or_rail_corridor(px, py, radius_m + 10.0) {
                continue;
            }
            // Verify 8 perimeter points stay strictly dry & on allowed bank.
            let mut perim_ok = true;
            for j in 0..8 {
                let pa = (j as f64) * std::f64::consts::TAU / 8.0;
                let vx = px + pa.cos() * (radius_m * 1.18);
                let vy = py + pa.sin() * (radius_m * 1.18);
                if !ctx.is_dry(vx, vy, 4.0) || dist_to_wall_ring(vx, vy, &part.outer_wall_ring) < 38.0 {
                    perim_ok = false;
                    break;
                }
            }
            if perim_ok {
                return Some([px, py]);
            }
        }
    }
    None
}

/// Emits `ManmadeWaterFeature::ArtificialLake` (formal/organic royal pleasure lake with optional
/// central pavilion island) and `ManmadeWaterFeature::Reservoir` basins on dry urban parkland.
pub(crate) fn emit_urban_basins(
    part: &mut WallsAndWaterIsNearRoadOrRailCorridor<'_, '_>,
    ctx: &CitySiteContext,
) {
    let base_r = part.base_radius_m;
    let style = part.style;
    let axis = part.primary_axis_rad;

    if part.water_features.contains(&ManmadeWaterFeature::ArtificialLake) {
        let lake_r = fmg_js::min(96.0, fmg_js::max(38.0, base_r * 0.115));
        if let Some([lx, ly]) = find_dry_basin_site(part, ctx, lake_r, &[0.44, 0.56, 0.34, 1.18, 1.32], axis + 0.55) {
            let is_formal = matches!(
                style,
                ArchitecturalStyle::EastAsian
                    | ArchitecturalStyle::SoutheastAsian
                    | ArchitecturalStyle::IslamicPersianate
                    | ArchitecturalStyle::GrecoRoman
            );
            let outer_raw = if is_formal {
                rect_poly(lake_r * 2.15, lake_r * 1.45, axis, lx, ly)
            } else {
                // Organic sculpted pleasure-lake contour (18 vertices with gentle radial modulation).
                let mut pts = Vec::with_capacity(18);
                for i in 0..18 {
                    let a = axis + (i as f64 / 18.0) * std::f64::consts::TAU;
                    let mod_r = lake_r * (1.0 + 0.16 * math::sin(a * 2.0 + 0.4) + 0.09 * math::cos(a * 3.0));
                    pts.push([lx + math::cos(a) * mod_r, ly + math::sin(a) * mod_r]);
                }
                pts
            };
            let island_hole = if is_formal && lake_r >= 46.0 {
                let isl = regular_poly(8.0, lake_r * 0.30, axis, lx, ly);
                ensure_closed_unique_ring(&isl, 6.0)
            } else {
                None
            };
            part.push_water_area(CityWaterKind::Pond, &outer_raw, 9, island_hole.as_deref());
        }
    }

    if part.water_features.contains(&ManmadeWaterFeature::Reservoir)
        && style != ArchitecturalStyle::SouthAsian
        && style != ArchitecturalStyle::SoutheastAsian
        && part.scale_band != SettlementScaleBand::Village
    {
        let res_r = fmg_js::min(52.0, fmg_js::max(24.0, base_r * 0.068));
        if let Some([rx, ry]) = find_dry_basin_site(part, ctx, res_r, &[0.44, 0.58, 0.70], ctx.uphill_angle_rad) {
            let basin = rect_poly(res_r * 1.9, res_r * 1.4, axis, rx, ry);
            let curb = rect_poly(res_r * 1.9 + 10.0, res_r * 1.4 + 10.0, axis, rx, ry);
            part.push_water_area(CityWaterKind::Quay, &curb, 10, Some(&basin));
            part.push_water_area(CityWaterKind::Pond, &basin, 10, None);
        }
    }
}
