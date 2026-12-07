//! Port of packages/generator/src/tectonics/generate-tectonic-topology.ts.

use super::find_nearest_cell::tectonic_topology_find_nearest_cell;
use super::generate_tectonic_topology_args::GenerateTectonicTopologyArgs;
use super::plate_counts::tectonic_topology_plate_counts;
use super::sculpt_belt_ranges::tectonic_topology_sculpt_belt_ranges;
use super::sculpt_free_hill::tectonic_topology_sculpt_free_hill;
use crate::core::{LandmassTemplate as T, TectonicCrustKind};
use fmg_js::min;

/// Runs the Tectonics-Driven FMG Sculpting Engine for the Wilson-cycle templates.
pub fn generate_tectonic_topology(args: GenerateTectonicTopologyArgs<'_, '_>) -> [f64; 2] {
    let mut ctx = tectonic_topology_find_nearest_cell(args);
    let r = ctx.r;
    let tpl = ctx.tpl;
    let blob_power = ctx.blob_power;
    let shelf_blob_power = ctx.shelf_blob_power;
    let regime = ctx.regime;
    if tpl == T::Continents || tpl == T::Continent {
        tectonic_topology_sculpt_free_hill(&mut ctx);
    } else if tpl == T::Pangea {
        for _ in 0..10 {
            let tx = ctx.rng.range(0.18, 0.56) * r;
            let ty = ctx.rng.range(0.18, 0.82);
            let c = ctx.find_nearest_cell(tx, ty, None);
            let peak = ctx.rng.range(44.0, 60.0);
            ctx.sculpt_plate_hill(c, peak, 0, 0.0, blob_power, false);
        }
        for _ in 0..9 {
            let tx = ctx.rng.range(0.44, 0.82) * r;
            let ty = ctx.rng.range(0.18, 0.82);
            let c = ctx.find_nearest_cell(tx, ty, None);
            let peak = ctx.rng.range(42.0, 58.0);
            ctx.sculpt_plate_hill(c, peak, 0, 0.0, blob_power, false);
        }
        for _ in 0..3 {
            let tx = ctx.rng.range(0.70, 0.90) * r;
            let ty = ctx.rng.range(0.38, 0.62);
            let c = ctx.find_nearest_cell(tx, ty, None);
            let depth = ctx.rng.range(24.0, 38.0);
            ctx.sculpt_pit(c, depth, shelf_blob_power);
        }
    } else if tpl == T::OldWorld {
        let hill = |ctx: &mut super::find_nearest_cell::TectonicTopologyFindNearestCell<'_, '_>,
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
            hill(&mut ctx, [0.46, 0.96], [0.10, 0.90], [42.0, 56.0]);
        }
        for _ in 0..6 {
            hill(&mut ctx, [0.24, 0.74], [0.60, 0.94], [38.0, 52.0]);
        }
        for _ in 0..5 {
            hill(&mut ctx, [0.26, 0.76], [0.06, 0.36], [36.0, 50.0]);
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
    } else if tpl == T::Shattered {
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
                    let eu = min(cu, 1.0 - cu);
                    let ev = min(cv, 1.0 - cv);
                    eu > 0.12 && ev > 0.12 && ctx.rift_clear_field.dist[c] as f64 >= regime.rift_clearance * 0.85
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
    } else {
        // fractious: active tectonic mosaic across open borders
        for pi in 0..ctx.plates.len() {
            if ctx.plates[pi].crust_kind != TectonicCrustKind::Continental {
                continue;
            }
            let pid = ctx.plates[pi].id;
            let p_cells: Vec<usize> = ctx.plate_cells[pid as usize]
                .iter()
                .copied()
                .filter(|&c| ctx.rift_clear_field.dist[c] as f64 >= regime.rift_clearance * 0.75)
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
    let belt = tectonic_topology_sculpt_belt_ranges(&mut ctx);
    tectonic_topology_plate_counts(&mut ctx, belt);
    regime.target_land_frac
}
