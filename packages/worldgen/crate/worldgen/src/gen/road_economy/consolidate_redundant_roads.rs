//! The cells from `from` to `to` along a search's `prev` links.

use crate::gen::road_economy::EdgeSurfacesExt;
pub use super::bend_lines::{bend_lines_through_towns, median_dry_edge_km, SMALL_LOOP_EDGES};
use super::{surface_rank, REDUNDANT_DETOUR_RATIO};
use super::find_upgrade_line::{build_edge_users, edge_keys_of, EdgeUsers};
use super::run_paved_step::links_by_id;
use super::stretch_swap::StretchSwap;
use super::through_towns_on_the_way::pop_cell;
use crate::core::WorldState;
use crate::dense::DenseMap;
use crate::gen::land_network::{build_cost, LandNetwork, RoadSurface};
use crate::gen::min_heap::MinHeap;
use crate::gen::road_graph::{get_route_spatial_cache, half_edge_index, road_edge_key, RoadEdgeKey, RouteSpatialCache};
use rustc_hash::FxHashSet;
use std::rc::Rc;

/// The cells from `from` to `to` along a search's `prev` links.
pub(super) fn trace_back(prev: &DenseMap<usize>, from: usize, to: usize) -> Vec<usize> {
    let mut alt = vec![to];
    while alt[alt.len() - 1] != from {
        alt.push(prev.get(alt[alt.len() - 1]).unwrap());
    }
    alt.reverse();
    alt
}

/// The lowest id among the links that use edge `key`.
fn lowest_user(users: &EdgeUsers, key: &RoadEdgeKey) -> f64 {
    let mut low = f64::INFINITY;
    for &id in users.users_of[key].iter() {
        if (id as f64) < low {
            low = id as f64;
        }
    }
    low
}

/// What the pass reads from the world for every stretch of road.
struct Consolidation<'a> {
    state: &'a WorldState,
    spatial: Rc<RouteSpatialCache>,
    settlement_cells: FxHashSet<usize>,
    is_settlement: Vec<u8>,
    river_threshold: f64,
    heap: std::cell::RefCell<MinHeap>,
}

impl Consolidation<'_> {
    fn km(&self, u: usize, v: usize) -> f64 {
        self.spatial.half_edge_dist_meters[half_edge_index(self.state, u, v)] as f64 / 1000.0
    }

    /// True when a line's stretch ends at its cell `k`: at the line's end, at a settlement, or
    /// where the surface or the lowest-numbered link using the road changes.
    fn is_stretch_end(&self, net: &LandNetwork, users: &EdgeUsers, cells: &[usize], cell_keys: &[RoadEdgeKey], k: usize) -> bool {
        k == 0
            || k == cells.len() - 1
            || self.settlement_cells.contains(&cells[k])
            || {
                let before = &cell_keys[k - 1];
                let after = &cell_keys[k];
                net.surface_of_edge.surface(before).unwrap_or(RoadSurface::Trail)
                    != net.surface_of_edge.surface(after).unwrap_or(RoadSurface::Trail)
                    || lowest_user(users, before) != lowest_user(users, after)
            }
    }

    /// Walks link `li` stretch by stretch and gives up the first redundant one. True when one
    /// was given up.
    fn consolidate_link(&self, net: &mut LandNetwork, users: &mut EdgeUsers, li: usize) -> bool {
        let cells = net.links[li].cells.clone();
        let cell_keys = edge_keys_of(&cells);
        let mut start = 0usize;
        let mut k = 1usize;
        while k < cells.len() {
            if !self.is_stretch_end(net, users, &cells, &cell_keys, k) {
                k += 1;
                continue;
            }
            let a = start;
            start = k;
            let stretch = &cells[a..=k];
            let keys = &cell_keys[a..k];
            k += 1;
            if self.give_up_stretch(net, users, stretch, keys) {
                return true;
            }
        }
        false
    }

    /// Gives up `stretch` for other road that joins its ends within the detour limit, moving the
    /// links on it (or, failing that, the links on the other road onto the stretch). True when
    /// road was given up.
    fn give_up_stretch(&self, net: &mut LandNetwork, users: &mut EdgeUsers, stretch: &[usize], keys: &[RoadEdgeKey]) -> bool {
        let surface = net.surface_of_edge.surface(&keys[0]).unwrap_or(RoadSurface::Trail);
        if surface == RoadSurface::Trail {
            return false;
        }
        if keys.iter().any(|key| net.pinned_edges.contains(key)) {
            return false;
        }
        let mut len = 0.0;
        for j in 0..stretch.len() - 1 {
            len += self.km(stretch[j], stretch[j + 1]);
        }
        let from = stretch[0];
        let to = stretch[stretch.len() - 1];
        if from == to {
            return false;
        }
        let limit = REDUNDANT_DETOUR_RATIO * len * (1.0 + 1e-12);
        let own: FxHashSet<RoadEdgeKey> = keys.iter().copied().collect();
        let Some(alt) = self.alternative_road(net, &own, surface, (from, to), limit) else { return false };
        if self.skirts_a_settlement(&alt) {
            return false;
        }
        let swap = StretchSwap {
            state: self.state,
            settlement_cells: &self.settlement_cells,
            net,
            users,
            own: &own,
            surface,
            alt: &alt,
        };
        let Some(plan) = swap.plan(stretch, keys) else { return false };
        plan.apply(self.state, net, users, surface);
        true
    }

    /// True when a road of the stretch's `surface` may run over the edge `c -> nb` of other road.
    fn can_carry(&self, net: &LandNetwork, own: &FxHashSet<RoadEdgeKey>, surface: RoadSurface, c: usize, nb: usize) -> bool {
        let ek = road_edge_key(c, nb);
        let sf = net.surface_of_edge.surface(&ek).unwrap_or(RoadSurface::Trail);
        if own.contains(&ek) || sf == RoadSurface::Trail || net.pinned_edges.contains(&ek) {
            return false;
        }
        if surface_rank(sf) < surface_rank(surface)
            && !build_cost(self.state, c, nb, half_edge_index(self.state, c, nb), surface, self.river_threshold).is_finite()
        {
            return false;
        }
        true
    }

    /// The shortest way from `from` to `to`, of at most `limit` km, over road that is not the
    /// stretch's own.
    fn alternative_road(
        &self,
        net: &LandNetwork,
        own: &FxHashSet<RoadEdgeKey>,
        surface: RoadSurface,
        (from, to): (usize, usize),
        limit: f64,
    ) -> Option<Vec<usize>> {
        let has_entry = net.road_graph.node_neighbors.get(&from).is_some_and(|nbs| {
            nbs.iter().any(|&nb| self.can_carry(net, own, surface, from, nb))
        });
        if !has_entry {
            return None;
        }
        let has_exit = net.road_graph.node_neighbors.get(&to).is_some_and(|nbs| {
            nbs.iter().any(|&nb| self.can_carry(net, own, surface, nb, to))
        });
        if !has_exit {
            return None;
        }
        let heur_scale = self.state.meta.planet_radius_meters * 0.999 / 1000.0;
        let heur = |c: usize| -> f64 {
            if c == to { 0.0 } else { self.spatial.chord_meters(c, to, heur_scale) }
        };
        if heur(from) > limit {
            return None;
        }
        crate::dense::with_f64_map(|best| {
            crate::dense::with_usize_map(|prev| {
                best.insert(from, 0.0);
                let mut heap = self.heap.borrow_mut();
                heap.clear();
                heap.push(from as u32, heur(from));
                let mut reached = false;
                while heap.size() > 0 {
                    let (c, f_key) = pop_cell(&mut heap).unwrap();
                    let g_c = best.get(c).unwrap();
                    if f_key > limit + 1e-9 {
                        break;
                    }
                    if f_key - heur(c) > g_c + 1e-9 {
                        continue;
                    }
                    if c == to {
                        reached = true;
                        break;
                    }
                    let Some(nbs) = net.road_graph.node_neighbors.get(&c) else { continue };
                    for &nb in nbs.iter() {
                        if !self.can_carry(net, own, surface, c, nb) {
                            continue;
                        }
                        let d = g_c + self.km(c, nb);
                        let h = heur(nb);
                        if d + h > limit || d >= best.get(nb).unwrap_or(f64::INFINITY) {
                            continue;
                        }
                        best.insert(nb, d);
                        prev.insert(nb, c);
                        heap.push(nb as u32, d + h);
                    }
                }
                if !reached {
                    return None;
                }
                Some(trace_back(prev, from, to))
            })
        })
    }

    /// True when the other road passes next to a settlement it does not enter.
    fn skirts_a_settlement(&self, alt: &[usize]) -> bool {
        let mesh = &self.state.mesh;
        alt[1..alt.len() - 1].iter().any(|&c| {
            for q in mesh.cell_neighbor_offsets[c] as usize..mesh.cell_neighbor_offsets[c + 1] as usize {
                let nb = mesh.cell_neighbor_ids[q] as usize;
                if self.is_settlement[nb] == 1 && !alt.contains(&nb) {
                    return true;
                }
            }
            false
        })
    }
}

/// Fix round 1, rule 1 after the fact (see the TS). Returns the number of stretches given up.
pub fn consolidate_redundant_roads(state: &WorldState, net: &mut LandNetwork, river_threshold: f64) -> u32 {
    let mut is_settlement = vec![0u8; state.mesh.cell_count as usize];
    for s in &state.settlements {
        is_settlement[s.cell_id as usize] = 1;
    }
    let pass = Consolidation {
        state,
        spatial: get_route_spatial_cache(state),
        settlement_cells: state.settlements.iter().map(|s| s.cell_id as usize).collect(),
        is_settlement,
        river_threshold,
        heap: std::cell::RefCell::new(MinHeap::new()),
    };
    let links = links_by_id(net);
    let mut removed = 0u32;
    let mut users: EdgeUsers = build_edge_users(net);
    let mut changed = true;
    let mut guard = 0usize;
    while changed && guard < 256 {
        guard += 1;
        changed = false;
        for &li in &links {
            if pass.consolidate_link(net, &mut users, li) {
                removed += 1;
                changed = true;
                break;
            }
        }
    }
    removed
}
