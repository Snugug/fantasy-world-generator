//! Graph-aware river navigation router (`RiverNavigationGraph`):
//! - Traverses navigable tributaries -> parent stems (via `parent_river_id` / `confluence_vertex_index`)
//!   -> ocean estuaries / primary navigable delta channels
//! - Halts navigation cleanly at `blocks_navigation == true` waterfalls
//! - Snaps settlements by distance to `water_polygons` banks OR centerlines (works on 2-4 km estuaries)
//! - Emits both inland-to-inland river trade legs and river-to-harbor / river-to-sea trade routes.

use super::emit_sea_route::RoutesEmitSeaRoute;
use super::river_mouth_exit::{RiverMouthExit, RoutesResolveRiverMouthExitResolveRiverMouthExit};
use super::river_graph_snap::{channel_width_meters, snap_settlements_to_rivers, SnappedSettlement, MIN_NAVIGABLE_RIVER_WIDTH_M};
use super::river_inland_legs::emit_inland_river_leg;
use super::river_mouth_routes::emit_river_mouth_route;
use crate::core::{River, Settlement, WorldState};
use rustc_hash::FxHashMap;

/// Navigability lookups over the river network shared by the route-emitting passes.
pub(super) struct RiverNavigation<'s, 'r> {
    pub(super) state: &'s WorldState,
    pub(super) rme: &'r RoutesResolveRiverMouthExitResolveRiverMouthExit,
    /// `meta.planet_radius_meters`.
    pub(super) r: f64,
    map_w_km: f64,
    river_idx_by_id: FxHashMap<u32, usize>,
    /// Each river_id -> sorted list of navigation-blocking waterfall vertex indices.
    blocked_wf_by_river: FxHashMap<u32, Vec<usize>>,
    /// Snapped settlements per river sorted upstream -> downstream.
    pub(super) settlements_on_river: FxHashMap<usize, Vec<(usize, &'s Settlement)>>,
    /// Mouth exits per ocean-draining river (independent of upstream settlement cell!).
    mouth_exit_cache: FxHashMap<usize, Option<RiverMouthExit>>,
}

impl<'s, 'r> RiverNavigation<'s, 'r> {
    fn new(
        state: &'s WorldState,
        rme: &'r RoutesResolveRiverMouthExitResolveRiverMouthExit,
        snapped: &[SnappedSettlement<'s>],
    ) -> Self {
        let river_idx_by_id: FxHashMap<u32, usize> =
            state.rivers.iter().enumerate().map(|(i, rv)| (rv.id, i)).collect();

        let mut blocked_wf_by_river: FxHashMap<u32, Vec<usize>> = FxHashMap::default();
        if let Some(ref waterfalls) = state.waterfalls {
            for wf in waterfalls {
                if wf.blocks_navigation {
                    blocked_wf_by_river.entry(wf.river_id).or_default().push(wf.vertex_index as usize);
                }
            }
            for list in blocked_wf_by_river.values_mut() {
                list.sort_unstable();
            }
        }

        let mut settlements_on_river: FxHashMap<usize, Vec<(usize, &'s Settlement)>> = FxHashMap::default();
        for sn in snapped {
            settlements_on_river.entry(sn.river_idx).or_default().push((sn.vertex_idx, sn.settlement));
        }
        for list in settlements_on_river.values_mut() {
            list.sort_by_key(|&(vi, _)| vi);
        }

        Self {
            state,
            rme,
            r: state.meta.planet_radius_meters,
            map_w_km: state.meta.params.map_width_km.unwrap_or(3200.0),
            river_idx_by_id,
            blocked_wf_by_river,
            settlements_on_river,
            mouth_exit_cache: FxHashMap::default(),
        }
    }

    /// Whether every vertex of `rv` between `v0` and `v1` is wide enough for barge trade.
    pub(super) fn is_span_navigable(&self, rv: &River, v0: usize, v1: usize) -> bool {
        let lo = v0.min(v1);
        let hi = v0.max(v1);
        for vi in lo..=hi {
            if channel_width_meters(rv, vi, self.map_w_km) < MIN_NAVIGABLE_RIVER_WIDTH_M {
                return false;
            }
        }
        true
    }

    /// Whether a navigation-blocking waterfall lies on `river_id` between the two vertices.
    pub(super) fn is_blocked_between(&self, river_id: u32, v_from: usize, v_to: usize) -> bool {
        let Some(list) = self.blocked_wf_by_river.get(&river_id) else { return false };
        let lo = v_from.min(v_to);
        let hi = v_from.max(v_to);
        list.iter().any(|&wf_v| wf_v > lo && wf_v <= hi)
    }

    /// The (cached) ocean exit of river `ri`, resolved on first use with `hint_cell`.
    pub(super) fn mouth_exit(&mut self, ri: usize, hint_cell: usize) -> Option<RiverMouthExit> {
        let (state, rme) = (self.state, self.rme);
        *self
            .mouth_exit_cache
            .entry(ri)
            .or_insert_with(|| rme.resolve_river_mouth_exit(state, &state.rivers[ri], hint_cell))
    }

    /// Where a tributary continues on its parent stem: `(parent river index, vertex on it)`.
    pub(super) fn confluence_on_parent(&self, parent_river_id: u32, confluence_vertex: u32) -> Option<(usize, usize)> {
        let &parent_ri = self.river_idx_by_id.get(&parent_river_id)?;
        Some((parent_ri, (confluence_vertex as usize).min(self.state.rivers[parent_ri].coordinates.len() / 2 - 1)))
    }
}

/// Builds downstream navigable river routes (inland-to-inland and inland-to-sea/harbor) across
/// the full river network graph while respecting navigation-blocking waterfalls.
pub fn route_river_network<'s>(
    state: &'s WorldState,
    part: &mut RoutesEmitSeaRoute<'s>,
    rme: &RoutesResolveRiverMouthExitResolveRiverMouthExit,
) {
    let nav_q = part.river_threshold * 0.55;

    // 1. Snap non-harbor (and harbor) settlements onto nearest navigable river vertex.
    let ordered: Vec<&'s Settlement> = part.ordered_settlements.clone();
    let harbors: Vec<&'s Settlement> = part.harbors.clone();
    let snapped = snap_settlements_to_rivers(state, &ordered, rme, nav_q);
    let mut nav = RiverNavigation::new(state, rme, &snapped);

    // 2. Emit inland-to-inland river trade legs between consecutive settlements on the same
    //    unblocked navigable reach (including across confluences into parent stems!).
    for sn in &snapped {
        emit_inland_river_leg(&mut nav, part, sn);
    }

    // 3. Emit river-to-mouth-harbor / river-to-sea trade routes traversing the full graph
    //    (tributary -> parent trunk -> estuary/primary delta mouth), halted at blocking waterfalls!
    for sn in &snapped {
        emit_river_mouth_route(&mut nav, part, &harbors, sn);
    }
}
