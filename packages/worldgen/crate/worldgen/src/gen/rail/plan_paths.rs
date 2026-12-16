//! Port of packages/generator/src/rail/plan-paths.ts.
//!
//! A leg searched over the mesh, and a path tidied: loops out, shared station pairs reused, turns
//! and hooks measured.

use std::cell::RefCell;
use std::rc::Rc;

use crate::gen::det_geo::haversine_meters;
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_world::PlanWorld;

/// `planPaths`'s part.
#[derive(Default)]
pub struct PlanPaths {
    /// `memo.stepMeters` (moved out of the memo for the plan, put back at the end; NaN: not yet worked out).
    pub step_meters: RefCell<Vec<f64>>,
}

impl<'a> Plan<'a> {
    /// `planPaths(args, reportPart, worldPart)`.
    pub fn plan_paths(&mut self) {
        let total = self.args.state.mesh.cell_neighbor_ids.len();
        let sm = self.args.memo.step_meters.take().unwrap_or_else(|| vec![f64::NAN; total]);
        self.paths = PlanPaths { step_meters: RefCell::new(sm) };
    }

    /// `joinedStations(id)`: stations joined to `id` by one stretch of track.
    pub fn joined_stations(&self, id: u32) -> Vec<u32> {
        self.world.joined_of.get(&id).cloned().unwrap_or_default()
    }

    /// `cellMeters(u, v)`.
    #[inline]
    pub fn cell_meters(&self, u: u32, v: u32) -> f64 {
        cell_meters(&self.world, &self.paths, u, v)
    }

    /// `meshRing2(c)`: `railGraph.now.ringOf(c)`.
    #[inline]
    pub fn mesh_ring2(&self, c: u32) -> Rc<[u32]> {
        self.world.rail_graph.ring_of(c)
    }
}

/// `cellMeters(u, v)` on the world and the paths part's kept step lengths.
pub fn cell_meters(world: &PlanWorld<'_>, paths: &PlanPaths, u: u32, v: u32) -> f64 {
    let mesh = &world.state.mesh;
    let r = world.r;
    // Between neighbouring cells (nearly every call) the distance is kept by half-edge.
    let e = mesh.cell_neighbor_offsets[u as usize + 1] as usize;
    let mut he = mesh.cell_neighbor_offsets[u as usize] as usize;
    while he < e {
        if mesh.cell_neighbor_ids[he] != v {
            he += 1;
            continue;
        }
        let mut sm = paths.step_meters.borrow_mut();
        let mut m = sm[he];
        if m.is_nan() {
            m = haversine_meters(
                mesh.cell_lon[u as usize] as f64,
                mesh.cell_lat[u as usize] as f64,
                mesh.cell_lon[v as usize] as f64,
                mesh.cell_lat[v as usize] as f64,
                r,
            );
            sm[he] = m;
        }
        return m;
    }
    haversine_meters(
        mesh.cell_lon[u as usize] as f64,
        mesh.cell_lat[u as usize] as f64,
        mesh.cell_lon[v as usize] as f64,
        mesh.cell_lat[v as usize] as f64,
        r,
    )
}
