//! Genuine terrain-integrated coastal delta progradation (Nile arcuate & Mississippi lobate fans).
//! Promotes shallow continental-shelf ocean cells seaward of major sediment-rich river mouths into
//! low-lying alluvial delta land BEFORE landmass extraction, biomes, and polities so protruding
//! delta plains have genuine coastlines, fertile wetland/alluvial terrain, and polity ownership.

use super::cell_runoff::HydrologyCellRunoff;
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

    // Find coastal land cells whose downhill step enters the ocean with major sediment-bearing flux.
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

    let mut prograded_centers: Vec<[f64; 2]> = Vec::new();
    let max_deltas = 5usize;

    for (mouth_c, ocean_c, flux) in mouth_candidates {
        if prograded_centers.len() >= max_deltas {
            break;
        }
        let mx = state.mesh.cell_lon[mouth_c] as f64;
        let my = state.mesh.cell_lat[mouth_c] as f64;
        let m_lon = m_per_deg_lat * (my * std::f64::consts::PI / 180.0).cos().max(0.15);

        // Keep prograded delta fans well separated (>= 6 cell spacings).
        let too_close = prograded_centers.iter().any(|p| {
            let dx = (mx - p[0]) * m_lon;
            let dy = (my - p[1]) * m_per_deg_lat;
            (dx * dx + dy * dy).sqrt() < cell_spacing_m * 6.0
        });
        if too_close {
            continue;
        }

        // Compute outward seaward direction from mouth cell toward ocean cell.
        let ox = state.mesh.cell_lon[ocean_c] as f64;
        let oy = state.mesh.cell_lat[ocean_c] as f64;
        let dx0 = (ox - mx) * m_lon;
        let dy0 = (oy - my) * m_per_deg_lat;
        let d0 = (dx0 * dx0 + dy0 * dy0).sqrt().max(1.0);
        let ux = dx0 / d0;
        let uy = dy0 / d0;

        // Collect 1-ring & 2-ring shallow coastal-shelf ocean cells inside a ~110 deg arcuate fan.
        let fan_radius = cell_spacing_m * (1.85 + ((flux - 82.0) / 260.0).clamp(0.0, 0.95));
        let mut ring1: Vec<usize> = Vec::new();
        let s0 = state.mesh.cell_neighbor_offsets[mouth_c] as usize;
        let e0 = state.mesh.cell_neighbor_offsets[mouth_c + 1] as usize;
        for i in s0..e0 {
            let nb = state.mesh.cell_neighbor_ids[i] as usize;
            if state.cells.waterbody_id[nb] == 0 && (state.cells.elevation_meters[nb] as f64) > -340.0 {
                ring1.push(nb);
            }
        }
        if ring1.is_empty() {
            continue;
        }

        let mut fan_cells: Vec<(usize, f64)> = Vec::new();
        let mut seen = vec![false; n];
        let mut frontier = vec![ocean_c];
        seen[ocean_c] = true;
        for &nb in &ring1 {
            if !seen[nb] {
                seen[nb] = true;
                frontier.push(nb);
            }
        }

        let mut idx = 0usize;
        while idx < frontier.len() {
            let u = frontier[idx];
            idx += 1;
            let cx = state.mesh.cell_lon[u] as f64;
            let cy = state.mesh.cell_lat[u] as f64;
            let rx = (cx - mx) * m_lon;
            let ry = (cy - my) * m_per_deg_lat;
            let dist = (rx * rx + ry * ry).sqrt();
            if dist > fan_radius || dist < 1.0 {
                continue;
            }
            let cos_ang = (rx * ux + ry * uy) / dist;
            // Arcuate Nile-like semicircle fan seaward of mouth cell.
            if cos_ang < 0.12 {
                continue;
            }
            if state.cells.waterbody_id[u] != 0 || (state.cells.elevation_meters[u] as f64) <= -340.0 {
                continue;
            }
            fan_cells.push((u, dist));

            let su = state.mesh.cell_neighbor_offsets[u] as usize;
            let eu = state.mesh.cell_neighbor_offsets[u + 1] as usize;
            for j in su..eu {
                let nb = state.mesh.cell_neighbor_ids[j] as usize;
                if !seen[nb] {
                    seen[nb] = true;
                    frontier.push(nb);
                }
            }
        }

        if fan_cells.len() < 2 {
            continue;
        }
        // Cap delta fan to a realistic coastal bulge (3..8 Voronoi cells ~ 35..75 km across).
        fan_cells.sort_by(|a, b| a.1.total_cmp(&b.1).then_with(|| a.0.cmp(&b.0)));
        let max_fan = if flux >= 180.0 { 7 } else { 5 };
        fan_cells.truncate(max_fan);

        // Morphologically close any 1-cell trapped ocean pocket surrounded on >= 50% of sides
        // by land or prograded fan cells so concave `-220 m` ocean pockets never sit inside a delta!
        let mut fan_set: rustc_hash::FxHashSet<usize> = fan_cells.iter().map(|&(c, _)| c).collect();
        let mut enclosed_ocean: Vec<(usize, f64)> = Vec::new();
        for &(fc, _) in &fan_cells {
            let sf = state.mesh.cell_neighbor_offsets[fc] as usize;
            let ef = state.mesh.cell_neighbor_offsets[fc + 1] as usize;
            for j in sf..ef {
                let nb = state.mesh.cell_neighbor_ids[j] as usize;
                if state.cells.waterbody_id[nb] != 0 || fan_set.contains(&nb) {
                    continue;
                }
                let sn = state.mesh.cell_neighbor_offsets[nb] as usize;
                let en = state.mesh.cell_neighbor_offsets[nb + 1] as usize;
                let deg = (en - sn).max(1);
                let land_nbs = (sn..en)
                    .filter(|&k| {
                        let u = state.mesh.cell_neighbor_ids[k] as usize;
                        state.cells.waterbody_id[u] != 0 || fan_set.contains(&u)
                    })
                    .count();
                if land_nbs * 2 >= deg && land_nbs >= 3 {
                    let rx = (state.mesh.cell_lon[nb] as f64 - mx) * m_lon;
                    let ry = (state.mesh.cell_lat[nb] as f64 - my) * m_per_deg_lat;
                    enclosed_ocean.push((nb, crate::math::len2(rx, ry)));
                }
            }
        }
        for (oc, d) in enclosed_ocean {
            if fan_set.insert(oc) {
                fan_cells.push((oc, d));
            }
        }

        // Promote fan cells strictly DOWNHILL of `mouth_c` (never creating a +1.2..3.5 m uphill dam!).
        let mouth_elev = (state.cells.elevation_meters[mouth_c] as f64).max(0.5);
        let max_fan_elev = (mouth_elev - 0.15).max(0.25);
        for &(fc, dist) in &fan_cells {
            let t = (dist / fan_radius).clamp(0.0, 1.0);
            let delta_elev = (mouth_elev * (0.85 - 0.55 * t)).clamp(0.20, max_fan_elev);
            state.cells.waterbody_id[fc] = -1;
            state.cells.elevation_meters[fc] = delta_elev as f32;
            state.cells.runoff_flux[fc] = (flux * (0.45 + 0.35 * (1.0 - t))) as f32;
            state.cells.precip_mm[fc] = (state.cells.precip_mm[fc] as f64).max(880.0) as f32;
            mb.filled[fc] = delta_elev;
        }

        // Route downhill cleanly from `mouth_c` through the prograded delta rim out into open ocean!
        let mut best_rim = ocean_c;
        let mut best_rim_score = f64::NEG_INFINITY;
        for &(fc, dist) in &fan_cells {
            let sf = state.mesh.cell_neighbor_offsets[fc] as usize;
            let ef = state.mesh.cell_neighbor_offsets[fc + 1] as usize;
            let mut sea_nb: Option<usize> = None;
            for j in sf..ef {
                let nb = state.mesh.cell_neighbor_ids[j] as usize;
                if state.cells.waterbody_id[nb] == 0 {
                    sea_nb = Some(nb);
                    break;
                }
            }
            if let Some(s_nb) = sea_nb {
                cr.downhill[fc] = s_nb as i32;
                if dist > best_rim_score {
                    best_rim_score = dist;
                    best_rim = fc;
                }
            }
        }
        // Ensure `mouth_c` flows into an adjacent prograded fan cell that drains to ocean.
        let mut linked = false;
        for i in s0..e0 {
            let nb = state.mesh.cell_neighbor_ids[i] as usize;
            if nb == best_rim || fan_cells.iter().any(|&(fc, _)| fc == nb) {
                if cr.downhill[nb] >= 0 {
                    cr.downhill[mouth_c] = nb as i32;
                    linked = true;
                    break;
                }
            }
        }
        if !linked {
            cr.downhill[mouth_c] = best_rim as i32;
        }

        prograded_centers.push([mx, my]);
    }
}
