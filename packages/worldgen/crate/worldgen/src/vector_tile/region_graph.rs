//! Traces regions of cells (biomes, polities) as smoothed polygons, and the chains between them
//! (the land borders), from the Voronoi edges.

use super::region_chains::trace_region_chains;
use super::region_rings::stitch_region_rings;
use super::ring_group::{group_rings_into_polygons, BoundaryEdge};
use super::voronoi_topo::{Pt, VoronoiTopology};
use crate::core::WorldState;
use rustc_hash::{FxHashMap, FxHashSet};

pub struct SmoothedChain {
    pub start_vid: i32,
    pub end_vid: i32,
    pub reg_left: i32,
    pub reg_right: i32,
    pub is_land_border: bool,
    pub is_closed_loop: bool,
    pub pts: Vec<Pt>,
}

pub struct SmoothedRegionGraph {
    pub polygons_by_region: FxHashMap<i32, Vec<Vec<Vec<Pt>>>>,
    pub chains: Vec<SmoothedChain>,
}

/// Extracts smoothed region polygons and shared border chains for the cell partition given by `region_of_cell`.
pub fn extract_smoothed_region_graph(
    state: &WorldState,
    topo: &VoronoiTopology,
    region_of_cell: impl Fn(usize) -> i32,
    layer_seed: u32,
) -> SmoothedRegionGraph {
    let mut edges: Vec<BoundaryEdge> = Vec::new();
    let mut adj: FxHashMap<i32, Vec<usize>> = FxHashMap::default();
    collect_boundary_edges(state, topo, region_of_cell, &mut edges, &mut adj);
    let junctions = find_junctions(topo, &edges, &adj);
    let chains = trace_region_chains(state, topo, layer_seed, &edges, &adj, &junctions);
    let rings_by_reg = stitch_region_rings(&chains);

    let mut polygons_by_region: FxHashMap<i32, Vec<Vec<Vec<Pt>>>> = FxHashMap::default();
    for (reg, rings) in rings_by_reg {
        let grouped = group_rings_into_polygons(&rings);
        if !grouped.is_empty() {
            polygons_by_region.insert(reg, grouped);
        }
    }
    SmoothedRegionGraph { polygons_by_region, chains }
}

/// Every Voronoi edge with a different region on each side, and for each vertex the edges that meet there.
fn collect_boundary_edges(
    state: &WorldState,
    topo: &VoronoiTopology,
    region_of_cell: impl Fn(usize) -> i32,
    edges: &mut Vec<BoundaryEdge>,
    adj: &mut FxHashMap<i32, Vec<usize>>,
) {
    let cells = &state.cells;
    for i in 0..topo.edge_u.len() {
        let c_left = topo.edge_left[i];
        let c_right = topo.edge_right[i];
        let reg_l = if c_left >= 0 { region_of_cell(c_left as usize) } else { 0 };
        let reg_r = if c_right >= 0 { region_of_cell(c_right as usize) } else { 0 };
        if reg_l == reg_r {
            continue;
        }
        let u_min = topo.edge_u[i];
        let u_max = topo.edge_v[i];
        let dry_l = c_left >= 0
            && cells.elevation_meters[c_left as usize] >= 0.0
            && cells.waterbody_id[c_left as usize] == -1;
        let dry_r = c_right >= 0
            && cells.elevation_meters[c_right as usize] >= 0.0
            && cells.waterbody_id[c_right as usize] == -1;
        let is_smoothable = dry_l && dry_r;
        let e_idx = edges.len();
        edges.push(BoundaryEdge {
            u_min,
            u_max,
            c_left,
            c_right,
            reg_l,
            reg_r,
            min_reg: reg_l.min(reg_r),
            max_reg: reg_l.max(reg_r),
            is_smoothable,
            is_land_border: is_smoothable,
        });
        adj.entry(u_min).or_default().push(e_idx);
        adj.entry(u_max).or_default().push(e_idx);
    }
}

/// The vertices where a chain must end: where more or fewer than two boundary edges meet, or the two differ in kind.
fn find_junctions(topo: &VoronoiTopology, edges: &[BoundaryEdge], adj: &FxHashMap<i32, Vec<usize>>) -> FxHashSet<i32> {
    let mut junctions: FxHashSet<i32> = FxHashSet::default();
    for (&vid, inc) in adj {
        if inc.len() != 2 {
            junctions.insert(vid);
            continue;
        }
        let e0 = edges[inc[0]];
        let e1 = edges[inc[1]];
        if e0.min_reg != e1.min_reg
            || e0.max_reg != e1.max_reg
            || e0.is_smoothable != e1.is_smoothable
            || e0.is_land_border != e1.is_land_border
            || (e0.is_smoothable && topo.on_map_bound[vid as usize] == 1)
        {
            junctions.insert(vid);
        }
    }
    junctions
}
