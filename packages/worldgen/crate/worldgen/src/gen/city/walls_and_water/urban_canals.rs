//! Connected hydraulic urban canals (`CityWaterKind::Canal`) satisfying strict water-to-water
//! or harbor-to-terminal-basin continuity, registered into building/landmark clearance.

use super::is_near_road_or_rail_corridor::WallsAndWaterIsNearRoadOrRailCorridor;
use crate::core::{
    encode_meter_polyline, ArchitecturalStyle, CityWaterKind, CityWaterLine, ManmadeWaterFeature,
};
use crate::gen::city::geom_helpers::{ensure_closed_unique_ring, rect_poly, Pt};
use crate::gen::city::site_context::CitySiteContext;

fn register_canal_clearance_strip(
    part: &mut WallsAndWaterIsNearRoadOrRailCorridor<'_, '_>,
    pts: &[Pt],
    width_m: f64,
) {
    let hw = (width_m * 0.5 + 3.0).max(5.0);
    for w in pts.windows(2) {
        let a = w[0];
        let b = w[1];
        let dx = b[0] - a[0];
        let dy = b[1] - a[1];
        let l = crate::math::len2(dx, dy);
        if l < 2.0 {
            continue;
        }
        let nx = -dy / l * hw;
        let ny = dx / l * hw;
        let strip = vec![
            [a[0] - nx, a[1] - ny],
            [b[0] - nx, b[1] - ny],
            [b[0] + nx, b[1] + ny],
            [a[0] + nx, a[1] + ny],
        ];
        if let Some(clean) = ensure_closed_unique_ring(&strip, 4.0) {
            part.water_area_rings.push(super::build_wall_circuit_ring::WaterAreaMask {
                ring: clean,
                hole: None,
            });
        }
    }
}

/// Finds the nearest point to `center` along any local river run (never grabbing a distant
/// clip-box boundary vertex!).
fn nearest_river_bank_anchor(ctx: &CitySiteContext, cx: f64, cy: f64, max_r: f64) -> Option<(Pt, Pt)> {
    let mut best: Option<(f64, Pt, Pt)> = None;
    for run in &ctx.local_river_runs {
        for (i, w) in run.pts.windows(2).enumerate() {
            let a = w[0];
            let b = w[1];
            let dx = b[0] - a[0];
            let dy = b[1] - a[1];
            let l2 = dx * dx + dy * dy;
            if l2 < 1.0 {
                continue;
            }
            let u = (((cx - a[0]) * dx + (cy - a[1]) * dy) / l2).clamp(0.0, 1.0);
            let px = a[0] + u * dx;
            let py = a[1] + u * dy;
            let d = crate::math::len2(px - cx, py - cy);
            if d > max_r {
                continue;
            }
            let l = l2.sqrt();
            let ux = dx / l;
            let uy = dy / l;
            let raw_hw = run.half_widths_m.get(i).copied().unwrap_or(run.half_width_m);
            // Commercial dock canals require real navigable river width (`>= 36 m`).
            if raw_hw * 2.0 < 36.0 {
                continue;
            }
            let hw = raw_hw;
            let mut nx = -uy;
            let mut ny = ux;
            if (cx - px) * nx + (cy - py) * ny < 0.0 {
                nx = -nx;
                ny = -ny;
            }
            let bank = [px + nx * (hw + 2.0), py + ny * (hw + 2.0)];
            if best.is_none_or(|(bd, _, _)| d < bd) {
                best = Some((d, bank, [nx, ny]));
            }
        }
    }
    best.map(|(_, bank, inward)| (bank, inward))
}

/// Anchor on the nearest real waterfront (harbor shore or nearest urban river bank): the
/// anchor point and the direction inland from it.
fn canal_waterfront_anchor(ctx: &CitySiteContext, cx: f64, cy: f64, base_r: f64) -> Option<(Pt, Pt)> {
    if let Some(ref hw) = ctx.harbor_waterfront {
        let wn = hw.water_normal;
        Some((hw.anchor_point, [-wn[0], -wn[1]]))
    } else {
        nearest_river_bank_anchor(ctx, cx, cy, base_r * 0.95)
    }
}

/// Whether a dock basin at `p_basin` is a clean dry site clear of plaza, roads, and rail, with
/// a dry way to it from `anchor`.
fn basin_site_clear(part: &WallsAndWaterIsNearRoadOrRailCorridor<'_, '_>, ctx: &CitySiteContext, anchor: Pt, p_basin: Pt, min_center_clear: f64) -> bool {
    let (cx, cy) = (part.cx, part.cy);
    // Keep strictly outside the inner ring & central civic plaza.
    if crate::math::len2(p_basin[0] - cx, p_basin[1] - cy) < min_center_clear {
        return false;
    }
    if !ctx.is_dry(p_basin[0], p_basin[1], 24.0) || !ctx.is_inside_envelope(p_basin[0], p_basin[1]) {
        return false;
    }
    if part.is_near_road_or_rail_corridor(p_basin[0], p_basin[1], 26.0) {
        return false;
    }
    // Verify interior canal path stays on dry land outside ocean/lakes.
    let mut path_ok = true;
    for s in 1..6 {
        let t = s as f64 / 6.0;
        let px = anchor[0] + (p_basin[0] - anchor[0]) * t;
        let py = anchor[1] + (p_basin[1] - anchor[1]) * t;
        if ctx.is_in_ocean_or_lake(px, py)
            || !ctx.is_on_allowed_bank(px, py)
            || part.is_near_road_or_rail_corridor(px, py, 12.0)
        {
            path_ok = false;
            break;
        }
    }
    path_ok && !part.is_near_road_or_rail_corridor(p_basin[0], p_basin[1], 32.0)
}

/// Subtle mid-vertex bend so the canal reads as an engineered urban cut, terminating in a
/// stone-quayed inland dock basin (`CityWaterArea`) so BOTH endpoints touch real water!
fn emit_canal_to_basin(part: &mut WallsAndWaterIsNearRoadOrRailCorridor<'_, '_>, anchor: Pt, p_basin: Pt, ang: f64) {
    let ux = f64::cos(ang);
    let uy = f64::sin(ang);
    let mid: Pt = [
        (anchor[0] + p_basin[0]) * 0.5 - uy * 6.0,
        (anchor[1] + p_basin[1]) * 0.5 + ux * 6.0,
    ];
    let canal_pts = [anchor, mid, p_basin];
    let quay_ring = rect_poly(54.0, 36.0, ang, p_basin[0], p_basin[1]);
    let basin_ring = rect_poly(42.0, 24.0, ang, p_basin[0], p_basin[1]);
    part.push_water_area(CityWaterKind::Quay, &quay_ring, 10, Some(&basin_ring));
    part.push_water_area(CityWaterKind::Canal, &basin_ring, 10, None);
    part.water_lines.push(CityWaterLine {
        id: part.water_line_id,
        kind: CityWaterKind::Canal,
        coords: encode_meter_polyline(&canal_pts),
        width_meters: 10.0,
        min_zoom: 11,
    });
    part.water_line_id += 1;
    register_canal_clearance_strip(part, &canal_pts, 10.0);
}

/// Emits a connected hydraulic urban canal terminating in a real engineered inland dock basin
/// (`CityWaterKind::Canal` polygon + flanking `Quay` apron) on dry road-clear ground, eliminating
/// all 2-point dead-end canal stubs.
pub(crate) fn emit_connected_urban_canals(
    part: &mut WallsAndWaterIsNearRoadOrRailCorridor<'_, '_>,
    ctx: &CitySiteContext,
) {
    if !part.water_features.contains(&ManmadeWaterFeature::Canal)
        || part.style == ArchitecturalStyle::CentralMexican
        || part.style == ArchitecturalStyle::NagaAmphibious
    {
        return;
    }

    let (cx, cy) = (part.cx, part.cy);
    let base_r = part.base_radius_m;

    // Anchor on the nearest real waterfront (harbor shore or nearest urban river bank).
    let Some((anchor, base_inward)) = canal_waterfront_anchor(ctx, cx, cy, base_r) else { return };

    let canal_len = f64::min(210.0, f64::max(95.0, base_r * 0.30));
    let inner_ring_r = f64::max(60.0, f64::min(base_r * 0.23, 260.0));
    let min_center_clear = inner_ring_r + 65.0;
    let base_ang = f64::atan2(base_inward[1], base_inward[0]);

    // Try candidate inland headings to find a clean dry basin site clear of plaza, roads, and rail.
    for delta_a in [0.0, 0.28, -0.28, 0.55, -0.55] {
        let ang = base_ang + delta_a;
        let ux = f64::cos(ang);
        let uy = f64::sin(ang);
        let p_basin: Pt = [anchor[0] + ux * canal_len, anchor[1] + uy * canal_len];
        if !basin_site_clear(part, ctx, anchor, p_basin, min_center_clear) {
            continue;
        }
        emit_canal_to_basin(part, anchor, p_basin, ang);
        return;
    }
}
