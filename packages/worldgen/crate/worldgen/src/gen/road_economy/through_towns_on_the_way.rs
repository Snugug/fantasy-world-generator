//! Through towns on the way helpers (`end_polities`, `charge_build_cost`, `link_is_at_least`) for road economy.

use super::{surface_of, surface_rank};
use crate::core::WorldState;
use crate::gen::land_network::{LandLink, LandNetwork, RoadSurface};
use crate::gen::min_heap::MinHeap;
use crate::gen::road_graph::{
    has_dry_cell_crossing, is_dry_land_cell, road_edge_key, RoadEdgeKey, SettlementByCell,
};
use rustc_hash::FxHashSet;
use std::collections::BTreeMap;

pub(crate) use super::road_net_queries::ends_joined_by_road_tracked;
pub use super::road_net_queries::{ends_joined_by_road, network_per_tonne};
pub use super::settlement_cells_cache::{charge_build_cost, end_polities};

/// True when every edge of the link's current line is at `tier` or better.
pub fn link_is_at_least(net: &LandNetwork, link: &LandLink, tier: RoadSurface) -> bool {
    for k in 0..link.cells.len().saturating_sub(1) {
        if surface_rank(surface_of(net, link.cells[k], link.cells[k + 1])) < surface_rank(tier) {
            return false;
        }
    }
    true
}

/// `heap.pop()` as `(cell, key)`.
#[inline]
pub(crate) fn pop_cell(heap: &mut MinHeap) -> Option<(usize, f64)> {
    heap.pop().map(|(id, key)| (id as usize, key))
}

/// Mesh half-edge index from `u` to `v`, or `None` when they are not neighbours.
pub fn mesh_step(state: &WorldState, u: usize, v: usize) -> Option<usize> {
    let mesh = &state.mesh;
    for i in mesh.cell_neighbor_offsets[u] as usize..mesh.cell_neighbor_offsets[u + 1] as usize {
        if mesh.cell_neighbor_ids[i] as usize == v {
            return Some(i);
        }
    }
    None
}

/// What bending a line through the towns beside it reads: the callers' `buildable` and
/// `window_tier` rules, and the settlement cells.
struct TownDetours<'a, B, W> {
    state: &'a WorldState,
    settlement_cells: &'a FxHashSet<usize>,
    buildable: B,
    window_tier: W,
    empty: SettlementByCell<'a>,
}

impl<B, W> TownDetours<'_, B, W>
where
    B: Fn(&LandNetwork, usize, usize, usize, RoadSurface) -> bool,
    W: Fn(&LandNetwork, &[usize], usize, usize) -> Option<RoadSurface>,
{
    /// True when a road of `tier` may step from `u` to its neighbour `v`.
    fn ok(&self, net: &LandNetwork, tier: RoadSurface, u: usize, v: usize) -> bool {
        let state = self.state;
        let Some(i) = mesh_step(state, u, v) else {
            return false;
        };
        if !is_dry_land_cell(state, v) {
            return false;
        }
        if net.road_graph.edges.contains(&road_edge_key(u, v)) {
            return (self.buildable)(net, u, v, i, tier);
        }
        if !has_dry_cell_crossing(state, u, v, &self.empty) {
            return false;
        }
        !net.road_graph.would_cross_existing_at(u, v, i) && (self.buildable)(net, u, v, i, tier)
    }

    /// The settlement cells next to the line `p`, in cell order.
    fn towns_beside(&self, p: &[usize]) -> Vec<usize> {
        let mesh = &self.state.mesh;
        // `near`: a Set, iterated after a numeric sort, so only membership matters.
        let mut near: FxHashSet<usize> = FxHashSet::default();
        for &c in p {
            for i in mesh.cell_neighbor_offsets[c] as usize..mesh.cell_neighbor_offsets[c + 1] as usize {
                let nb = mesh.cell_neighbor_ids[i] as usize;
                if self.settlement_cells.contains(&nb) {
                    near.insert(nb);
                }
            }
        }
        let mut towns: Vec<usize> = near.into_iter().collect();
        towns.sort_unstable();
        towns
    }

    /// Shortest mesh path of at most three steps from `from` to `to` over allowed steps.
    fn leg(&self, net: &LandNetwork, tier: RoadSurface, from: usize, to: usize, avoid: &FxHashSet<usize>) -> Option<Vec<usize>> {
        let mesh = &self.state.mesh;
        let mut frontier: Vec<([usize; 4], usize)> = vec![([from, 0, 0, 0], 1)];
        let mut next: Vec<([usize; 4], usize)> = Vec::new();
        let mut seen: FxHashSet<usize> = FxHashSet::default();
        seen.insert(from);
        for _depth in 0..3 {
            next.clear();
            for &(route, len) in &frontier {
                let c = route[len - 1];
                for i in mesh.cell_neighbor_offsets[c] as usize..mesh.cell_neighbor_offsets[c + 1] as usize {
                    let x = mesh.cell_neighbor_ids[i] as usize;
                    if x == to {
                        if self.ok(net, tier, c, to) {
                            let mut out = Vec::with_capacity(len + 1);
                            out.extend_from_slice(&route[..len]);
                            out.push(to);
                            return Some(out);
                        }
                        continue;
                    }
                    if seen.contains(&x) || avoid.contains(&x) || self.settlement_cells.contains(&x) || !self.ok(net, tier, c, x) {
                        continue;
                    }
                    seen.insert(x);
                    let mut r = route;
                    r[len] = x;
                    next.push((r, len + 1));
                }
            }
            std::mem::swap(&mut frontier, &mut next);
        }
        None
    }

    /// Replaces the line's cells `a..=b` with a way in to `town` and out again, noting the
    /// surface its edges are raised to. False when there is no such way.
    fn bend_window(&self, net: &LandNetwork, p: &mut Vec<usize>, raised: &mut BTreeMap<RoadEdgeKey, RoadSurface>, town: usize, (a, b): (usize, usize)) -> bool {
        let Some(tier) = (self.window_tier)(net, p, a, b) else { return false };
        let mut avoid: FxHashSet<usize> = p.iter().copied().collect();
        let Some(in_leg) = self.leg(net, tier, p[a], town, &avoid) else { return false };
        for &c in &in_leg {
            avoid.insert(c);
        }
        let Some(out_leg) = self.leg(net, tier, town, p[b], &avoid) else { return false };
        let mut leg_cells: Vec<usize> = in_leg.clone();
        leg_cells.extend_from_slice(&out_leg[1..]);
        for q in 0..leg_cells.len() - 1 {
            raised.insert(road_edge_key(leg_cells[q], leg_cells[q + 1]), tier);
        }
        let mut np: Vec<usize> = p[..a].to_vec();
        np.extend_from_slice(&in_leg);
        np.extend_from_slice(&out_leg[1..out_leg.len() - 1]);
        np.extend_from_slice(&p[b..]);
        *p = np;
        true
    }

    /// Bends the line through `town` over the narrowest window of its cells that allows it,
    /// widening the window by up to three cells.
    fn bend_through(&self, net: &LandNetwork, p: &mut Vec<usize>, raised: &mut BTreeMap<RoadEdgeKey, RoadSurface>, town: usize) {
        if p.contains(&town) {
            return;
        }
        let mut adjacent: Vec<usize> = Vec::new();
        for (k, &c) in p.iter().enumerate() {
            if mesh_step(self.state, c, town).is_some() {
                adjacent.push(k);
            }
        }
        if adjacent.is_empty() {
            return;
        }
        let first = adjacent[0] as i64;
        let last = adjacent[adjacent.len() - 1] as i64;
        let mut done = false;
        let mut widen = 0i64;
        while widen <= 3 && !done {
            let mut da = 0i64;
            while da <= widen && !done {
                let a = first - da;
                let b = last + (widen - da);
                da += 1;
                if a < 0 || b > p.len() as i64 - 1 || a == b {
                    continue;
                }
                done = self.bend_window(net, p, raised, town, (a as usize, b as usize));
            }
            widen += 1;
        }
    }
}

/// Fix round 1, rule 2: a line that passes next to a settlement cell without entering it is bent
/// through it (see the TS). `buildable(net, u, v, i, tier)` and `window_tier(net, p, a, b)` read the
/// network as it stands; the crossing check may update `net.road_graph`'s memo.
pub fn through_towns_on_the_way(
    state: &WorldState,
    net: &LandNetwork,
    path: &[usize],
    settlement_cells: &FxHashSet<usize>,
    buildable: impl Fn(&LandNetwork, usize, usize, usize, RoadSurface) -> bool,
    window_tier: impl Fn(&LandNetwork, &[usize], usize, usize) -> Option<RoadSurface>,
) -> (Vec<usize>, BTreeMap<RoadEdgeKey, RoadSurface>) {
    let mut p: Vec<usize> = path.to_vec();
    let mut raised: BTreeMap<RoadEdgeKey, RoadSurface> = BTreeMap::new();
    let detours = TownDetours { state, settlement_cells, buildable, window_tier, empty: BTreeMap::new() };
    for town in detours.towns_beside(&p) {
        detours.bend_through(net, &mut p, &mut raised, town);
    }
    (p, raised)
}
