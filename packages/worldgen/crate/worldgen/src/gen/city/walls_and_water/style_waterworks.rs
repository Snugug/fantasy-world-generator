//! The waterworks a building style brings: chinampa canals, the baray, the stepwell and the
//! aguada, millpond or sap basin (the style half of push-water-area.ts).

use super::is_near_road_or_rail_corridor::WallsAndWaterIsNearRoadOrRailCorridor;
use super::urban_canals::emit_connected_urban_canals;
use crate::core::{ArchitecturalStyle, Biome, CityWaterKind, ManmadeWaterFeature, SettlementScaleBand, SettlementTerrainFeature};
use crate::gen::city::geom_helpers::{ensure_closed_unique_ring, rect_poly, regular_poly, rotate_translate};
use crate::gen::city::site_context::CitySiteContext;
use crate::gen::city::style_profiles::{CityStyleProfile, WaterworksFlavor};

/// Central Mexican chinampa canals strictly gated on wetland / canal site
fn emit_chinampa_canals(part: &mut WallsAndWaterIsNearRoadOrRailCorridor, ctx: &CitySiteContext) {
    let (cx, cy, base_radius_m, primary_axis_rad) = (part.cx, part.cy, part.base_radius_m, part.primary_axis_rad);
    let count = match part.scale_band {
        SettlementScaleBand::Village => 3,
        SettlementScaleBand::Town => 5,
        _ => 7,
    };
    let chinampa_angle = primary_axis_rad;
    for i in 0..count {
        let off = (i as f64 - (count - 1) as f64 * 0.5) * 32.0;
        let dist = base_radius_m * 0.58;
        let [px, py] = rotate_translate(&[[dist, off]], chinampa_angle, cx, cy)[0];
        let strip = ensure_closed_unique_ring(&rect_poly(85.0, 10.0, chinampa_angle, px, py), 10.0);
        if let Some(strip) = strip {
            if ctx.is_dry(px, py, 6.0) {
                part.push_water_area(CityWaterKind::Canal, &strip, 11, None);
            }
        }
    }
}

/// The city's canals: chinampa strips for a Central Mexican wetland or canal site, else the
/// connected urban canals.
pub(super) fn emit_canals(part: &mut WallsAndWaterIsNearRoadOrRailCorridor, ctx: &CitySiteContext) {
    let is_wetland_or_canal_site = part.biome == Biome::Wetland
        || part.terrain_features.contains(&SettlementTerrainFeature::Canals)
        || part.water_features.contains(&ManmadeWaterFeature::Canal);
    if part.style == ArchitecturalStyle::CentralMexican && is_wetland_or_canal_site {
        emit_chinampa_canals(part, ctx);
    } else {
        emit_connected_urban_canals(part, ctx);
    }
}

/// Southeast Asian rectilinear hydraulic Baray reservoir
pub(super) fn emit_baray(part: &mut WallsAndWaterIsNearRoadOrRailCorridor, ctx: &CitySiteContext) {
    let (cx, cy, base_radius_m, primary_axis_rad) = (part.cx, part.cy, part.base_radius_m, part.primary_axis_rad);
    if part.style == ArchitecturalStyle::SoutheastAsian && part.scale_band != SettlementScaleBand::Village {
        let baray_dist = base_radius_m * 0.58;
        let bx = cx + f64::cos(primary_axis_rad) * baray_dist;
        let by = cy + f64::sin(primary_axis_rad) * baray_dist;
        if ctx.is_dry(bx, by, 40.0) {
            let baray_poly = ensure_closed_unique_ring(
                &rect_poly(
                    f64::min(240.0, base_radius_m * 0.42),
                    f64::min(120.0, base_radius_m * 0.22),
                    primary_axis_rad,
                    bx,
                    by,
                ),
                40.0,
            );
            if let Some(baray_poly) = baray_poly {
                part.push_water_area(CityWaterKind::Baray, &baray_poly, 10, None);
            }
        }
    }
}

/// South Asian stepwell
pub(super) fn emit_stepwell(part: &mut WallsAndWaterIsNearRoadOrRailCorridor, ctx: &CitySiteContext) {
    let (cx, cy, base_radius_m, primary_axis_rad) = (part.cx, part.cy, part.base_radius_m, part.primary_axis_rad);
    if part.style == ArchitecturalStyle::SouthAsian
        && (part.scale_band != SettlementScaleBand::Village || part.water_features.contains(&ManmadeWaterFeature::Reservoir))
    {
        let sx = cx + f64::cos(primary_axis_rad + 0.9) * base_radius_m * 0.34;
        let sy = cy + f64::sin(primary_axis_rad + 0.9) * base_radius_m * 0.34;
        if ctx.is_dry(sx, sy, 20.0) {
            let sw = ensure_closed_unique_ring(&rect_poly(38.0, 28.0, primary_axis_rad, sx, sy), 15.0);
            if let Some(sw) = sw {
                part.push_water_area(CityWaterKind::Stepwell, &sw, 11, None);
            }
        }
    }
}

/// Maya karst aguada reservoir or Hillside Burrow millpond or Living Flora sap basin
pub(super) fn emit_karst_or_mill_pond(part: &mut WallsAndWaterIsNearRoadOrRailCorridor, ctx: &CitySiteContext, profile: &CityStyleProfile) {
    let (cx, cy, base_radius_m, primary_axis_rad, style) = (part.cx, part.cy, part.base_radius_m, part.primary_axis_rad, part.style);
    if style == ArchitecturalStyle::Maya
        || style == ArchitecturalStyle::LivingFlora
        || (style == ArchitecturalStyle::HillsideBurrow && profile.waterworks_flavor == WaterworksFlavor::Millpond)
    {
        let ax = cx + f64::cos(primary_axis_rad + 1.4) * base_radius_m * 0.38;
        let ay = cy + f64::sin(primary_axis_rad + 1.4) * base_radius_m * 0.38;
        if ctx.is_dry(ax, ay, 24.0) {
            part.push_water_area(
                CityWaterKind::Pond,
                &regular_poly(14.0, f64::max(18.0, base_radius_m * 0.06), 0.0, ax, ay),
                11,
                None,
            );
        }
    }
}
