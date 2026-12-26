//! Implements `sculpt_pangea_supercontinent` for tectonics.

use super::build_warp_grid::{clamp, ContinentTier};
use super::find_nearest_cell::TectonicTopologyFindNearestCell;
use crate::core::TectonicCrustKind;

/// Raises each craton: 18 hills shared out between the primary and the secondary cratons, seeded
/// in their interiors.
fn raise_craton_hills(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>, cont_indices: &[usize]) {
    let blob_power = ctx.blob_power;
    let cont_blob_power = ctx.cont_blob_power;
    let total_hills = 18.0;
    let primary_count = cont_indices.iter().filter(|&&pi| ctx.plates[pi].tier == ContinentTier::Primary).count() as f64;
    let cont_len = cont_indices.len() as f64;

    for &pi in cont_indices {
        let pid = ctx.plates[pi].id;
        let tier = ctx.plates[pi].tier;
        let interior: Vec<usize> = ctx.plate_cells[pid as usize]
            .iter()
            .copied()
            .filter(|&c| {
                let u = ctx.cell_u[c] as f64;
                let v = ctx.cell_v[c] as f64;
                u > 0.15 && u < 0.85 && v > 0.14 && v < 0.86
            })
            .collect();
        if interior.is_empty() {
            continue;
        }

        let share = if tier == ContinentTier::Primary {
            f64::max(4.0, ((total_hills * 0.65) / f64::max(1.0, primary_count)).round()) as usize
        } else {
            f64::max(3.0, ((total_hills * 0.35) / f64::max(1.0, cont_len - primary_count)).round()) as usize
        };
        for _ in 0..share {
            let seed = interior[ctx.rng.int(0.0, (interior.len() - 1) as f64) as usize];
            let peak = if tier == ContinentTier::Primary {
                ctx.rng.range(42.0, 54.0)
            } else {
                ctx.rng.range(38.0, 48.0)
            };
            let pow = if tier == ContinentTier::Primary { blob_power } else { cont_blob_power };
            ctx.sculpt_plate_hill(seed, peak, pid, 0.0, pow, false);
        }
    }
}

/// Welds each craton to the next with a hill near the midpoint of their centres.
fn weld_cratons(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>, cont_indices: &[usize]) {
    let (sx, sy) = (ctx.span_x, ctx.span_y);
    let cont_blob_power = ctx.cont_blob_power;
    for i in 0..cont_indices.len() {
        let a = cont_indices[i];
        let b = cont_indices[(i + 1) % cont_indices.len()];
        let a_id = ctx.plates[a].id;
        let a_cx = ctx.plates[a].cx;
        let a_cy = ctx.plates[a].cy;
        let b_cx = ctx.plates[b].cx;
        let b_cy = ctx.plates[b].cy;
        let mx = clamp((a_cx + b_cx) * 0.5 + ctx.rng.range(-0.03, 0.03) * sx, 0.24 * sx, 0.76 * sx);
        let my = clamp((a_cy + b_cy) * 0.5 + ctx.rng.range(-0.03, 0.03) * sy, 0.22 * sy, 0.78 * sy);
        let c = ctx.find_nearest_cell(mx, my, None);
        let peak = ctx.rng.range(42.0, 52.0);
        ctx.sculpt_plate_hill(c, peak, a_id, 0.0, cont_blob_power, false);
    }
}

/// Shapes the coast: gulfs towards the eastern ocean plate, maybe a northern or southern bay,
/// and maybe an island off the eastern gulf.
fn sculpt_pangea_coast(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>) {
    let (sx, sy) = (ctx.span_x, ctx.span_y);
    let shelf_blob_power = ctx.shelf_blob_power;
    let island_blob_power = ctx.island_blob_power;
    let east_ocean = (0..ctx.plates.len())
        .find(|&pi| ctx.plates[pi].crust_kind == TectonicCrustKind::Oceanic)
        .map(|pi| (ctx.plates[pi].cx, ctx.plates[pi].cy));

    if let Some((ecx, ecy)) = east_ocean {
        for _ in 0..2 {
            let tx = clamp(ecx + ctx.rng.range(-0.10, 0.06) * sx, 0.56 * sx, 0.88 * sx);
            let ty = clamp(ecy + ctx.rng.range(-0.06, 0.06) * sy, 0.34 * sy, 0.66 * sy);
            let c = ctx.find_nearest_cell(tx, ty, None);
            let depth = ctx.rng.range(16.0, 26.0);
            ctx.sculpt_pit(c, depth, island_blob_power);
        }
    }
    if ctx.rng.next_unit() < 0.7 {
        let bay_x = ctx.rng.range(0.32, 0.68) * sx;
        let bay_y = (if ctx.rng.next_unit() < 0.5 {
            ctx.rng.range(0.79, 0.86)
        } else {
            ctx.rng.range(0.14, 0.21)
        }) * sy;
        let c = ctx.find_nearest_cell(bay_x, bay_y, None);
        let depth = ctx.rng.range(14.0, 22.0);
        ctx.sculpt_pit(c, depth, island_blob_power);
    }

    if let Some((ecx, ecy)) = east_ocean {
        if ctx.rng.next_unit() < 0.75 {
            let iso_x = clamp(ecx + ctx.rng.range(-0.04, 0.04) * sx, 0.66 * sx, 0.84 * sx);
            let iso_y = clamp(ecy + ctx.rng.range(-0.07, 0.07) * sy, 0.36 * sy, 0.64 * sy);
            let c = ctx.find_nearest_cell(iso_x, iso_y, None);
            let peak = ctx.rng.range(22.0, 27.0);
            ctx.sculpt_plate_hill(c, peak, 0, 0.0, f64::min(shelf_blob_power, island_blob_power), false);
        }
    }
}

pub fn sculpt_pangea_supercontinent(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>) {
    let cont_indices: Vec<usize> = (0..ctx.plates.len())
        .filter(|&pi| ctx.plates[pi].crust_kind == TectonicCrustKind::Continental)
        .collect();
    if cont_indices.is_empty() {
        return;
    }

    raise_craton_hills(ctx, &cont_indices);
    weld_cratons(ctx, &cont_indices);
    sculpt_pangea_coast(ctx);
}
