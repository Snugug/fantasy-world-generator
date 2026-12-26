//! Riverbank lotus water-gardens (for Naga Amphibious cities) and aqueducts with terminal cisterns.

use super::generate_walls_and_water::WallsAndWaterArgs;
use super::fortification_state::WallsAndWaterState;
use crate::core::{encode_meter_polyline, ArchitecturalStyle, CityWaterKind, CityWaterLine, ManmadeWaterFeature};
use crate::gen::city::geom_helpers::{regular_poly, Pt};
use crate::gen::city::site_context::get_world_water_index::LocalRiverRun;
use crate::gen::city::site_context::CitySiteContext;

/// The point on a river run nearest the city centre and the run's direction there.
struct RiverReach {
    pt: Pt,
    ux: f64,
    uy: f64,
}

/// Find the point on the real river run closest to city center
fn reach_nearest_center(riv: &LocalRiverRun, cx: f64, cy: f64) -> RiverReach {
    let mut best_pt: Pt = riv.pts[0];
    let mut best_ux = 1.0;
    let mut best_uy = 0.0;
    let mut best_dist_sq = f64::INFINITY;
    for i in 0..riv.pts.len() - 1 {
        let a = riv.pts[i];
        let b = riv.pts[i + 1];
        let rdx = b[0] - a[0];
        let rdy = b[1] - a[1];
        let l2 = rdx * rdx + rdy * rdy;
        if l2 < 1e-4 {
            continue;
        }
        let u = crate::math::clamp_nan_hi(((cx - a[0]) * rdx + (cy - a[1]) * rdy) / l2, 0.0, 1.0);
        let px = a[0] + u * rdx;
        let py = a[1] + u * rdy;
        let d_sq = (px - cx) * (px - cx) + (py - cy) * (py - cy);
        if d_sq < best_dist_sq {
            best_dist_sq = d_sq;
            best_pt = [px, py];
            let rl = l2.sqrt();
            best_ux = rdx / rl;
            best_uy = rdy / rl;
        }
    }
    RiverReach { pt: best_pt, ux: best_ux, uy: best_uy }
}

/// One stepped lotus basin on each bank of the river, at the first of three spots along it
/// that is dry, inside the city and clear of roads and rail, each fed by a short canal.
fn emit_riverbank_lotus_basins(part: &mut WallsAndWaterState, ctx: &CitySiteContext, riv: &LocalRiverRun) {
    let (cx, cy, base_radius_m) = (part.cx, part.cy, part.base_radius_m);
    let RiverReach { pt: best_pt, ux: best_ux, uy: best_uy } = reach_nearest_center(riv, cx, cy);
    let nx = -best_uy;
    let ny = best_ux;
    let bank_off = riv.half_width_m + 48.0;
    let basin_r = crate::math::clamp_nan_hi(base_radius_m * 0.048, 24.0, 48.0);
    for side in [-1.0, 1.0] {
        for extra_along in [75.0, 145.0, -135.0] {
            let bx = best_pt[0] + nx * (bank_off + 14.0) * side + best_ux * (side * extra_along);
            let by = best_pt[1] + ny * (bank_off + 14.0) * side + best_uy * (side * extra_along);
            let d_center = crate::math::len2(bx - cx, by - cy);
            if d_center > 105.0
                && d_center < base_radius_m * 0.62
                && ctx.is_dry(bx, by, basin_r + 6.0)
                && !part.is_near_road_or_rail_corridor(bx, by, basin_r + 14.0)
                && ctx.is_inside_envelope(bx, by)
            {
                part.push_water_area(
                    CityWaterKind::TidalPool,
                    &regular_poly(8.0, basin_r, f64::atan2(best_uy, best_ux), bx, by),
                    10,
                    None,
                );
                let c_start: Pt = [bx - nx * (bank_off * 0.85) * side, by - ny * (bank_off * 0.85) * side];
                if !ctx.is_in_ocean_or_lake(c_start[0], c_start[1]) && !ctx.is_in_ocean_or_lake(bx, by) {
                    part.water_lines.push(CityWaterLine {
                        id: part.water_line_id,
                        kind: CityWaterKind::Canal,
                        coords: encode_meter_polyline(&[c_start, [bx, by]]),
                        width_meters: 8.0,
                        min_zoom: 11,
                    });
                    part.water_line_id += 1;
                }
                break;
            }
        }
    }
}

/// A single tidal pool toward the water when no other water area was laid.
fn emit_fallback_tidal_pool(part: &mut WallsAndWaterState, ctx: &CitySiteContext) {
    let (cx, cy, base_radius_m, primary_axis_rad) = (part.cx, part.cy, part.base_radius_m, part.primary_axis_rad);
    let pool_ang = ctx.water_bearing_rad.unwrap_or(primary_axis_rad + 0.6);
    let px = cx + f64::cos(pool_ang) * f64::min(200.0, base_radius_m * 0.30);
    let py = cy + f64::sin(pool_ang) * f64::min(200.0, base_radius_m * 0.30);
    if ctx.is_dry(px, py, 24.0) {
        part.push_water_area(
            CityWaterKind::TidalPool,
            &regular_poly(8.0, crate::math::clamp_nan_hi(base_radius_m * 0.06, 26.0, 52.0), pool_ang, px, py),
            10,
            None,
        );
    }
}

/// Aqueduct line when site has aqueduct water feature (terminates cleanly in a stone cistern basin)
fn emit_aqueduct(part: &mut WallsAndWaterState, ctx: &CitySiteContext) {
    let (cx, cy, base_radius_m) = (part.cx, part.cy, part.base_radius_m);
    let aq_ang = ctx.uphill_angle_rad;
    let inner_pt = [
        cx + f64::cos(aq_ang) * f64::max(95.0, base_radius_m * 0.22),
        cy + f64::sin(aq_ang) * f64::max(95.0, base_radius_m * 0.22),
    ];
    let outer_pt = [
        cx + f64::cos(aq_ang) * base_radius_m * 0.70,
        cy + f64::sin(aq_ang) * base_radius_m * 0.70,
    ];
    if ctx.is_dry(inner_pt[0], inner_pt[1], 14.0) {
        let cistern = regular_poly(8.0, 14.0, aq_ang, inner_pt[0], inner_pt[1]);
        part.push_water_area(CityWaterKind::Pond, &cistern, 11, None);
        part.water_lines.push(CityWaterLine {
            id: part.water_line_id,
            kind: CityWaterKind::Aqueduct,
            coords: encode_meter_polyline(&[inner_pt, outer_pt]),
            width_meters: 4.5,
            min_zoom: 12,
        });
        part.water_line_id += 1;
    }
}

/// Emits Naga Amphibious riverbank lotus water-gardens and site aqueducts with terminal cisterns.
pub(super) fn emit_water_gardens_and_aqueduct(args: &mut WallsAndWaterArgs, part: &mut WallsAndWaterState) {
    let ctx = args.ctx;
    // Naga Amphibious: integrated stepped lotus water-gardens strictly on dry riverbanks inside the city core
    if part.style == ArchitecturalStyle::NagaAmphibious {
        if let Some(riv) = ctx.local_river_runs.first().filter(|r| r.pts.len() >= 2) {
            emit_riverbank_lotus_basins(part, ctx, riv);
        }
        if part.water_areas.is_empty() {
            emit_fallback_tidal_pool(part, ctx);
        }
    }
    if part.water_features.contains(&ManmadeWaterFeature::Aqueduct) {
        emit_aqueduct(part, ctx);
    }
}
