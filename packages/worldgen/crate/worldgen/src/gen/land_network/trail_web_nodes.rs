//! The trail web's nodes: where each cell's node sits, which settlements stand for each
//! landmass, and which joined group of them is the main web.

use super::trail_connectivity::CellUnion;
use crate::core::geo::lon_lat_to_mercator_normalized;
use crate::core::{Settlement, WorldState};
use crate::gen::road_graph::compute_dry_land_components;
use rustc_hash::{FxHashMap, FxHashSet};
use std::collections::BTreeMap;

pub(super) fn build_mercator_node_coords(state: &WorldState) -> (Vec<f64>, Vec<f64>) {
    let mesh = &state.mesh;
    let n = mesh.cell_count as usize;
    let mut settlement_by_cell: FxHashMap<usize, &Settlement> = FxHashMap::default();
    for s in &state.settlements {
        settlement_by_cell.entry(s.cell_id as usize).or_insert(s);
    }
    let mut node_nx = vec![0.0; n];
    let mut node_ny = vec![0.0; n];
    for c in 0..n {
        let [nx, ny] = match settlement_by_cell.get(&c) {
            Some(s) => lon_lat_to_mercator_normalized(s.lon, s.lat),
            None => lon_lat_to_mercator_normalized(mesh.cell_lon[c] as f64, mesh.cell_lat[c] as f64),
        };
        node_nx[c] = nx;
        node_ny[c] = ny;
    }
    (node_nx, node_ny)
}

pub(super) fn group_nodes_by_landmass(state: &WorldState) -> BTreeMap<i32, Vec<&Settlement>> {
    // One node per occupied dry cell (lowest settlement id), grouped by landmass.
    let land_comp = compute_dry_land_components(state);
    let mut nodes_by_comp: BTreeMap<i32, Vec<&Settlement>> = BTreeMap::new();
    let mut node_cells: FxHashSet<usize> = FxHashSet::default();
    let mut sorted: Vec<&Settlement> = state.settlements.iter().collect();
    sorted.sort_by_key(|a| a.id);
    for s in sorted {
        let comp = land_comp[s.cell_id as usize];
        if comp < 0 || node_cells.contains(&(s.cell_id as usize)) {
            continue;
        }
        node_cells.insert(s.cell_id as usize);
        nodes_by_comp.entry(comp).or_default().push(s);
    }
    nodes_by_comp
}

pub(super) fn dominant_web_root(joined: &mut CellUnion, nodes: &[&Settlement]) -> Option<usize> {
    let mut counts: FxHashMap<usize, usize> = FxHashMap::default();
    for s in nodes {
        let r = joined.find(s.cell_id as usize);
        *counts.entry(r).or_insert(0) += 1;
    }
    let mut best: Option<usize> = None;
    let mut best_count = 0;
    for s in nodes {
        let r = joined.find(s.cell_id as usize);
        let n = counts[&r];
        if n > best_count {
            best = Some(r);
            best_count = n;
        }
    }
    if best_count == nodes.len() { None } else { best }
}
