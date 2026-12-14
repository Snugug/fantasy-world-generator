//! Source drainage-order ranking and atomic-ownership downhill cell-chain tracing for `step3.rs`.

use super::cell_runoff::HydrologyCellRunoff;
use super::major_basins::HydrologyMajorBasins;
use crate::core::WorldState;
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
    let mut raw_chain: Vec<usize> = Vec::new();
    let mut local_seen: FxHashSet<usize> = FxHashSet::default();
    let mut cur: i64 = src as i64;
    let mut mouth_wid: i32 = -1;
    let mut terminal_pt: Option<Point2D> = None;
    let mut terminal_flux = cells.runoff_flux[src] as f64;
    let mut hit_confluence = false;
    let mut candidate_parent_id: Option<u32> = None;
    let mut confluence_approx_target: Option<Point2D> = None;
    let mut guard = 0usize;

    if cr.cell_owner_river_id[src] != 0 {
        // Lake outlet whose sill cell is already owned by a passing trunk: join that trunk directly.
        raw_chain.push(src);
        mouth_wid = -1;
        hit_confluence = true;
        candidate_parent_id = Some(cr.cell_owner_river_id[src]);
        confluence_approx_target = Some([mesh.cell_lon[src] as f64, mesh.cell_lat[src] as f64]);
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
            raw_chain.push(cu);

            let nxt = cr.downhill[cu];
            if nxt < 0 {
                break;
            }
            let nx = nxt as usize;
            let nxt_wid = cells.waterbody_id[nx];
            let midpoint_or_avg = |a: usize, b: usize| -> Point2D {
                match get_shared_voronoi_edge(mesh, a, b) {
                    Some(edge) => edge.midpoint,
                    None => [
                        (mesh.cell_lon[a] as f64 + mesh.cell_lon[b] as f64) * 0.5,
                        (mesh.cell_lat[a] as f64 + mesh.cell_lat[b] as f64) * 0.5,
                    ],
                }
            };
            if nxt_wid >= 1 {
                mouth_wid = nxt_wid;
                terminal_pt = Some(midpoint_or_avg(cu, nx));
                terminal_flux = cells.runoff_flux[cu] as f64;
                break;
            }
            if nxt_wid == 0 || (cells.elevation_meters[nx] as f64) < 0.0 {
                mouth_wid = 0;
                terminal_pt = Some(midpoint_or_avg(cu, nx));
                terminal_flux = cells.runoff_flux[cu] as f64;
                break;
            }
            let owner_id = cr.cell_owner_river_id[nx];
            if owner_id != 0 {
                // NEVER push parent cell `nx` onto tributary `raw_chain` (keeps pure `Q_trib_own`)!
                mouth_wid = -1;
                hit_confluence = true;
                candidate_parent_id = Some(owner_id);
                confluence_approx_target = Some([mesh.cell_lon[nx] as f64, mesh.cell_lat[nx] as f64]);
                terminal_pt = Some(midpoint_or_avg(cu, nx));
                terminal_flux = cells.runoff_flux[cu] as f64;
                break;
            }
            cur = nxt as i64;
        }
    }

    TracedRiverChain {
        raw_chain,
        mouth_wid,
        terminal_pt,
        terminal_flux,
        hit_confluence,
        candidate_parent_id,
        confluence_approx_target,
    }
}
