//! Stretch-level rerouting onto existing roads (`LinkLine`) split out of `reroute_onto_existing_road.rs`.

use crate::gen::road_economy::EdgeSurfacesExt;
use super::{surface_rank, REDUNDANT_DETOUR_RATIO, UPGRADE_SEARCH_BOUND_RATIO};
use super::find_upgrade_line::{move_link, prune_unused_edges, settle_surfaces, EdgeUsers};
use super::reroute_onto_existing_road::{with_reroute_scratch, Reroute};
use super::run_paved_step::without_loops;
use super::through_towns_on_the_way::pop_cell;
use super::upgrade_valid_box::include_cell;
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

/// One search for other road between a stretch's ends: the stretch's own edges, which it may
/// not use (`use_set`: they are in the scratch's `run_set`), the lowest surface code it may run
/// over, where it is going, and how far it may go.
#[derive(Clone, Copy)]
struct AltSearch<'k> {
    run_keys: &'k [RoadEdgeKey],
    use_set: bool,
    min_code: u8,
    to: usize,
    gen: u32,
    limit: f64,
    heur_scale: f64,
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

    #[inline]
    fn trace_prev(prev: &[u32], from: usize, to: usize) -> Vec<usize> {
        let mut alt = vec![to];
        let mut cur = to;
        while cur != from {
            cur = prev[cur] as usize;
            alt.push(cur);
        }
        alt.reverse();
        alt
    }

    /// Offers every neighbour of `c` (reached after `g_c` km) the way through `c`.
    fn relax_alt_neighbors(
        &self,
        sc: &mut super::reroute_onto_existing_road::RerouteScratch,
        net: &LandNetwork,
        search: &AltSearch<'_>,
        c: usize,
        g_c: f64,
    ) {
        let AltSearch { run_keys, use_set, min_code, to, gen, limit, heur_scale } = *search;
        let mesh = &self.pass.state.mesh;
        let edge_he = &net.road_graph.edge_by_half_edge;
        let dist_m = &self.pass.spatial.half_edge_dist_meters;
        let (s, e) = (mesh.cell_neighbor_offsets[c] as usize, mesh.cell_neighbor_offsets[c + 1] as usize);
        for he in s..e {
            if !edge_he[he] || net.surface_of_edge.code_of_he(he) < min_code {
                continue;
            }
            let nb = mesh.cell_neighbor_ids[he] as usize;
            let ek = road_edge_key(c, nb);
            if if use_set { sc.run_set.contains(&ek) } else { run_keys.contains(&ek) } {
                continue;
            }
            let d = g_c + dist_m[he] as f64 / 1000.0;
            let h = if nb == to { 0.0 } else { self.pass.spatial.chord_meters(nb, to, heur_scale) };
            if d + h <= limit && (sc.stamp[nb] != gen || d < sc.best[nb]) {
                sc.stamp[nb] = gen;
                sc.best[nb] = d;
                sc.prev[nb] = c as u32;
                sc.heap.push(nb as u32, d + h);
            }
        }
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
        tracked_box: &mut [f64; 4],
    ) -> Option<Vec<usize>> {
        let min_rank = surface_rank(min_tier);
        let min_code = min_rank + 1;
        let heur_scale = self.pass.state.meta.planet_radius_meters * 0.999 / 1000.0;
        let heur = |c: usize| -> f64 { if c == to { 0.0 } else { self.pass.spatial.chord_meters(c, to, heur_scale) } };
        if heur(from) > limit {
            return None;
        }
        with_reroute_scratch(|sc| {
            if !sc.same_road_component(self.pass.state, net, min_code, from, to) {
                *tracked_box = [-180.0, 180.0, -90.0, 90.0];
                return None;
            }
            let use_set = run_keys.len() > 6;
            if use_set {
                sc.run_set.clear();
                sc.run_set.extend(run_keys.iter().copied());
            }
            let is_own = |ek: &RoadEdgeKey| if use_set { sc.run_set.contains(ek) } else { run_keys.contains(ek) };
            if !Self::has_usable_road_edge(net, from, min_rank, &is_own) || !Self::has_usable_road_edge(net, to, min_rank, &is_own) {
                return None;
            }
            let gen = sc.next_gen();
            sc.stamp[from] = gen;
            sc.best[from] = 0.0;
            sc.heap.clear();
            sc.heap.push(from as u32, heur(from));
            while let Some((c, f_key)) = pop_cell(&mut sc.heap) {
                let g_c = sc.best[c];
                if f_key > limit + 1e-9 {
                    break;
                }
                if f_key - heur(c) > g_c + 1e-9 {
                    continue;
                }
                include_cell(self.pass.state, tracked_box, c);
                if c == to {
                    return Some(Self::trace_prev(&sc.prev, from, to));
                }
                self.relax_alt_neighbors(sc, net, &AltSearch { run_keys, use_set, min_code, to, gen, limit, heur_scale }, c, g_c);
            }
            None
        })
    }

    /// True when giving up edges `start..=e` would leave a settlement on them, not among the
    /// cells `kept`, with no road of the line's tier that another link uses.
    fn strands_a_town(&self, net: &LandNetwork, users: &EdgeUsers, run_keys: &[RoadEdgeKey], kept: &FxHashSet<usize>, (start, e): (usize, usize)) -> bool {
        let (tier, link_id) = (self.tier, self.link_id);
        self.cells[start + 1..e + 1].iter().any(|&town| {
            if self.pass.sett.mask[town] == 0 || kept.contains(&town) {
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

    /// Extended `(REDUNDANT_DETOUR_RATIO, UPGRADE_SEARCH_BOUND_RATIO]` trail reroutes are only
    /// accepted when the trail remnant sits between two consecutive settlements already directly
    /// connected by a paved highway (no intermediate towns on either branch), matching
    /// `find_upgrade_line`'s `UPGRADE_SEARCH_BOUND_RATIO` reuse bound.
    fn allows_extended_trail_bypass(&self, net: &LandNetwork, start: usize, e: usize, alt: &[usize]) -> bool {
        let is_paved = |u: usize, v: usize| {
            net.surface_of_edge.surface(&road_edge_key(u, v)) == Some(RoadSurface::PavedRoad)
        };
        if !alt.windows(2).all(|w| is_paved(w[0], w[1]))
            || self.cells[start + 1..=e].iter().any(|&c| self.pass.sett.mask[c] != 0)
            || alt[1..alt.len() - 1].iter().any(|&c| self.pass.sett.mask[c] != 0)
        {
            return false;
        }
        let mut s_lo = start;
        while s_lo > 0 && self.pass.sett.mask[self.cells[s_lo]] == 0 {
            if !is_paved(self.cells[s_lo - 1], self.cells[s_lo]) {
                return false;
            }
            s_lo -= 1;
        }
        let mut s_hi = e + 1;
        while s_hi + 1 < self.cells.len() && self.pass.sett.mask[self.cells[s_hi]] == 0 {
            if !is_paved(self.cells[s_hi], self.cells[s_hi + 1]) {
                return false;
            }
            s_hi += 1;
        }
        true
    }

    /// tryStretch(start, e): give up edges start..=e of the line for other road, if allowed.
    pub(super) fn try_stretch(&self, net: &mut LandNetwork, users: &mut EdgeUsers, start: usize, e: usize, tracked_box: &mut [f64; 4]) -> bool {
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
        let detour_ratio = if stretch_is_all_trail { UPGRADE_SEARCH_BOUND_RATIO } else { REDUNDANT_DETOUR_RATIO };
        let alt_limit = [detour_ratio * run_km, self.pass.small_loop_km - run_km, 0.0]
            .iter()
            .copied()
            .fold(f64::NEG_INFINITY, f64::max);
        let limit = alt_limit * (1.0 + 1e-12);
        if limit <= 0.0 || limit.is_nan() || from == to {
            return false;
        }
        let Some(alt) = self.alternative_road(net, run_keys, min_tier, (from, to), limit, tracked_box) else { return false };
        let alt_km: f64 = alt.windows(2).map(|w| self.pass.km(w[0], w[1])).sum();
        let base_alt_limit = f64::max(REDUNDANT_DETOUR_RATIO * run_km, self.pass.small_loop_km - run_km);
        if alt_km > base_alt_limit * (1.0 + 1e-12) && !self.allows_extended_trail_bypass(net, start, e, &alt) {
            return false;
        }
        let mut joined: Vec<usize> = cells[..start].to_vec();
        joined.extend_from_slice(&alt);
        joined.extend_from_slice(&cells[e + 2..]);
        let next = without_loops(&joined);
        let next_km: f64 = next.windows(2).map(|w| self.pass.km(w[0], w[1])).sum();
        if next_km > REDUNDANT_DETOUR_RATIO * self.line_km * (1.0 + 1e-12) {
            return false;
        }
        let kept: FxHashSet<usize> = next.iter().copied().collect();
        if self.strands_a_town(net, users, run_keys, &kept, (start, e))
            || next[0] != cells[0]
            || next[next.len() - 1] != cells[cells.len() - 1]
        {
            return false;
        }
        move_link(users, net, self.li, next);
        settle_surfaces(net, keys, users);
        prune_unused_edges(self.pass.state, net, keys, users);
        if !stretch_is_all_trail {
            with_reroute_scratch(|sc| sc.invalidate_comps());
        }
        true
    }
}
