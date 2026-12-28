//! Runs the Tectonics-Driven FMG Sculpting Engine for the Wilson-cycle templates.

use super::find_nearest_cell::{tectonic_topology_find_nearest_cell, TectonicTopologyFindNearestCell};
use super::free_hill_bfs::tectonic_topology_sculpt_free_hill_sculpt_free_hill;
use super::plate_counts::tectonic_topology_plate_counts;
use super::sculpt_belt_ranges::tectonic_topology_sculpt_belt_ranges;
use super::sculpt_mediterranean::sculpt_mediterranean_basin;
use super::sculpt_old_world::sculpt_old_world_continent;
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
    let (sx, sy) = (ctx.span_x, ctx.span_y);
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
        let tx = ctx.rng.range(0.14, 0.86) * sx;
        let ty = ctx.rng.range(0.14, 0.86) * sy;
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
        sculpt_old_world_continent(&mut ctx);
    } else if tpl == T::Mediterranean || tpl == T::InlandSea {
        sculpt_mediterranean_basin(&mut ctx);
    } else if tpl == T::Shattered {
        sculpt_shattered(&mut ctx);
    } else {
        sculpt_fractious(&mut ctx);
    }
    let belt = tectonic_topology_sculpt_belt_ranges(&mut ctx);
    tectonic_topology_plate_counts(&mut ctx, belt);
    regime.target_land_frac
}
