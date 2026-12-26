//! Implements `tectonic_topology_sculpt_free_hill_strait_block` for tectonics.

use super::build_warp_grid::{clamp, smoothstep};
use super::continent_sculpt::sculpt_continent;
use super::extract_tectonic_boundaries::propagate_boundary_field;
use super::find_nearest_cell::TectonicTopologyFindNearestCell;
use super::free_hill_bfs::{sculpt_free_hill, TectonicTopologySculptFreeHillSculptFreeHill, HillSeed};

/// Sculpts each continental buffer, tracks shelf distances, places shelf islands, and builds the strait block mask.
pub fn tectonic_topology_sculpt_free_hill_strait_block(
    ctx: &mut TectonicTopologyFindNearestCell<'_, '_>,
    part: &mut TectonicTopologySculptFreeHillSculptFreeHill,
) {
    let cont_count = part.consts.cont_plates.len();
    for cont_idx in 0..cont_count {
        let buf = sculpt_continent(ctx, part, cont_idx);
        merge_land(ctx, &part.ocean_base, &buf, None);
        track_continental_shelves(ctx, part, &buf, cont_idx + 1 < cont_count);
    }
    let strait_block = place_shelf_islands(ctx, part);
    ctx.continents_strait_block = Some(strait_block);
    indent_rim(ctx);
}

/// `Math.max(gen.h, oceanBase + b)` over every cell `buf` raises (and `blocked` leaves open).
fn merge_land(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>, ocean_base: &[f32], buf: &[f32], blocked: Option<&[u8]>) {
    let h = &mut ctx.args.gen.h;
    for c in 0..ctx.n {
        let b = buf[c] as f64;
        if b > 0.0 && blocked.is_none_or(|sb| sb[c] == 0) {
            let cand_h = clamp(ocean_base[c] as f64 + b, 0.0, 97.0);
            if cand_h > h[c] as f64 {
                h[c] = cand_h as f32;
            }
        }
    }
}

/// The distance field from every shelf cell, out to `max_dist` (None without any).
fn shelf_distance(ctx: &TectonicTopologyFindNearestCell<'_, '_>, is_shelf: impl Fn(usize) -> bool, max_dist: f64) -> Option<Vec<f32>> {
    let seeds: Vec<usize> = (0..ctx.n).filter(|&c| is_shelf(c)).collect();
    if seeds.is_empty() {
        return None;
    }
    let ints = vec![1.0; seeds.len()];
    Some(propagate_boundary_field(ctx.mesh, &ctx.cell_x, &ctx.cell_y, &seeds, &ints, max_dist, None).dist)
}

/// Records this continent's own coastal shelf distance and, before another continent is placed,
/// the distance from every shelf placed so far (`gen.h >= 16.5`).
fn track_continental_shelves(
    ctx: &TectonicTopologyFindNearestCell<'_, '_>,
    part: &mut TectonicTopologySculptFreeHillSculptFreeHill,
    buf: &[f32],
    more_to_place: bool,
) {
    let ocean_base = &part.ocean_base;
    if let Some(dist) = shelf_distance(ctx, |c| ocean_base[c] as f64 + buf[c] as f64 >= 16.5, 0.35) {
        part.per_cont_land_dists.push(dist);
    }
    if more_to_place {
        let max_span = ctx.span_x.max(ctx.span_y);
        if let Some(dist) = shelf_distance(ctx, |c| ctx.args.gen.h[c] as f64 >= 16.5, max_span + 1.5) {
            part.prev_land_dist = Some(dist);
        }
    }
}

/// Natural offshore shelf island clusters, kept out of the straits between continents; returns
/// the strait cells.
fn place_shelf_islands(
    ctx: &mut TectonicTopologyFindNearestCell<'_, '_>,
    part: &TectonicTopologySculptFreeHillSculptFreeHill,
) -> Vec<u8> {
    let (n, k) = (ctx.n, &part.consts);
    let mut strait_block = vec![0u8; n];
    let mut shelf_cells: Vec<usize> = Vec::new();
    for c in 0..n {
        let mut d1 = f64::INFINITY;
        let mut d2 = f64::INFINITY;
        for dists in &part.per_cont_land_dists {
            let d = dists[c] as f64;
            if d < d1 {
                d2 = d1;
                d1 = d;
            } else if d < d2 {
                d2 = d;
            }
        }
        let h = ctx.args.gen.h[c] as f64;
        if d2 < 0.22 && h < 19.5 {
            strait_block[c] = 1;
            continue;
        }
        let cu = ctx.cell_u[c] as f64;
        let cv = ctx.cell_v[c] as f64;
        let eu = f64::min(cu, 1.0 - cu);
        let ev = f64::min(cv, 1.0 - cv);
        if h < 9.0 || h > 16.0 || eu <= 0.11 || ev <= 0.11 {
            continue;
        }
        if d2 >= 0.30 {
            shelf_cells.push(c);
        }
    }
    let island_count = ctx.rng.int(4.0, 6.0) as usize;
    let compact_island_pow = f64::powf(0.875, ctx.hop_scale);
    let mut i = 0;
    while i < island_count && !shelf_cells.is_empty() {
        let c = shelf_cells[ctx.rng.int(0.0, (shelf_cells.len() - 1) as f64) as usize];
        let mut ibuf = vec![0f32; n];
        let peak = ctx.rng.range(22.0, 30.0);
        sculpt_free_hill(
            k, ctx, &mut ibuf, HillSeed { start_cell: c, peak_h: peak, base_pow: compact_island_pow, max_cap: 34.0 },
            None, -1,
        );
        merge_land(ctx, &part.ocean_base, &ibuf, Some(&strait_block));
        i += 1;
    }
    strait_block
}

/// Rim-only FBM-indented coastal water margin.
fn indent_rim(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>) {
    for c in 0..ctx.n {
        let u = ctx.cell_u[c] as f64;
        let v = ctx.cell_v[c] as f64;
        let fbm_edge = 0.028 * ctx.noise.fbm(ctx.cell_x[c] as f64 * 4.2 + 1.7, ctx.cell_y[c] as f64 * 4.2 - 2.3, 3);
        let rim_dist = [u, 1.0 - u, v, 1.0 - v].iter().copied().fold(f64::INFINITY, f64::min) + fbm_edge;
        if rim_dist < 0.12 {
            let t = smoothstep(0.032, 0.12, rim_dist);
            let h = ctx.args.gen.h[c] as f64;
            ctx.args.gen.h[c] = (5.5 + (h - 5.5) * t) as f32;
        }
    }
}
