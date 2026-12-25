//! Resolution-independent continental sculpting, coastal bays, and offshore island chains
//! for the `old-world` tectonic regime (#57).

use super::build_warp_grid::{clamp, smoothstep, ContinentTier};
use super::find_nearest_cell::TectonicTopologyFindNearestCell;
use crate::core::TectonicCrustKind;

/// Raises a smooth, noise-warped continental hinterland strictly along the anchored eastern
/// margin so the landmass extends cleanly off-map at every resolution without forcing a
/// uniform U-shaped north/south rim.
fn raise_anchored_hinterland(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>) {
    let n = ctx.n;
    for c in 0..n {
        let pid = ctx.args.cells.plate_id[c] as usize;
        if pid == 0 || ctx.plates[pid - 1].crust_kind != TectonicCrustKind::Continental {
            continue;
        }
        let u = ctx.cell_u[c] as f64;
        let cx = ctx.cell_x[c] as f64;
        let cy = ctx.cell_y[c] as f64;

        let warp_u = 0.055 * ctx.noise.fbm(cx * 2.2 + 3.1, cy * 2.2 - 1.7, 3)
            + 0.020 * ctx.detail_noise.fbm(cx * 5.4 - 2.3, cy * 5.4 + 4.1, 2);
        let eff_u = u + warp_u;

        let east_t = smoothstep(0.72, 0.90, eff_u);
        if east_t <= 0.001 {
            continue;
        }
        let rolling = ctx.noise.fbm(cx * 3.1 - 4.4, cy * 3.1 + 2.8, 3) * 4.0
            + ctx.detail_noise.fbm(cx * 7.2 + 1.5, cy * 7.2 - 3.6, 2) * 1.6;
        let target_h = 20.5 + east_t * 11.5 + rolling * east_t;
        if target_h > ctx.args.gen.h[c] as f64 {
            ctx.args.gen.h[c] = clamp(target_h, 0.0, 42.0) as f32;
        }
    }
}

/// Sculpts broad cratonic shield hills inside each continental plate so coastlines follow the
/// seed's macro plate geometry (`Seaboard`, `Cape`, `OffsetBight`, or `InnerSea`).
fn raise_craton_hills(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>) {
    let cont_indices: Vec<usize> = (0..ctx.plates.len())
        .filter(|&pi| ctx.plates[pi].crust_kind == TectonicCrustKind::Continental)
        .collect();
    let cont_blob_power = ctx.cont_blob_power;

    for pi in cont_indices {
        let pid = ctx.plates[pi].id;
        let tier = ctx.plates[pi].tier;
        let candidates: Vec<usize> = ctx.plate_cells[pid as usize]
            .iter()
            .copied()
            .filter(|&c| (ctx.cell_u[c] as f64) > 0.28)
            .collect();
        if candidates.is_empty() {
            continue;
        }
        let count = if tier == ContinentTier::Primary { 5 } else { 4 };
        for _ in 0..count {
            let seed = candidates[ctx.rng.int(0.0, (candidates.len() - 1) as f64) as usize];
            let peak = if tier == ContinentTier::Primary {
                ctx.rng.range(30.0, 40.0)
            } else {
                ctx.rng.range(28.0, 38.0)
            };
            let pow = if tier == ContinentTier::Primary { cont_blob_power } else { ctx.shelf_blob_power };
            ctx.sculpt_plate_hill(seed, peak, pid, 0.0, pow, false);
        }
    }
}

/// True when cell `c` sits at least 2 Voronoi rings inside oceanic crust, outside spreading
/// rifts (`rift_clear_field`), and below sea level so offshore islands stay crisp and separated.
fn is_clear_offshore_cell(ctx: &TectonicTopologyFindNearestCell<'_, '_>, c: usize) -> bool {
    let is_ocean = |idx: usize| -> bool {
        let p = ctx.args.cells.plate_id[idx] as usize;
        p > 0 && ctx.plates[p - 1].crust_kind == TectonicCrustKind::Oceanic
    };
    if !is_ocean(c) || (ctx.args.gen.h[c] as f64) >= 15.0 {
        return false;
    }
    if (ctx.fields.rift_clear_field.dist[c] as f64) < ctx.regime.rift_clearance * 1.15 {
        return false;
    }
    let s1 = ctx.mesh.cell_neighbor_offsets[c] as usize;
    let e1 = ctx.mesh.cell_neighbor_offsets[c + 1] as usize;
    for &nb1 in &ctx.mesh.cell_neighbor_ids[s1..e1] {
        let u1 = nb1 as usize;
        if !is_ocean(u1) {
            return false;
        }
        let s2 = ctx.mesh.cell_neighbor_offsets[u1] as usize;
        let e2 = ctx.mesh.cell_neighbor_offsets[u1 + 1] as usize;
        if ctx.mesh.cell_neighbor_ids[s2..e2].iter().any(|&nb2| !is_ocean(nb2 as usize)) {
            return false;
        }
    }
    true
}

/// Collects clear offshore oceanic cells in `u ∈ [min_u, max_u]` well clear of the far-west edge.
fn offshore_ocean_cells(ctx: &TectonicTopologyFindNearestCell<'_, '_>, min_u: f64, max_u: f64) -> Vec<usize> {
    let mut out = Vec::new();
    for c in 0..ctx.n {
        let u = ctx.cell_u[c] as f64;
        let v = ctx.cell_v[c] as f64;
        if u >= min_u && u <= max_u && (0.10..=0.90).contains(&v) && is_clear_offshore_cell(ctx, c) {
            out.push(c);
        }
    }
    out
}

/// Carves 2–3 localized coastal coves/bays along continental-oceanic borders so the shoreline
/// has organic inlets without punching holes across the eastern interior.
fn carve_coastal_inlets(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>) {
    let line_power = ctx.line_power;
    let mut coast_ocean: Vec<usize> = Vec::new();
    for c in 0..ctx.n {
        let pid = ctx.args.cells.plate_id[c] as usize;
        if pid == 0 || ctx.plates[pid - 1].crust_kind != TectonicCrustKind::Oceanic {
            continue;
        }
        let u = ctx.cell_u[c] as f64;
        if u < 0.30 || u > 0.76 {
            continue;
        }
        let s = ctx.mesh.cell_neighbor_offsets[c] as usize;
        let e = ctx.mesh.cell_neighbor_offsets[c + 1] as usize;
        let touches_cont = ctx.mesh.cell_neighbor_ids[s..e].iter().any(|&nb| {
            let np = ctx.args.cells.plate_id[nb as usize] as usize;
            np > 0 && ctx.plates[np - 1].crust_kind == TectonicCrustKind::Continental
        });
        if touches_cont {
            coast_ocean.push(c);
        }
    }
    if coast_ocean.is_empty() {
        return;
    }
    let pits = ctx.rng.int(2.0, 3.0) as usize;
    for _ in 0..pits {
        let c = coast_ocean[ctx.rng.int(0.0, (coast_ocean.len() - 1) as f64) as usize];
        let depth = ctx.rng.range(16.0, 24.0);
        ctx.sculpt_pit(c, depth, line_power);
    }
}

/// Stamps one curving Greek/Aegean-style chain of 4–6 distinct multi-cell islands that survive
/// smoothing & coastline cleanup while keeping navigable channels between adjacent islets.
fn stamp_island_chain(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>, anchor: usize) {
    let (sx, sy) = (ctx.span_x, ctx.span_y);
    let min_span = sx.min(sy);
    let islet_pow = 0.65 * ctx.island_blob_power + 0.35 * ctx.line_power;
    let major_pow = 0.85 * ctx.island_blob_power + 0.15 * ctx.line_power;
    let mut x = ctx.cell_x[anchor] as f64;
    let mut y = ctx.cell_y[anchor] as f64;
    let mut angle = ctx.rng.range(0.0, std::f64::consts::TAU);
    let curve = ctx.rng.range(-0.32, 0.32);
    let steps = ctx.rng.int(4.0, 6.0) as usize;

    for step in 0..steps {
        let c = ctx.find_nearest_cell(x, y, None);
        let cu = ctx.cell_u[c] as f64;
        let cv = ctx.cell_v[c] as f64;
        if (0.13..=0.72).contains(&cu) && (0.08..=0.92).contains(&cv) && is_clear_offshore_cell(ctx, c) {
            let is_major = step == 0 || step == 3;
            let peak = if is_major { ctx.rng.range(40.0, 48.0) } else { ctx.rng.range(36.0, 44.0) };
            let pow = if is_major { major_pow } else { islet_pow };
            ctx.sculpt_plate_hill(c, peak, 0, 0.0, pow, true);
        } else {
            // Deflect gently seaward if a step approaches a headland or rift
            angle += 0.65;
        }
        let hop = ctx.rng.range(0.115, 0.165) * min_span;
        angle += curve + ctx.rng.range(-0.16, 0.16);
        x = clamp(x + angle.cos() * hop, 0.14 * sx, 0.70 * sx);
        y = clamp(y + angle.sin() * hop, 0.10 * sy, 0.90 * sy);
    }
}

/// Populates the western coastal waters and bays with 3 curving Aegean-style island chains
/// plus 2 larger offshore shelf islands (British Isles / Sardinia / Crete scale).
fn sculpt_offshore_islands_and_chains(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>) {
    let pool = offshore_ocean_cells(ctx, 0.15, 0.64);
    if pool.is_empty() {
        return;
    }
    for band in 0..3 {
        let (v_lo, v_hi) = match band {
            0 => (0.62, 0.90),
            1 => (0.34, 0.66),
            _ => (0.10, 0.38),
        };
        let band_pool: Vec<usize> = pool
            .iter()
            .copied()
            .filter(|&c| {
                let v = ctx.cell_v[c] as f64;
                v >= v_lo && v <= v_hi
            })
            .collect();
        let src = if band_pool.is_empty() { &pool } else { &band_pool };
        let anchor = src[ctx.rng.int(0.0, (src.len() - 1) as f64) as usize];
        stamp_island_chain(ctx, anchor);
    }

    let shelf_pool = offshore_ocean_cells(ctx, 0.15, 0.56);
    if shelf_pool.is_empty() {
        return;
    }
    let shelf_pow = 0.85 * ctx.island_blob_power + 0.15 * ctx.shelf_blob_power;
    for _ in 0..2 {
        let c = shelf_pool[ctx.rng.int(0.0, (shelf_pool.len() - 1) as f64) as usize];
        let peak = ctx.rng.range(38.0, 46.0);
        ctx.sculpt_plate_hill(c, peak, 0, 0.0, shelf_pow, true);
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
        let warp = 0.032 * ctx.noise.fbm(cx * 2.4 - 1.7, cy * 2.4 + 2.9, 3);
        let eff_u = u + warp;

        if u < 0.040 || eff_u < 0.095 {
            let abyss = 3.0 + 1.6 * (0.5 + 0.5 * ctx.detail_noise.fbm(cx * 3.8 + 1.1, cy * 3.8 - 2.3, 2));
            let h = ctx.args.gen.h[c] as f64;
            if u < 0.040 {
                ctx.args.gen.h[c] = f64::min(h, abyss) as f32;
            } else {
                let t = smoothstep(0.040, 0.095, eff_u);
                ctx.args.gen.h[c] = f64::min(h, abyss + (h - abyss) * t) as f32;
            }
        }
    }
}

/// Runs the `old-world` continental sculpting stage.
pub fn sculpt_old_world_continent(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>) {
    raise_anchored_hinterland(ctx);
    raise_craton_hills(ctx);
    carve_coastal_inlets(ctx);
    sculpt_offshore_islands_and_chains(ctx);
}
