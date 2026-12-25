//! The cells from `from` to `to` along a search's `prev` links.

use crate::gen::road_economy::EdgeSurfacesExt;
pub use super::bend_lines::{bend_lines_through_towns, median_dry_edge_km, SMALL_LOOP_EDGES};
use super::{surface_rank, REDUNDANT_DETOUR_RATIO};
use super::find_upgrade_line::{build_edge_users, edge_keys_of, EdgeUsers};
use super::run_paved_step::links_by_id;
use super::stretch_swap::StretchSwap;
use super::through_towns_on_the_way::pop_cell;
use super::upgrade_valid_box::{bbox_of_cells, boxes_overlap, include_cell, union_box, EMPTY_BOX};
use crate::core::WorldState;
use crate::dense::DenseMap;
use crate::gen::land_network::{build_cost, LandNetwork, RoadSurface};
use crate::gen::min_heap::MinHeap;
use crate::gen::road_graph::{get_route_spatial_cache, half_edge_index, road_edge_key, RoadEdgeKey, RouteSpatialCache};
use rustc_hash::FxHashSet;
use std::sync::Arc;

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

/// A link's line as the pass walks it: its cells, its edges, and what has been looked up of each
/// edge so far (its surface and the lowest id among the links using it). The network does not
/// change while a line is walked (the walk ends with the first stretch given up), so each edge is
/// looked up once however many stretch ends are tested against it.
struct LineWalk<'a> {
    cells: &'a [usize],
    keys: &'a [RoadEdgeKey],
    marks: Vec<Option<(RoadSurface, f64)>>,
}

impl LineWalk<'_> {
    /// The surface of the line's edge `k` and the lowest id among the links using it.
    fn mark(&mut self, net: &LandNetwork, users: &EdgeUsers, k: usize) -> (RoadSurface, f64) {
        if let Some(mark) = self.marks[k] {
            return mark;
        }
        let key = &self.keys[k];
        let mark = (net.surface_of_edge.surface(key).unwrap_or(RoadSurface::Trail), lowest_user(users, key));
        self.marks[k] = Some(mark);
        mark
    }
}

/// A road surface with its tier code (its rank plus one).
#[derive(Clone, Copy)]
struct TierSurface {
    surface: RoadSurface,
    code: u8,
}

/// What the pass reads from the world for every stretch of road.
struct Consolidation<'a> {
    state: &'a WorldState,
    spatial: Arc<RouteSpatialCache>,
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
    fn is_stretch_end(&self, net: &LandNetwork, users: &EdgeUsers, line: &mut LineWalk<'_>, k: usize) -> bool {
        k == 0
            || k == line.cells.len() - 1
            || self.is_settlement[line.cells[k]] == 1
            || line.mark(net, users, k - 1) != line.mark(net, users, k)
    }

    /// Walks link `li` stretch by stretch and gives up the first redundant one. Returns the
    /// bounding box of modified cells when one was given up, or the visited bounding box when none was.
    fn consolidate_link(&self, net: &mut LandNetwork, users: &mut EdgeUsers, li: usize) -> Result<[f64; 4], [f64; 4]> {
        let cells = net.links[li].cells.clone();
        let cell_keys = edge_keys_of(&cells);
        let mut visited_box = bbox_of_cells(self.state, &cells);
        let mut line = LineWalk { cells: &cells, keys: &cell_keys, marks: vec![None; cell_keys.len()] };
        let mut start = 0usize;
        let mut k = 1usize;
        while k < cells.len() {
            if !self.is_stretch_end(net, users, &mut line, k) {
                k += 1;
                continue;
            }
            let a = start;
            start = k;
            let stretch = &cells[a..=k];
            let keys = &cell_keys[a..k];
            k += 1;
            if let Some(dirty) = self.give_up_stretch(net, users, stretch, keys, &mut visited_box) {
                return Ok(dirty);
            }
        }
        Err(visited_box)
    }

    /// Gives up `stretch` for other road that joins its ends within the detour limit, moving the
    /// links on it (or, failing that, the links on the other road onto the stretch). Returns the
    /// bounding box of modified cells when road was given up.
    fn give_up_stretch(
        &self,
        net: &mut LandNetwork,
        users: &mut EdgeUsers,
        stretch: &[usize],
        keys: &[RoadEdgeKey],
        visited_box: &mut [f64; 4],
    ) -> Option<[f64; 4]> {
        let surface = net.surface_of_edge.surface(&keys[0]).unwrap_or(RoadSurface::Trail);
        if surface == RoadSurface::Trail {
            return None;
        }
        if keys.iter().any(|key| net.pinned_edges.contains(key)) {
            return None;
        }
        let mut len = 0.0;
        for j in 0..stretch.len() - 1 {
            len += self.km(stretch[j], stretch[j + 1]);
        }
        let from = stretch[0];
        let to = stretch[stretch.len() - 1];
        if from == to {
            return None;
        }
        let limit = REDUNDANT_DETOUR_RATIO * len * (1.0 + 1e-12);
        let own: FxHashSet<RoadEdgeKey> = keys.iter().copied().collect();
        let alt = self.alternative_road(net, &own, surface, (from, to), limit, visited_box)?;
        if self.skirts_a_settlement(&alt) {
            return None;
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
        let plan = swap.plan(stretch, keys)?;
        let dirty = union_box(bbox_of_cells(self.state, stretch), bbox_of_cells(self.state, &alt));
        plan.apply(self.state, net, users, surface);
        Some(dirty)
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

    #[inline]
    fn can_carry_he(&self, net: &LandNetwork, own: &FxHashSet<RoadEdgeKey>, tier: TierSurface, c: usize, nb: usize, he: usize) -> bool {
        let TierSurface { surface, code: surf_code } = tier;
        let code = net.surface_of_edge.code_of_he(he);
        if code < 2 {
            return false;
        }
        let ek = road_edge_key(c, nb);
        if own.contains(&ek) || net.pinned_edges.contains(&ek) {
            return false;
        }
        code >= surf_code || build_cost(self.state, c, nb, he, surface, self.river_threshold).is_finite()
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
        visited_box: &mut [f64; 4],
    ) -> Option<Vec<usize>> {
        let has_entry = net.road_graph.node_neighbors.get(&from).is_some_and(|nbs| nbs.iter().any(|&nb| self.can_carry(net, own, surface, from, nb)));
        let has_exit = has_entry && net.road_graph.node_neighbors.get(&to).is_some_and(|nbs| nbs.iter().any(|&nb| self.can_carry(net, own, surface, nb, to)));
        if !has_exit {
            return None;
        }
        let heur_scale = self.state.meta.planet_radius_meters * 0.999 / 1000.0;
        let heur = |c: usize| -> f64 { if c == to { 0.0 } else { self.spatial.chord_meters(c, to, heur_scale) } };
        if heur(from) > limit {
            return None;
        }
        let (mesh, edge_he, dist_m) = (&self.state.mesh, &net.road_graph.edge_by_half_edge, &self.spatial.half_edge_dist_meters);
        let surf_code = surface_rank(surface) + 1;
        crate::dense::with_f64_map(|best| {
            crate::dense::with_usize_map(|prev| {
                best.insert(from, 0.0);
                let mut heap = self.heap.borrow_mut();
                heap.clear();
                heap.push(from as u32, heur(from));
                while let Some((c, f_key)) = pop_cell(&mut heap) {
                    let g_c = best.get(c).unwrap();
                    if f_key > limit + 1e-9 {
                        break;
                    }
                    if f_key - heur(c) > g_c + 1e-9 {
                        continue;
                    }
                    include_cell(self.state, visited_box, c);
                    if c == to {
                        return Some(trace_back(prev, from, to));
                    }
                    for he in mesh.cell_neighbor_offsets[c] as usize..mesh.cell_neighbor_offsets[c + 1] as usize {
                        if !edge_he[he] {
                            continue;
                        }
                        let nb = mesh.cell_neighbor_ids[he] as usize;
                        if !self.can_carry_he(net, own, TierSurface { surface, code: surf_code }, c, nb, he) {
                            continue;
                        }
                        let d = g_c + dist_m[he] as f64 / 1000.0;
                        let h = heur(nb);
                        if d + h <= limit && d < best.get(nb).unwrap_or(f64::INFINITY) {
                            best.insert(nb, d);
                            prev.insert(nb, c);
                            heap.push(nb as u32, d + h);
                        }
                    }
                }
                None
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
    let mut users = build_edge_users(net);
    consolidate_redundant_roads_tracked(state, net, river_threshold, &mut users, None, None).0
}

/// `users` must hold the links using each edge of `net` (see `build_edge_users`); it is kept in step.
pub(crate) fn consolidate_redundant_roads_tracked(
    state: &WorldState,
    net: &mut LandNetwork,
    river_threshold: f64,
    users: &mut EdgeUsers,
    prev_boxes: Option<&mut [([f64; 4], bool)]>,
    external_dirty: Option<[f64; 4]>,
) -> (u32, [f64; 4]) {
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
    let (mut removed, mut total_dirty, mut dirty_boxes) = (0u32, EMPTY_BOX, Vec::<[f64; 4]>::new());
    let (mut checked_ver, mut link_box) = (vec![0u32; net.links.len()], vec![EMPTY_BOX; net.links.len()]);
    if let (Some(pb), Some(ed)) = (prev_boxes.as_deref(), external_dirty) {
        for li in 0..net.links.len() {
            if pb[li].1 && !boxes_overlap(pb[li].0, ed) {
                (link_box[li], checked_ver[li]) = (pb[li].0, 1);
            }
        }
    }
    for _guard in 0..256 {
        let mut changed = false;
        let cur_ver = dirty_boxes.len() as u32;
        for &li in &links {
            let cv = checked_ver[li];
            if cv > 0 && !dirty_boxes[(cv - 1) as usize..].iter().any(|&db| boxes_overlap(link_box[li], db)) {
                checked_ver[li] = cur_ver + 1;
                continue;
            }
            match pass.consolidate_link(net, users, li) {
                Ok(dirty) => {
                    dirty_boxes.push(dirty);
                    total_dirty = union_box(total_dirty, dirty);
                    checked_ver[li] = 0;
                    removed += 1;
                    changed = true;
                    break;
                }
                Err(vbox) => (link_box[li], checked_ver[li]) = (vbox, cur_ver + 1),
            }
        }
        if !changed {
            break;
        }
    }
    if let Some(pb) = prev_boxes {
        for li in 0..net.links.len() {
            pb[li] = if checked_ver[li] > 0 { (link_box[li], true) } else { (EMPTY_BOX, false) };
        }
    }
    (removed, total_dirty)
}
