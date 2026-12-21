//! Moving the links of a redundant stretch of road onto the other road between its ends.

use crate::gen::road_economy::EdgeSurfacesExt;
use super::{surface_of, surface_rank};
use super::find_upgrade_line::{edge_keys_of, move_link, prune_unused_edges, settle_surfaces, EdgeUsers};
use super::run_paved_step::without_loops;
use super::through_towns_on_the_way::mesh_step;
use crate::core::WorldState;
use crate::gen::land_network::{LandNetwork, RoadSurface};
use crate::gen::road_graph::{road_edge_key, RoadEdgeKey};
use rustc_hash::FxHashSet;

/// A planned move of a link onto other road: link index and its new cells.
struct Move {
    link_idx: usize,
    cells: Vec<usize>,
}

/// The moves that give up one of two roads between the same ends: the links to move, the cells
/// of the road they take, and the edges of the road they give up.
pub(super) struct SwapPlan {
    moves: Vec<Move>,
    take: Vec<usize>,
    give: Vec<RoadEdgeKey>,
}

impl SwapPlan {
    /// Raises the road taken to `surface`, moves the links, and lets the road given up fall
    /// back to what its remaining links need.
    pub(super) fn apply(self, state: &WorldState, net: &mut LandNetwork, users: &mut EdgeUsers, surface: RoadSurface) {
        let take = self.take;
        for q in 0..take.len() - 1 {
            let ek = road_edge_key(take[q], take[q + 1]);
            if surface_rank(net.surface_of_edge.surface(&ek).unwrap_or(RoadSurface::Trail)) < surface_rank(surface) {
                net.surface_of_edge.set(ek, surface);
            }
        }
        // `before`: a Set of keys (insertion order kept for settleSurfaces' `wanted`).
        let mut before: Vec<RoadEdgeKey> = Vec::new();
        let mut before_seen: FxHashSet<RoadEdgeKey> = FxHashSet::default();
        for key in self.give {
            if before_seen.insert(key) {
                before.push(key);
            }
        }
        for m in self.moves {
            for key in edge_keys_of(&net.links[m.link_idx].cells) {
                if before_seen.insert(key) {
                    before.push(key);
                }
            }
            move_link(users, net, m.link_idx, m.cells);
        }
        settle_surfaces(net, &before, Some(users));
        prune_unused_edges(state, net, &before, Some(users));
    }
}

/// A stretch of road (edges `own`, of `surface`) and the other road `alt` between its ends.
pub(super) struct StretchSwap<'a> {
    pub(super) state: &'a WorldState,
    pub(super) settlement_cells: &'a FxHashSet<usize>,
    pub(super) net: &'a LandNetwork,
    pub(super) users: &'a EdgeUsers,
    pub(super) own: &'a FxHashSet<RoadEdgeKey>,
    pub(super) surface: RoadSurface,
    pub(super) alt: &'a [usize],
}

impl StretchSwap<'_> {
    /// True when `town` keeps road of the stretch's surface, off the stretch, that a link other
    /// than `except` uses.
    fn spur_stays(&self, town: usize, except: u32) -> bool {
        let Some(nbs) = self.net.road_graph.node_neighbors.get(&town) else { return false };
        for &nb in nbs.iter() {
            let ek = road_edge_key(town, nb);
            if self.own.contains(&ek)
                || surface_rank(self.net.surface_of_edge.surface(&ek).unwrap_or(RoadSurface::Trail)) < surface_rank(self.surface)
            {
                continue;
            }
            if let Some(u) = self.users.users_of.get(&ek) {
                if u.iter().any(|&id| id != except) {
                    return true;
                }
            }
        }
        false
    }

    fn all_paved(&self, line: &[usize]) -> bool {
        let (own, surface, alt) = (self.own, self.surface, self.alt);
        (1..line.len()).all(|q| {
            let c = line[q];
            let ek = road_edge_key(line[q - 1], c);
            (if own.contains(&ek) { surface } else { surface_of(self.net, line[q - 1], c) }) == RoadSurface::PavedRoad
                || (alt.contains(&line[q - 1]) && alt.contains(&c) && surface == RoadSurface::PavedRoad)
        })
    }

    fn passes_next(&self, line: &[usize], town: usize) -> bool {
        line.len() >= 2 && line[1..line.len() - 1].iter().any(|&c| mesh_step(self.state, c, town).is_some())
    }

    /// The moves that take every link using the whole of `give` onto `take` instead, or `None`
    /// when a link cannot move or would leave a settlement it serves.
    fn plan_moves(&self, give: &[usize], take: &[usize]) -> Option<Vec<Move>> {
        let users = self.users;
        let give_keys = edge_keys_of(give);
        let us = users.users_of.get(&give_keys[0])?;
        let mut whole: Vec<u32> = us
            .iter()
            .copied()
            .filter(|id| give_keys.iter().all(|key| users.users_of.get(key).is_some_and(|s| s.contains(id))))
            .collect();
        if whole.is_empty() {
            return None;
        }
        let mut out: Vec<Move> = Vec::new();
        whole.sort_unstable();
        for id in whole {
            let ui = users.link_by_id[&id];
            let user_cells = &self.net.links[ui].cells;
            let i = user_cells.iter().position(|&c| c == give[0]);
            let j = user_cells.iter().position(|&c| c == give[give.len() - 1]);
            let (Some(i), Some(j)) = (i, j) else { return None };
            if (i as i64 - j as i64).unsigned_abs() as usize != give.len() - 1 {
                return None;
            }
            let lo = i.min(j);
            let hi = i.max(j);
            let middle: Vec<usize> = if i < j { take.to_vec() } else { take.iter().rev().copied().collect() };
            let mut joined: Vec<usize> = user_cells[..lo].to_vec();
            joined.extend_from_slice(&middle);
            joined.extend_from_slice(&user_cells[hi + 1..]);
            let moved = without_loops(&joined);
            let kept: FxHashSet<usize> = moved.iter().copied().collect();
            let dropped: Vec<usize> =
                user_cells.iter().copied().filter(|c| self.settlement_cells.contains(c) && !kept.contains(c)).collect();
            if dropped
                .iter()
                .any(|&town| !self.spur_stays(town, id) || (self.all_paved(&moved) && self.passes_next(&moved, town)))
            {
                return None;
            }
            out.push(Move { link_idx: ui, cells: moved });
        }
        Some(out)
    }

    /// Plans giving up `stretch` (edges `keys`) for the other road; failing that, giving up the
    /// other road for the stretch when both have the same surface.
    pub(super) fn plan(&self, stretch: &[usize], keys: &[RoadEdgeKey]) -> Option<SwapPlan> {
        let alt = self.alt;
        let mut moves = self.plan_moves(stretch, alt);
        let mut take: &[usize] = alt;
        let mut give: Vec<RoadEdgeKey> = keys.to_vec();
        if moves.is_none() {
            let alt_keys = edge_keys_of(alt);
            let same_surface = alt_keys
                .iter()
                .all(|key| self.net.surface_of_edge.surface(key) == Some(self.surface) && !self.net.pinned_edges.contains(key));
            let reverse = if same_surface { self.plan_moves(alt, stretch) } else { None };
            reverse.as_ref()?;
            moves = reverse;
            take = stretch;
            give = alt_keys;
        }
        let moves = moves.unwrap();
        let take: Vec<usize> = take.to_vec();
        Some(SwapPlan { moves, take, give })
    }
}
