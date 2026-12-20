//! Runs the Tectonics-Driven FMG Sculpting Engine for the Wilson-cycle templates.

use super::find_nearest_cell::{tectonic_topology_find_nearest_cell, TectonicTopologyFindNearestCell};
use super::free_hill_bfs::tectonic_topology_sculpt_free_hill_sculpt_free_hill;
use super::plate_counts::tectonic_topology_plate_counts;
use super::sculpt_belt_ranges::tectonic_topology_sculpt_belt_ranges;
use super::sculpt_pangea::sculpt_pangea_supercontinent;
use super::strait_block::tectonic_topology_sculpt_free_hill_strait_block;
use crate::core::{
    LandmassTemplate as T, TectonicBoundary, TectonicCrustKind, TectonicPlate, Volcano, WorldCells, WorldMeta,
};
use crate::gen::topology::heightmap_generator::HeightmapGenerator;

/// Inputs and mutable outputs for Wilson-cycle tectonic topology generation.
pub struct GenerateTectonicTopologyArgs<'g, 'm> {
    pub cells: &'g mut WorldCells,
    pub tectonic_plates: &'g mut Vec<TectonicPlate>,
    pub tectonic_boundaries: &'g mut Vec<TectonicBoundary>,
    pub volcanoes: &'g mut Vec<Volcano>,
    pub gen: &'g mut HeightmapGenerator<'m>,
    pub meta: &'m WorldMeta,
}

/// Sculpts drifting free continents, coastal shelves, and strait-blocking island chains.
fn sculpt_continents(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>) {
    let mut part = tectonic_topology_sculpt_free_hill_sculpt_free_hill(ctx);
    tectonic_topology_sculpt_free_hill_strait_block(ctx, &mut part);
}

/// `oldWorld`: hills over the eastern landmass and its northern and southern arms, with pits
/// for the western ocean and the inner sea.
fn sculpt_old_world(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>) {
    let r = ctx.r;
    let blob_power = ctx.blob_power;
    let shelf_blob_power = ctx.shelf_blob_power;
    let hill = |ctx: &mut TectonicTopologyFindNearestCell<'_, '_>,
                    xr: [f64; 2],
                    yr: [f64; 2],
                    pr: [f64; 2]| {
        let tx = ctx.rng.range(xr[0], xr[1]) * r;
        let ty = ctx.rng.range(yr[0], yr[1]);
        let c = ctx.find_nearest_cell(tx, ty, None);
        let peak = ctx.rng.range(pr[0], pr[1]);
        ctx.sculpt_plate_hill(c, peak, 0, 0.0, blob_power, false);
    };
    for _ in 0..8 {
        hill(ctx, [0.46, 0.96], [0.10, 0.90], [42.0, 56.0]);
    }
    for _ in 0..6 {
        hill(ctx, [0.24, 0.74], [0.60, 0.94], [38.0, 52.0]);
    }
    for _ in 0..5 {
        hill(ctx, [0.26, 0.76], [0.06, 0.36], [36.0, 50.0]);
    }
    for _ in 0..4 {
        let tx = ctx.rng.range(0.02, 0.20) * r;
        let ty = ctx.rng.range(0.10, 0.90);
        let c = ctx.find_nearest_cell(tx, ty, None);
        let depth = ctx.rng.range(24.0, 38.0);
        ctx.sculpt_pit(c, depth, blob_power);
    }
    for _ in 0..4 {
        let tx = ctx.rng.range(0.22, 0.66) * r;
        let ty = ctx.rng.range(0.38, 0.62);
        let c = ctx.find_nearest_cell(tx, ty, None);
        let depth = ctx.rng.range(24.0, 38.0);
        ctx.sculpt_pit(c, depth, shelf_blob_power);
    }
}

/// `shattered`: a few hills on each continental fragment, clear of the map edge and the rifts.
fn sculpt_shattered(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>) {
    let shelf_blob_power = ctx.shelf_blob_power;
    let regime = ctx.regime;
    for pi in 0..ctx.plates.len() {
        if ctx.plates[pi].crust_kind != TectonicCrustKind::Continental {
            continue;
        }
        let pid = ctx.plates[pi].id;
        let p_cells: Vec<usize> = ctx.plate_cells[pid as usize]
            .iter()
            .copied()
            .filter(|&c| {
                let cu = ctx.cell_u[c] as f64;
                let cv = ctx.cell_v[c] as f64;
                let eu = f64::min(cu, 1.0 - cu);
                let ev = f64::min(cv, 1.0 - cv);
                eu > 0.12 && ev > 0.12 && ctx.fields.rift_clear_field.dist[c] as f64 >= regime.rift_clearance * 0.85
            })
            .collect();
        if p_cells.is_empty() {
            continue;
        }
        let cnt = ctx.rng.int(3.0, 4.0) as u32;
        for _ in 0..cnt {
            let seed = p_cells[ctx.rng.int(0.0, (p_cells.len() - 1) as f64) as usize];
            let peak = ctx.rng.range(32.0, 46.0);
            ctx.sculpt_plate_hill(seed, peak, pid, regime.rift_clearance, shelf_blob_power, false);
        }
    }
}

/// fractious: active tectonic mosaic across open borders
fn sculpt_fractious(ctx: &mut TectonicTopologyFindNearestCell<'_, '_>) {
    let r = ctx.r;
    let shelf_blob_power = ctx.shelf_blob_power;
    let regime = ctx.regime;
    for pi in 0..ctx.plates.len() {
        if ctx.plates[pi].crust_kind != TectonicCrustKind::Continental {
            continue;
        }
        let pid = ctx.plates[pi].id;
        let p_cells: Vec<usize> = ctx.plate_cells[pid as usize]
            .iter()
            .copied()
            .filter(|&c| ctx.fields.rift_clear_field.dist[c] as f64 >= regime.rift_clearance * 0.75)
            .collect();
        if p_cells.is_empty() {
            continue;
        }
        let cnt = ctx.rng.int(3.0, 4.0) as u32;
        for _ in 0..cnt {
            let seed = p_cells[ctx.rng.int(0.0, (p_cells.len() - 1) as f64) as usize];
            let peak = ctx.rng.range(34.0, 48.0);
            ctx.sculpt_plate_hill(seed, peak, pid, regime.rift_clearance, shelf_blob_power, false);
        }
    }
    for _ in 0..4 {
        let tx = ctx.rng.range(0.14, 0.86) * r;
        let ty = ctx.rng.range(0.14, 0.86);
        let c = ctx.find_nearest_cell(tx, ty, None);
        let depth = ctx.rng.range(22.0, 34.0);
        ctx.sculpt_pit(c, depth, shelf_blob_power);
    }
}

/// Runs the Tectonics-Driven FMG Sculpting Engine for the Wilson-cycle templates.
pub fn generate_tectonic_topology(args: GenerateTectonicTopologyArgs<'_, '_>) -> [f64; 2] {
    let mut ctx = tectonic_topology_find_nearest_cell(args);
    let tpl = ctx.tpl;
    let regime = ctx.regime;
    if tpl == T::Continents || tpl == T::Continent {
        sculpt_continents(&mut ctx);
    } else if tpl == T::Pangea {
        sculpt_pangea_supercontinent(&mut ctx);
    } else if tpl == T::OldWorld {
        sculpt_old_world(&mut ctx);
    } else if tpl == T::Shattered {
        sculpt_shattered(&mut ctx);
    } else {
        sculpt_fractious(&mut ctx);
    }
    let belt = tectonic_topology_sculpt_belt_ranges(&mut ctx);
    tectonic_topology_plate_counts(&mut ctx, belt);
    regime.target_land_frac
}
