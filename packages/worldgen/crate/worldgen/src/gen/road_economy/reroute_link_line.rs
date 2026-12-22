//! Stretch-level rerouting onto existing roads (`LinkLine`) split out of `reroute_onto_existing_road.rs`.

use crate::gen::road_economy::EdgeSurfacesExt;
use super::{surface_rank, REDUNDANT_DETOUR_RATIO};
use super::consolidate_redundant_roads::trace_back;
use super::find_upgrade_line::{move_link, prune_unused_edges, settle_surfaces, EdgeUsers};
use super::reroute_onto_existing_road::Reroute;
use super::run_paved_step::without_loops;
use super::through_towns_on_the_way::pop_cell;
use crate::gen::land_network::{LandNetwork, RoadSurface};
use crate::gen::road_graph::{road_edge_key, RoadEdgeKey};
use rustc_hash::FxHashSet;

/// One link's line as the pass looks at it: its cells and edge keys, its lowest surface `tier`
/// and its length.
pub(super) struct LinkLine<'a> {
    pub(super) pass: &'a Reroute<'a>,
    pub(super) li: usize,
    pub(super) link_id: u32,
    pub(super) cells: &'a [usize],
    pub(super) keys: &'a [RoadEdgeKey],
    pub(super) prefix_km: &'a [f64],
    pub(super) tier: RoadSurface,
    pub(super) line_km: f64,
}

impl LinkLine<'_> {
    /// The stretches `[i, j]` (cell positions) of the run of cells `run_start..=run_end` that
    /// start and end at the run's ends (unless `junctions_only`) or at junctions with other road:
    /// longest first.
    pub(super) fn stretches_of_run(&self, net: &LandNetwork, run_start: usize, run_end: usize, junctions_only: bool) -> Vec<[usize; 2]> {
        let cells = self.cells;
        let junction_tier = if self.tier == RoadSurface::Trail { RoadSurface::UnpavedRoad } else { self.tier };
        let run_keys = &self.keys[run_start..run_end];
        let run_set: Option<FxHashSet<RoadEdgeKey>> = (run_keys.len() > 6).then(|| run_keys.iter().copied().collect());
        let in_run = |ek: &RoadEdgeKey| match &run_set {
            Some(s) => s.contains(ek),
            None => run_keys.contains(ek),
        };
        let at_junction = |net: &LandNetwork, q: usize| -> bool {
            if let Some(nbs) = net.road_graph.node_neighbors.get(&cells[q]) {
                for &nb in nbs.iter() {
                    let ek = road_edge_key(cells[q], nb);
                    if !in_run(&ek)
                        && surface_rank(net.surface_of_edge.surface(&ek).unwrap_or(RoadSurface::Trail))
                            >= surface_rank(junction_tier)
                    {
                        return true;
                    }
                }
            }
            false
        };
        let mut cuts: Vec<usize> = Vec::new();
        for q in run_start..=run_end {
            if (!junctions_only && (q == run_start || q == run_end)) || at_junction(net, q) {
                cuts.push(q);
            }
        }
        if cuts.len() < 2 {
            return Vec::new();
        }
        let mut stretches: Vec<[usize; 2]> = Vec::new();
        for a in 0..cuts.len() {
            for b in a + 1..cuts.len() {
                stretches.push([cuts[a], cuts[b]]);
            }
        }
        stretches.sort_by_key(|s| (std::cmp::Reverse(s[1] - s[0]), s[0]));
        stretches
    }

    /// True when `cell` has at least one neighbor edge not matching `is_own` at or above `min_rank`.
    fn has_usable_road_edge(net: &LandNetwork, cell: usize, min_rank: u8, is_own: &impl Fn(&RoadEdgeKey) -> bool) -> bool {
        net.road_graph.node_neighbors.get(&cell).is_some_and(|nbs| {
            nbs.iter().any(|&nb| {
                let ek = road_edge_key(cell, nb);
                !is_own(&ek) && surface_rank(net.surface_of_edge.surface(&ek).unwrap_or(RoadSurface::Trail)) >= min_rank
            })
        })
    }

    /// The shortest way from `from` to `to`, of at most `limit` km, over road of `min_tier`
    /// or better that is not the run's own.
    fn alternative_road(
        &self,
        net: &LandNetwork,
        run_keys: &[RoadEdgeKey],
        min_tier: RoadSurface,
        (from, to): (usize, usize),
        limit: f64,
    ) -> Option<Vec<usize>> {
        let min_rank = surface_rank(min_tier);
        let run_set: Option<FxHashSet<RoadEdgeKey>> = (run_keys.len() > 6).then(|| run_keys.iter().copied().collect());
        let is_own = |ek: &RoadEdgeKey| match &run_set {
            Some(s) => s.contains(ek),
            None => run_keys.contains(ek),
        };
        if !Self::has_usable_road_edge(net, from, min_rank, &is_own) || !Self::has_usable_road_edge(net, to, min_rank, &is_own) {
            return None;
        }
        let spatial = &self.pass.spatial;
        let heur_scale = self.pass.state.meta.planet_radius_meters * 0.999 / 1000.0;
        let heur = |c: usize| -> f64 { if c == to { 0.0 } else { spatial.chord_meters(c, to, heur_scale) } };
        if heur(from) > limit {
            return None;
        }
        crate::dense::with_f64_map(|best| {
            crate::dense::with_usize_map(|prev| {
                best.insert(from, 0.0);
                let mut heap = self.pass.heap.borrow_mut();
                heap.clear();
                heap.push(from as u32, heur(from));
                let mut reached = false;
                while let Some((c, f_key)) = pop_cell(&mut heap) {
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
                        let ek = road_edge_key(c, nb);
                        if is_own(&ek) || surface_rank(net.surface_of_edge.surface(&ek).unwrap_or(RoadSurface::Trail)) < min_rank {
                            continue;
                        }
                        let d = g_c + self.pass.km(c, nb);
                        let h = heur(nb);
                        if d + h > limit || d >= best.get(nb).unwrap_or(f64::INFINITY) {
                            continue;
                        }
                        best.insert(nb, d);
                        prev.insert(nb, c);
                        heap.push(nb as u32, d + h);
                    }
                }
                reached.then(|| trace_back(prev, from, to))
            })
        })
    }

    /// True when giving up edges `start..=e` would leave a settlement on them, not among the
    /// cells `kept`, with no road of the line's tier that another link uses.
    fn strands_a_town(&self, net: &LandNetwork, users: &EdgeUsers, run_keys: &[RoadEdgeKey], kept: &FxHashSet<usize>, (start, e): (usize, usize)) -> bool {
        let (tier, link_id) = (self.tier, self.link_id);
        self.cells[start + 1..e + 1].iter().any(|&town| {
            if !self.pass.settlement_cells.contains(&town) || kept.contains(&town) {
                return false;
            }
            if let Some(nbs) = net.road_graph.node_neighbors.get(&town) {
                for &nb in nbs.iter() {
                    let ek = road_edge_key(town, nb);
                    if run_keys.contains(&ek)
                        || surface_rank(net.surface_of_edge.surface(&ek).unwrap_or(RoadSurface::Trail))
                            < surface_rank(tier)
                    {
                        continue;
                    }
                    if users.users_of.get(&ek).is_some_and(|s| s.iter().any(|&id| id != link_id)) {
                        return false;
                    }
                }
            }
            true
        })
    }

    /// tryStretch(start, e): give up edges start..=e of the line for other road, if allowed.
    pub(super) fn try_stretch(&self, net: &mut LandNetwork, users: &mut EdgeUsers, start: usize, e: usize) -> bool {
        let (cells, keys) = (self.cells, self.keys);
        let run_keys = &keys[start..=e];
        let (from, to) = (cells[start], cells[e + 1]);
        let run_km = self.prefix_km[e + 1] - self.prefix_km[start];
        let mut min_tier = RoadSurface::UnpavedRoad;
        let mut stretch_is_all_trail = true;
        for key in run_keys {
            let sf = net.surface_of_edge.surface(key).unwrap_or(RoadSurface::Trail);
            if sf != RoadSurface::Trail {
                stretch_is_all_trail = false;
            }
            if surface_rank(sf) > surface_rank(min_tier) {
                min_tier = sf;
            }
        }
        let alt_limit = [REDUNDANT_DETOUR_RATIO * run_km, self.pass.small_loop_km - run_km, 0.0]
            .iter()
            .copied()
            .fold(f64::NEG_INFINITY, f64::max);
        let limit = alt_limit * (1.0 + 1e-12);
        if !(limit > 0.0) || from == to {
            return false;
        }
        let Some(alt) = self.alternative_road(net, run_keys, min_tier, (from, to), limit) else { return false };
        let mut alt_km = 0.0;
        for q in 0..alt.len() - 1 {
            alt_km += self.pass.km(alt[q], alt[q + 1]);
        }
        let mut joined: Vec<usize> = cells[..start].to_vec();
        joined.extend_from_slice(&alt);
        joined.extend_from_slice(&cells[e + 2..]);
        let next = without_loops(&joined);
        let mut next_km = 0.0;
        for q in 0..next.len() - 1 {
            next_km += self.pass.km(next[q], next[q + 1]);
        }
        let is_small_trail_loop = stretch_is_all_trail && run_km + alt_km <= self.pass.small_loop_km * (1.0 + 1e-12);
        let max_line_ratio = if is_small_trail_loop { 1.75 } else { REDUNDANT_DETOUR_RATIO };
        if next_km > max_line_ratio * self.line_km * (1.0 + 1e-12) {
            return false;
        }
        let kept: FxHashSet<usize> = next.iter().copied().collect();
        let stranded = self.strands_a_town(net, users, run_keys, &kept, (start, e));
        if stranded || next[0] != cells[0] || next[next.len() - 1] != cells[cells.len() - 1] {
            return false;
        }
        move_link(users, net, self.li, next);
        settle_surfaces(net, keys, Some(users));
        prune_unused_edges(self.pass.state, net, keys, Some(users));
        true
    }
}
