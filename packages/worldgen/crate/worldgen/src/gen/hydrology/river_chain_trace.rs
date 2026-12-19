//! Source drainage-order ranking and atomic-ownership downhill cell-chain tracing for `river_evolution.rs`.

use super::cell_runoff::HydrologyCellRunoff;
use super::major_basins::HydrologyMajorBasins;
use crate::core::{MeshGraph, WorldState};
use crate::gen::spline::Point2D;
use crate::gen::voronoi_geom::get_shared_voronoi_edge;
use rustc_hash::FxHashSet;

pub struct TracedRiverChain {
    pub raw_chain: Vec<usize>,
    pub mouth_wid: i32,
    pub terminal_pt: Option<Point2D>,
    pub terminal_flux: f64,
    pub hit_confluence: bool,
    pub candidate_parent_id: Option<u32>,
    pub confluence_approx_target: Option<Point2D>,
}

/// Sorts river sources descending by downstream mouth flux, path hops, and filled elevation so
/// continental trunks claim main valleys before tributaries.
pub fn rank_river_sources(
    state: &WorldState,
    mb: &HydrologyMajorBasins,
    cr: &HydrologyCellRunoff,
) -> Vec<(usize, f64, usize, f64)> {
    let n = mb.n;
    let mut source_ranks: Vec<(usize, f64, usize, f64)> = cr
        .sources
        .iter()
        .map(|&src| {
            let mut cur = src as i32;
            let mut max_q = state.cells.runoff_flux[src] as f64;
            let mut hops = 0usize;
            while cur >= 0 && hops < n {
                let u = cur as usize;
                if state.cells.waterbody_id[u] != -1 || (state.cells.elevation_meters[u] as f64) < 0.0 {
                    break;
                }
                max_q = max_q.max(state.cells.runoff_flux[u] as f64);
                cur = cr.downhill[u];
                hops += 1;
            }
            (src, max_q, hops, mb.filled[src])
        })
        .collect();
    source_ranks.sort_by(|a, b| {
        b.1.total_cmp(&a.1)
            .then_with(|| b.2.cmp(&a.2))
            .then_with(|| b.3.total_cmp(&a.3))
            .then_with(|| a.0.cmp(&b.0))
    });
    source_ranks
}

/// Traces downhill from `src` without mutating `cr.cell_owner_river_id` (ownership is committed
/// atomically ONLY after the river passes every geometric acceptance check).
pub fn trace_river_cell_chain(state: &WorldState, cr: &HydrologyCellRunoff, src: usize, n: usize) -> TracedRiverChain {
    let mesh = &state.mesh;
    let cells = &state.cells;
    let mut chain = TracedRiverChain {
        raw_chain: Vec::new(),
        mouth_wid: -1,
        terminal_pt: None,
        terminal_flux: cells.runoff_flux[src] as f64,
        hit_confluence: false,
        candidate_parent_id: None,
        confluence_approx_target: None,
    };
    let mut local_seen: FxHashSet<usize> = FxHashSet::default();
    let mut cur: i64 = src as i64;
    let mut guard = 0usize;

    if cr.cell_owner_river_id[src] != 0 {
        // Lake outlet whose sill cell is already owned by a passing trunk: join that trunk directly.
        chain.raw_chain.push(src);
        chain.mouth_wid = -1;
        chain.hit_confluence = true;
        chain.candidate_parent_id = Some(cr.cell_owner_river_id[src]);
        chain.confluence_approx_target = Some([mesh.cell_lon[src] as f64, mesh.cell_lat[src] as f64]);
    } else {
        while cur >= 0
            && cells.waterbody_id[cur as usize] == -1
            && cells.elevation_meters[cur as usize] as f64 >= 0.0
            && guard < n
        {
            guard += 1;
            let cu = cur as usize;
            if !local_seen.insert(cu) {
                break;
            }
            chain.raw_chain.push(cu);

            let nxt = cr.downhill[cu];
            if nxt < 0 {
                break;
            }
            if chain.ends_before(state, cr, cu, nxt as usize) {
                break;
            }
            cur = nxt as i64;
        }
    }
    chain
}

/// Where a river passes from cell `a` to cell `b`: the middle of their shared edge, or halfway
/// between the two cell centres when they share none.
fn midpoint_or_avg(mesh: &MeshGraph, a: usize, b: usize) -> Point2D {
    match get_shared_voronoi_edge(mesh, a, b) {
        Some(edge) => edge.midpoint,
        None => [
            (mesh.cell_lon[a] as f64 + mesh.cell_lon[b] as f64) * 0.5,
            (mesh.cell_lat[a] as f64 + mesh.cell_lat[b] as f64) * 0.5,
        ],
    }
}

impl TracedRiverChain {
    /// Ends the chain at cell `cu` if the next cell `nx` is a lake, the sea, or already owned by
    /// another river; returns whether it ended.
    fn ends_before(&mut self, state: &WorldState, cr: &HydrologyCellRunoff, cu: usize, nx: usize) -> bool {
        let mesh = &state.mesh;
        let cells = &state.cells;
        let nxt_wid = cells.waterbody_id[nx];
        if nxt_wid >= 1 {
            self.mouth_wid = nxt_wid;
            self.terminal_pt = Some(midpoint_or_avg(mesh, cu, nx));
            self.terminal_flux = cells.runoff_flux[cu] as f64;
            return true;
        }
        if nxt_wid == 0 || (cells.elevation_meters[nx] as f64) < 0.0 {
            self.mouth_wid = 0;
            self.terminal_pt = Some(midpoint_or_avg(mesh, cu, nx));
            self.terminal_flux = cells.runoff_flux[cu] as f64;
            return true;
        }
        let owner_id = cr.cell_owner_river_id[nx];
        if owner_id != 0 {
            // NEVER push parent cell `nx` onto tributary `raw_chain` (keeps pure `Q_trib_own`)!
            self.mouth_wid = -1;
            self.hit_confluence = true;
            self.candidate_parent_id = Some(owner_id);
            self.confluence_approx_target = Some([mesh.cell_lon[nx] as f64, mesh.cell_lat[nx] as f64]);
            self.terminal_pt = Some(midpoint_or_avg(mesh, cu, nx));
            self.terminal_flux = cells.runoff_flux[cu] as f64;
            return true;
        }
        false
    }
}
