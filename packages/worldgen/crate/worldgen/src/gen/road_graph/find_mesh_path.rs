//! Port of packages/generator/src/road-graph/find-mesh-path.ts (the part the settlement-ontology
//! stage reaches: `collectSettlementHinterland`, `computeDryLandComponents`).

use super::get_route_spatial_cache::is_dry_land_cell;
use crate::core::WorldState;
use crate::gen::voronoi_geom::get_shared_voronoi_edge;
use fmg_js::JsSet;

/// `{ ring, coastalEdges }`: `ring` is a `Set<number>` (insertion order kept).
pub struct SettlementHinterland {
    pub ring: JsSet<u32>,
    pub coastal_edges: u32,
}

pub fn collect_settlement_hinterland(state: &WorldState, land_comp: &[i32], c0: usize) -> SettlementHinterland {
    let mesh = &state.mesh;
    let cells = &state.cells;
    let comp0 = land_comp[c0];
    let mut ring: JsSet<u32> = fmg_js::collections::js_set();
    ring.insert(c0 as u32);
    let s1 = mesh.cell_neighbor_offsets[c0] as usize;
    let e1 = mesh.cell_neighbor_offsets[c0 + 1] as usize;
    let mut coastal_edges = 0;
    for i in s1..e1 {
        let nb = mesh.cell_neighbor_ids[i] as usize;
        if cells.waterbody_id[nb] == 0 {
            coastal_edges += 1;
        }
        if land_comp[nb] == comp0 && comp0 >= 0 {
            ring.insert(nb as u32);
            let s2 = mesh.cell_neighbor_offsets[nb] as usize;
            let e2 = mesh.cell_neighbor_offsets[nb + 1] as usize;
            for j in s2..e2 {
                let nb2 = mesh.cell_neighbor_ids[j] as usize;
                if land_comp[nb2] == comp0 {
                    ring.insert(nb2 as u32);
                }
            }
        }
    }
    SettlementHinterland { ring, coastal_edges }
}

pub fn compute_dry_land_components(state: &WorldState) -> Vec<i32> {
    let mesh = &state.mesh;
    let n = mesh.cell_count as usize;
    let mut comp = vec![-1i32; n];
    let mut next_comp = 0;
    let mut queue: Vec<usize> = Vec::new();

    for c in 0..n {
        if comp[c] != -1 || !is_dry_land_cell(state, c) {
            continue;
        }
        let id = next_comp;
        next_comp += 1;
        comp[c] = id;
        queue.clear();
        queue.push(c);
        let mut q = 0;
        while q < queue.len() {
            let cur = queue[q];
            q += 1;
            let s = mesh.cell_neighbor_offsets[cur] as usize;
            let e = mesh.cell_neighbor_offsets[cur + 1] as usize;
            for i in s..e {
                let nb = mesh.cell_neighbor_ids[i] as usize;
                if comp[nb] == -1 && is_dry_land_cell(state, nb) && get_shared_voronoi_edge(mesh, cur, nb).is_some() {
                    comp[nb] = id;
                    queue.push(nb);
                }
            }
        }
    }
    comp
}
