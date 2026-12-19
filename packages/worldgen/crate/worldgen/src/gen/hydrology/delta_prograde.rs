//! Genuine terrain-integrated coastal delta progradation (Nile arcuate & Mississippi lobate fans).
//! Promotes shallow continental-shelf ocean cells seaward of major sediment-rich river mouths into
//! low-lying alluvial delta land BEFORE landmass extraction, biomes, and polities so protruding
//! delta plains have genuine coastlines, fertile wetland/alluvial terrain, and polity ownership.

use super::cell_runoff::HydrologyCellRunoff;
use super::delta_shelf_fan::ShelfFan;
use super::major_basins::HydrologyMajorBasins;
use super::ria_morphology::{coastal_relief_near, offshore_shelf_depth_near};
use super::terrain_surface::HydroSurface;
use crate::core::{RiverMouthKind, WorldState};
use crate::gen::spline::Point2D;

/// Computes strictly dry-land coastal-plain slope over the final ~1.5 cell spacings upstream of mouth.
pub fn dry_coastal_slope(surf: &HydroSurface<'_>, pts: &[Point2D]) -> (f64, f64) {
    let n = pts.len();
    if n < 3 {
        return (0.005, 0.0);
    }
    let mut mouth_dry = n - 1;
    while mouth_dry > 1 && surf.sample_elev(pts[mouth_dry][0], pts[mouth_dry][1]) < 0.0 {
        mouth_dry -= 1;
    }
    let h_mouth = surf.sample_elev(pts[mouth_dry][0], pts[mouth_dry][1]).max(0.0);
    let target_dist = (surf.avg_cell_spacing_m * 1.4).max(8000.0);
    let mut acc = 0.0;
    let mut up = mouth_dry;
    while up > 0 && acc < target_dist {
        acc += surf.dist_m(pts[up], pts[up - 1]);
        up -= 1;
    }
    let h_up = surf.sample_elev(pts[up][0], pts[up][1]).max(h_mouth);
    let slope = ((h_up - h_mouth) / acc.max(1500.0)).max(0.0);
    (slope, h_mouth)
}

/// Classifies an ocean or lake outlet into its geomorphic morphology. `catchment_top_m` is the
/// highest ground draining to the river: the basin relief that sets its sediment supply.
pub fn classify_river_mouth(
    surf: &HydroSurface<'_>,
    pts: &[Point2D],
    flux: &[f64],
    mouth_wid: i32,
    catchment_top_m: f64,
) -> RiverMouthKind {
    if mouth_wid < 0 {
        return RiverMouthKind::Confluence;
    }
    let mouth_flux = *flux.last().unwrap_or(&0.0);
    let (s_coast, h_mouth) = dry_coastal_slope(surf, pts);
    let relief = (catchment_top_m - h_mouth).max(0.0);

    let width_scale = (surf.map_width_km / 3200.0).clamp(0.4, 3.0);
    let s_coast_ref = s_coast * width_scale;

    if mouth_wid >= 1 {
        if mouth_flux >= 95.0 && (relief >= 180.0 || mouth_flux >= 140.0) && s_coast_ref < 0.0022 {
            return RiverMouthKind::Delta;
        }
        return RiverMouthKind::Lake;
    }

    let p_mouth = *pts.last().unwrap_or(&pts[0]);
    let relief_r = (surf.avg_cell_spacing_m * 2.2).clamp(22_000.0 * width_scale, 42_000.0 * width_scale);
    let coastal_relief = coastal_relief_near(surf, p_mouth, relief_r);
    let shelf_depth = offshore_shelf_depth_near(surf, p_mouth);
    // Normalize horizontal distance to the 3,200 km heightmap reference frame so coastal/shelf
    // slope classification stays invariant across both cell counts (6k..64k) and template widths
    // (400 km Atoll .. 9,600 km Pangea), because heightmap vertical relief is width-independent.
    let ref_cell_spacing_m = (surf.avg_cell_spacing_m / width_scale).max(1000.0);
    let shelf_slope = (-shelf_depth).max(0.0) / ref_cell_spacing_m;

    if mouth_flux >= 75.0
        && (relief >= 150.0 || mouth_flux >= 130.0)
        && s_coast_ref < 0.0024
        && h_mouth <= 35.0
        && shelf_slope < 0.020
    {
        RiverMouthKind::Delta
    } else if mouth_flux >= 65.0 && s_coast_ref < 0.0032 && h_mouth <= 35.0 && shelf_slope < 0.016 {
        RiverMouthKind::Estuary
    } else if mouth_flux >= 18.0
        && (shelf_slope >= 0.020
            || (shelf_slope >= 0.0115 && s_coast_ref >= 0.00032)
            || (shelf_slope >= 0.0065 && coastal_relief >= 25.0 && s_coast_ref >= 0.00060)
            || (coastal_relief >= 45.0 && s_coast_ref >= 0.00050 && s_coast_ref <= 0.018))
    {
        RiverMouthKind::Ria
    } else {
        RiverMouthKind::Simple
    }
}

/// Progrades shallow shelf ocean cells in front of major continental ocean-draining mouths so
/// Nile/Mississippi-style delta fans genuinely protrude into the sea with full terrain support.
pub fn prograde_delta_shelf_cells(
    state: &mut WorldState,
    mb: &mut HydrologyMajorBasins,
    cr: &mut HydrologyCellRunoff,
) {
    let n = state.mesh.cell_count as usize;
    if n < 300 {
        return;
    }
    let m_per_deg_lat = state.meta.planet_radius_meters * std::f64::consts::PI / 180.0;
    let bounds = &state.meta.bounds;
    let mid_lat = (bounds.min_lat + bounds.max_lat) * 0.5;
    let cos_mid = (mid_lat * std::f64::consts::PI / 180.0).cos().max(0.2);
    let area_m2 = ((bounds.max_lon - bounds.min_lon) * m_per_deg_lat * cos_mid
        * (bounds.max_lat - bounds.min_lat) * m_per_deg_lat)
        .max(1.0);
    let cell_spacing_m = (area_m2 / n as f64).sqrt().max(500.0);

    let mouth_candidates = major_ocean_mouth_cells(state, cr);

    let mut prograded_centers: Vec<[f64; 2]> = Vec::new();
    let max_deltas = 5usize;

    for (mouth_c, ocean_c, flux) in mouth_candidates {
        if prograded_centers.len() >= max_deltas {
            break;
        }
        let fan = ShelfFan::at_mouth(&state.mesh, (mouth_c, ocean_c, flux), m_per_deg_lat, cell_spacing_m);

        // Keep prograded delta fans well separated (>= 6 cell spacings).
        let too_close = prograded_centers.iter().any(|p| {
            let dx = (fan.mx - p[0]) * fan.m_lon;
            let dy = (fan.my - p[1]) * m_per_deg_lat;
            (dx * dx + dy * dy).sqrt() < cell_spacing_m * 6.0
        });
        if too_close {
            continue;
        }

        let Some(mut fan_cells) = fan.collect_shelf_cells(state) else { continue };
        fan.close_trapped_ocean_pockets(state, &mut fan_cells);
        fan.promote_to_delta_land(state, mb, &fan_cells);
        fan.route_mouth_through_rim(state, cr, &fan_cells);

        prograded_centers.push([fan.mx, fan.my]);
    }
}

/// Find coastal land cells whose downhill step enters the ocean with major sediment-bearing flux:
/// `(mouth cell, ocean cell, flux)`, highest discharge first.
fn major_ocean_mouth_cells(state: &WorldState, cr: &HydrologyCellRunoff) -> Vec<(usize, usize, f64)> {
    let n = state.mesh.cell_count as usize;
    let mut mouth_candidates: Vec<(usize, usize, f64)> = Vec::new();
    for c in 0..n {
        if state.cells.waterbody_id[c] != -1 {
            continue;
        }
        let flux = state.cells.runoff_flux[c] as f64;
        if flux < 82.0 {
            continue;
        }
        let elev = state.cells.elevation_meters[c] as f64;
        if elev < 0.0 || elev > 42.0 {
            continue;
        }
        let nxt = cr.downhill[c];
        if nxt < 0 {
            continue;
        }
        let nx = nxt as usize;
        if state.cells.waterbody_id[nx] != 0 {
            continue;
        }
        mouth_candidates.push((c, nx, flux));
    }
    // Highest-discharge continental trunks prograde first; cap to top 5 distinct delta fans per world.
    mouth_candidates.sort_by(|a, b| b.2.total_cmp(&a.2).then_with(|| a.0.cmp(&b.0)));
    mouth_candidates
}
