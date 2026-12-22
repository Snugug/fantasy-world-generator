//! Resolution-independent continental sculpting for the `old-world` tectonic regime (#57).

use super::build_warp_grid::{clamp, smoothstep, ContinentTier};
use super::find_nearest_cell::TectonicTopologyFindNearestCell;
use crate::core::TectonicCrustKind;

/// Raises a smooth, noise-warped continental hinterland across the anchored eastern margin
/// and its NE/SE flanks so the main landmass extends cleanly off-map at every mesh resolution.
fn raise_anchored_hinterland(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>) {
    let n = ctx.n;
    for c in 0..n {
        let pid = ctx.args.cells.plate_id[c] as usize;
        if pid == 0 || ctx.plates[pid - 1].crust_kind != TectonicCrustKind::Continental {
            continue;
        }
        let u = ctx.cell_u[c] as f64;
        let v = ctx.cell_v[c] as f64;
        let cx = ctx.cell_x[c] as f64;
        let cy = ctx.cell_y[c] as f64;

        let warp_u = 0.065 * ctx.noise.fbm(cx * 2.2 + 3.1, cy * 2.2 - 1.7, 3)
            + 0.022 * ctx.detail_noise.fbm(cx * 5.4 - 2.3, cy * 5.4 + 4.1, 2);
        let eff_u = u + warp_u;

        // Broad continental mass anchored to the east edge (u -> 1), leaving u < 0.76 to
        // organic plate-guided hills, peninsulas, and embayments.
        let east_t = smoothstep(0.76, 0.92, eff_u);
        // Northern and southern continental flanks extend smoothly off the NE and SE corners
        let arm_lat = ((v - 0.50).abs() * 2.0).clamp(0.0, 1.0);
        let arm_t = smoothstep(0.50, 0.80, eff_u) * smoothstep(0.38, 0.78, arm_lat);
        let base_t = f64::max(east_t, arm_t * 0.85);
        if base_t <= 0.001 {
            continue;
        }

        let rolling = ctx.noise.fbm(cx * 3.1 - 4.4, cy * 3.1 + 2.8, 3) * 4.2
            + ctx.detail_noise.fbm(cx * 7.2 + 1.5, cy * 7.2 - 3.6, 2) * 1.8;
        let target_h = 20.5 + base_t * 13.0 + rolling * base_t;
        if target_h > ctx.args.gen.h[c] as f64 {
            ctx.args.gen.h[c] = clamp(target_h, 0.0, 44.0) as f32;
        }
    }
}

/// Sculpts broad cratonic shield hills inside each continental plate so western peninsulas,
/// shelves, and interior uplands have organic relief and seed-to-seed variety.
fn raise_craton_hills(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>) {
    let cont_indices: Vec<usize> = (0..ctx.plates.len())
        .filter(|&pi| ctx.plates[pi].crust_kind == TectonicCrustKind::Continental)
        .collect();
    let blob_power = ctx.blob_power;
    let cont_blob_power = ctx.cont_blob_power;

    for pi in cont_indices {
        let pid = ctx.plates[pi].id;
        let tier = ctx.plates[pi].tier;
        let candidates: Vec<usize> = ctx.plate_cells[pid as usize]
            .iter()
            .copied()
            .filter(|&c| (ctx.cell_u[c] as f64) > 0.24)
            .collect();
        if candidates.is_empty() {
            continue;
        }
        let count = if tier == ContinentTier::Primary { 8 } else { 6 };
        for _ in 0..count {
            let seed = candidates[ctx.rng.int(0.0, (candidates.len() - 1) as f64) as usize];
            let peak = if tier == ContinentTier::Primary {
                ctx.rng.range(38.0, 52.0)
            } else {
                ctx.rng.range(34.0, 48.0)
            };
            let pow = if tier == ContinentTier::Primary { blob_power } else { cont_blob_power };
            ctx.sculpt_plate_hill(seed, peak, pid, 0.0, pow, false);
        }
    }
}

/// Carves the inner Tethys/Mediterranean embayment bays and optional western shelf islands.
///
/// The western Atlantic plates already start at abyssal depth (`h = 3.2..4.6`) and continental
/// hills drop off steeply at the oceanic plate boundary, so we only apply tightly localized
/// (`line_power`) embayment carving inside the inner sea rather than wide `blob_power` pits
/// that would bleed negative height across the eastern continent at high cell counts.
fn sculpt_western_seas_and_islands(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>) {
    let (sx, sy) = (ctx.span_x, ctx.span_y);
    let line_power = ctx.line_power;
    let island_blob_power = ctx.island_blob_power;

    // Inner Tethys/Mediterranean embayment opening to the west (localized with line_power)
    let sea_y = 0.50 + ctx.rng.range(-0.07, 0.07);
    let sea_reach = ctx.rng.range(0.50, 0.64);
    for _ in 0..3 {
        let tx = ctx.rng.range(0.24, sea_reach) * sx;
        let ty = clamp(sea_y + ctx.rng.range(-0.09, 0.09), 0.32, 0.68) * sy;
        let c = ctx.find_nearest_cell(tx, ty, None);
        let depth = ctx.rng.range(18.0, 28.0);
        ctx.sculpt_pit(c, depth, line_power);
    }

    // Optional British-Isles / Atlantic shelf island offshore of the northern or southern arm
    if ctx.rng.next() < 0.70 {
        let iso_u = ctx.rng.range(0.20, 0.34);
        let iso_v = if ctx.rng.next() < 0.65 {
            ctx.rng.range(0.68, 0.86)
        } else {
            ctx.rng.range(0.14, 0.32)
        };
        let c = ctx.find_nearest_cell(iso_u * sx, iso_v * sy, None);
        let peak = ctx.rng.range(24.0, 31.0);
        ctx.sculpt_plate_hill(c, peak, 0, 0.0, island_blob_power, false);
    }
}

/// Post-detail margin guard for `old-world`: keeps the opposite (western) ocean edge cleanly
/// open abyssal sea while preserving the anchored continental eastern border uninterrupted.
pub fn guard_old_world_margins(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>) {
    let n = ctx.n;
    for c in 0..n {
        let u = ctx.cell_u[c] as f64;
        let cx = ctx.cell_x[c] as f64;
        let cy = ctx.cell_y[c] as f64;
        let warp = 0.038 * ctx.noise.fbm(cx * 2.4 - 1.7, cy * 2.4 + 2.9, 3);
        let eff_u = u + warp;

        // Open western ocean edge guard (never allows stray land on the ocean margin)
        if u < 0.045 || eff_u < 0.105 {
            let abyss = 3.0 + 1.6 * (0.5 + 0.5 * ctx.detail_noise.fbm(cx * 3.8 + 1.1, cy * 3.8 - 2.3, 2));
            let h = ctx.args.gen.h[c] as f64;
            if u < 0.045 {
                ctx.args.gen.h[c] = f64::min(h, abyss) as f32;
            } else {
                let t = smoothstep(0.045, 0.105, eff_u);
                ctx.args.gen.h[c] = f64::min(h, abyss + (h - abyss) * t) as f32;
            }
        }
    }
}

/// Runs the `old-world` continental sculpting stage.
pub fn sculpt_old_world_continent(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>) {
    raise_anchored_hinterland(ctx);
    raise_craton_hills(ctx);
    sculpt_western_seas_and_islands(ctx);
}
