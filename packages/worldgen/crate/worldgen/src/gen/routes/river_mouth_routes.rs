//! River-to-mouth-harbor and river-to-sea trade routes over the full river graph.

use super::emit_sea_route::{pair_key_for, RoutesEmitSeaRoute};
use super::river_mouth_exit::RiverMouthExit;
use super::resolve_settlement_harbor::resolve_settlement_harbor;
use super::river_graph::RiverNavigation;
use super::river_graph_snap::{find_mouth_port_along_reach, SnappedSettlement};
use super::river_mouth_link::{append_mouth_to_harbor_connector, append_river_span_thalweg, MouthDock};
use super::river_mouth_sea_link::connect_mouth_to_sea_harbor;
use crate::core::{River, RouteMedium, RouteTraffic, Settlement};
use crate::core::geo::haversine_meters;

/// The final reach of an ocean-draining river that a route travels to reach the sea.
struct MouthReach<'a> {
    rv: &'a River,
    /// Vertex where the route joins this river.
    start_vi: usize,
    /// Last river vertex before the ocean exit.
    end_vi: usize,
    exit: RiverMouthExit,
}

impl<'s> RiverNavigation<'s, '_> {
    /// Walks downstream from a snapped settlement (tributary -> parent trunk) to an ocean-draining
    /// river, appending the tributary thalwegs to `full_coords`. Returns that river's index and
    /// the vertex where the walk joined it; `None` when a waterfall or narrow span halts it.
    fn walk_to_ocean_river(&self, sn: &SnappedSettlement<'s>, full_coords: &mut Vec<f32>) -> Option<(usize, usize)> {
        let mut cur_ri = sn.river_idx;
        let mut cur_vi = sn.vertex_idx;
        let mut hops = 0usize;

        while hops < 6 {
            hops += 1;
            let rv = &self.state.rivers[cur_ri];
            let end_vi = (rv.coordinates.len() / 2).saturating_sub(1);
            if self.is_blocked_between(rv.id, cur_vi, end_vi) || !self.is_span_navigable(rv, cur_vi, end_vi) {
                break;
            }
            if rv.mouth_waterbody_id == 0 {
                return Some((cur_ri, cur_vi));
            }
            if rv.mouth_waterbody_id == -1 {
                if let (Some(pid), Some(p_vi)) = (rv.parent_river_id, rv.confluence_vertex_index) {
                    append_river_span_thalweg(rv, cur_vi, end_vi, self.r, full_coords);
                    let Some((parent_ri, parent_vi)) = self.confluence_on_parent(pid, p_vi) else { break };
                    cur_ri = parent_ri;
                    cur_vi = parent_vi;
                    continue;
                }
            }
            break;
        }
        None
    }
}

/// The vertex of the mouth reach nearest to `dock_pt` (the reach's end when none is nearer).
fn nearest_reach_vertex(reach: &MouthReach, dock_pt: [f64; 2], r: f64) -> usize {
    let mut dock_vi = reach.end_vi;
    let mut best_d = f64::INFINITY;
    for vi in reach.start_vi..=reach.end_vi {
        let d = haversine_meters(
            dock_pt[0],
            dock_pt[1],
            reach.rv.coordinates[vi * 2] as f64,
            reach.rv.coordinates[vi * 2 + 1] as f64,
            r,
        );
        if d < best_d {
            best_d = d;
            dock_vi = vi;
        }
    }
    dock_vi
}

/// Emits the river route from `s` to mouth port `mp`, docking at point `dock_k` of `full_coords`
/// and continuing to the port's sea harbor.
fn emit_route_to_mouth_port<'s>(
    nav: &RiverNavigation<'s, '_>,
    part: &mut RoutesEmitSeaRoute<'s>,
    s: &'s Settlement,
    (mp, dock_k): (&'s Settlement, usize),
    reach: &MouthReach,
    full_coords: &[f32],
) {
    let state = nav.state;
    let r_key = pair_key_for(RouteMedium::River, s.id as i64, mp.id as i64);
    if part.connected_pairs.contains(&r_key) {
        return;
    }
    let trim_len = ((dock_k + 1) * 2).min(full_coords.len()).max(4);
    let mut route_coords = full_coords[..trim_len].to_vec();
    if let Some(mp_harbor) = resolve_settlement_harbor(state, mp, Some(&mut part.harbor_cache)) {
        let dock_pt = [
            route_coords[route_coords.len() - 2] as f64,
            route_coords[route_coords.len() - 1] as f64,
        ];
        let dock_vi = nearest_reach_vertex(reach, dock_pt, nav.r);
        append_mouth_to_harbor_connector(
            state,
            part,
            MouthDock { river: reach.rv, dock_vi, exit: &reach.exit },
            mp,
            &mp_harbor,
            &mut route_coords,
        );
    }
    let traffic = RouteTraffic { trade: 0.85, administrative: 0.32, pilgrimage: 0.22, military: 0.25 };
    part.push_river_route(s, mp, route_coords, traffic);
}

/// Emits the river trade route from one snapped settlement down to the sea: to a harbor near the
/// river mouth when there is one, otherwise onward by ocean lane to the nearest port.
pub(super) fn emit_river_mouth_route<'s>(
    nav: &mut RiverNavigation<'s, '_>,
    part: &mut RoutesEmitSeaRoute<'s>,
    harbors: &[&'s Settlement],
    sn: &SnappedSettlement<'s>,
) {
    let state = nav.state;
    let s = sn.settlement;
    let mut full_coords: Vec<f32> = Vec::new();
    let Some((mouth_ri, mouth_start_vi)) = nav.walk_to_ocean_river(sn, &mut full_coords) else { return };
    let mouth_rv = &state.rivers[mouth_ri];
    let Some(mouth_exit) = nav.mouth_exit(mouth_ri, s.cell_id as usize) else { return };
    let end_vi = mouth_exit.river_end_idx.min((mouth_rv.coordinates.len() / 2).saturating_sub(1));
    if mouth_start_vi <= end_vi {
        append_river_span_thalweg(mouth_rv, mouth_start_vi, end_vi, nav.r, &mut full_coords);
    }
    if full_coords.len() < 4 {
        return;
    }

    let mouth_port = find_mouth_port_along_reach(
        harbors,
        s.id,
        &mouth_exit,
        &full_coords,
        nav.rme.max_mouth_port_snap_meters,
        nav.r,
    );

    if let Some(port_and_dock) = mouth_port {
        let reach = MouthReach { rv: mouth_rv, start_vi: mouth_start_vi, end_vi, exit: mouth_exit };
        emit_route_to_mouth_port(nav, part, s, port_and_dock, &reach, &full_coords);
    } else {
        connect_mouth_to_sea_harbor(state, part, nav.rme, s, harbors, &mouth_exit, &full_coords);
    }
}
