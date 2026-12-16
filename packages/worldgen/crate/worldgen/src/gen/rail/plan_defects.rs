//! Port of packages/generator/src/rail/plan-defects.ts.
//!
//! What makes a searched line unfit (it wanders, hooks or doubles back), and the corridor a line is
//! searched in.


use crate::gen::rail::plan::Plan;
use crate::core::MeshGraph;

/// `planDefects`'s part (it keeps no state of its own).
#[derive(Default)]
pub struct PlanDefects {}

impl<'a> Plan<'a> {
    /// `planDefects(reportPart, worldPart, pathsPart)`.
    pub fn plan_defects(&mut self) {
        self.defects = PlanDefects {};
    }

    /// `commit(path)`: lays `path` on the graph and registers it.
    pub fn commit(&mut self, path: &[u32]) {
        let w = &mut self.world;
        w.rail_graph.add_path(path);
        w.register_path(path);
        for &c in path {
            if w.settlement_cells.contains(&c) {
                w.rail_graph.settle_axis(c);
            }
        }
    }

    /// `corridorAround(path, width)`: marks 1 every cell within `width` cells of `path`.
    pub fn corridor_around(&self, path: &[u32], width: f64) -> Vec<u8> {
        corridor_around(&self.args.state.mesh, path, width)
    }
}

/// `corridorAround` on a mesh.
pub fn corridor_around(mesh: &MeshGraph, path: &[u32], width: f64) -> Vec<u8> {
    let mut mask = vec![0u8; mesh.cell_count as usize];
    let mut frontier: Vec<u32> = Vec::new();
    for &c in path {
        if mask[c as usize] == 1 {
            continue;
        }
        mask[c as usize] = 1;
        frontier.push(c);
    }
    let mut ring = 0.0;
    while ring < width {
        let mut next: Vec<u32> = Vec::new();
        for &c in &frontier {
            let e = mesh.cell_neighbor_offsets[c as usize + 1] as usize;
            for k in mesh.cell_neighbor_offsets[c as usize] as usize..e {
                let nb = mesh.cell_neighbor_ids[k];
                if mask[nb as usize] == 1 {
                    continue;
                }
                mask[nb as usize] = 1;
                next.push(nb);
            }
        }
        frontier = next;
        ring += 1.0;
    }
    mask
}
