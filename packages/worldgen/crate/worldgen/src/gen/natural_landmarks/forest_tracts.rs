//! Forest tracts: contiguous runs of one forest biome on one relief tier, not crossing a major
//! river, large enough to name; the largest are split into tracts of a regional size.

use super::context::LandmarkContext;
use super::forest_bank::{build_forest_bank_index, ForestBankIndex};
use super::forest_split::split_forest;
use super::{forests, is_dry_land, neighbors, LandmarkBuild};

/// Whether cell `c` lies in the high relief tier (550 m and up).
fn high_relief(ctx: &LandmarkContext, c: usize) -> bool {
    ctx.state.cells.elevation_meters[c] >= 550.0
}

/// The connected forest run starting at `start`, marking its cells `visited`.
fn forest_component(ctx: &LandmarkContext, bank: &ForestBankIndex, visited: &mut [bool], start: usize) -> Vec<u32> {
    let state = ctx.state;
    let biome = state.cells.biome_id[start];
    let tier = high_relief(ctx, start);
    let mut comp = vec![start as u32];
    visited[start] = true;
    let mut head = 0;
    while head < comp.len() {
        let cur = comp[head] as usize;
        head += 1;
        for &nb in neighbors(&state.mesh, cur) {
            let nbu = nb as usize;
            if visited[nbu] || !is_dry_land(state, nbu) || state.cells.biome_id[nbu] != biome {
                continue;
            }
            if high_relief(ctx, nbu) != tier || bank.crosses_major_river(cur, nbu) {
                continue;
            }
            visited[nbu] = true;
            comp.push(nb);
        }
    }
    comp
}

/// Every forest tract of the map, split where too large (skipping 1-cell-thin slivers lying
/// exclusively on the clipped map frame).
fn forest_tracts(ctx: &mut LandmarkContext, bank: &ForestBankIndex) -> Vec<Vec<u32>> {
    let n = ctx.state.mesh.cell_count as usize;
    let bflags = &ctx.state.mesh.cell_boundary_flags;
    let mut visited = vec![false; n];
    let mut components = Vec::new();
    for c in 0..n {
        if visited[c] || !bank.is_forest[c] {
            continue;
        }
        let comp = forest_component(ctx, bank, &mut visited, c);
        if comp.len() >= ctx.min_forest_cells && comp.iter().any(|&id| bflags[id as usize] == 0) {
            components.push(comp);
        }
    }
    let mut tracts = Vec::new();
    for comp in components {
        if comp.len() <= ctx.max_forest_cells {
            tracts.push(comp);
        } else {
            tracts.extend(
                split_forest(ctx, &comp)
                    .into_iter()
                    .filter(|t| t.iter().any(|&id| bflags[id as usize] == 0)),
            );
        }
    }
    tracts
}

/// Finds, places and (where a river runs through) names every forest tract.
pub(super) fn collect_forests(ctx: &mut LandmarkContext, build: &mut LandmarkBuild) {
    if ctx.state.mesh.cell_count == 0 {
        return;
    }
    let bank = build_forest_bank_index(ctx);
    let tracts = forest_tracts(ctx, &bank);
    let mut used_river_stems = Vec::new();
    for tract in tracts {
        forests::add_forest(ctx, build, &bank, &mut used_river_stems, tract);
    }
}
