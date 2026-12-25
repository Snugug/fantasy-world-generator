//! The links that use each road edge, and the surface road keeps once links move off it.

use crate::core::WorldState;
use crate::gen::road_economy::EdgeSurfacesExt;
use super::surface_rank;
use crate::gen::land_network::{LandNetwork, RoadSurface};
use crate::gen::road_graph::{road_edge_key, RoadEdgeKey};
use rustc_hash::{FxHashMap, FxHashSet};

/// Inline small set of link ids (zero heap allocations for the common `<= 4` users per edge).
#[derive(Clone, Debug, Default)]
pub struct LinkIdSet {
    inline: [u32; 4],
    inline_len: u8,
    overflow: Option<Vec<u32>>,
}

impl LinkIdSet {
    #[inline]
    pub fn len(&self) -> usize {
        self.inline_len as usize + self.overflow.as_ref().map_or(0, Vec::len)
    }

    #[inline]
    pub fn is_empty(&self) -> bool {
        self.inline_len == 0 && self.overflow.as_ref().is_none_or(Vec::is_empty)
    }

    #[inline]
    pub fn contains(&self, id: &u32) -> bool {
        self.inline[..self.inline_len as usize].contains(id)
            || self.overflow.as_ref().is_some_and(|v| v.contains(id))
    }

    pub fn insert(&mut self, id: u32) -> bool {
        if self.contains(&id) {
            return false;
        }
        if (self.inline_len as usize) < self.inline.len() {
            self.inline[self.inline_len as usize] = id;
            self.inline_len += 1;
        } else {
            self.overflow.get_or_insert_with(Vec::new).push(id);
        }
        true
    }

    pub fn remove(&mut self, id: &u32) -> bool {
        let len = self.inline_len as usize;
        if let Some(pos) = self.inline[..len].iter().position(|x| x == id) {
            if let Some(ov) = self.overflow.as_mut().and_then(Vec::pop) {
                self.inline[pos] = ov;
            } else {
                self.inline[pos] = self.inline[len - 1];
                self.inline_len -= 1;
            }
            return true;
        }
        if let Some(ov) = self.overflow.as_mut() {
            if let Some(pos) = ov.iter().position(|x| x == id) {
                ov.swap_remove(pos);
                return true;
            }
        }
        false
    }

    #[inline]
    pub fn iter(&self) -> impl Iterator<Item = &u32> {
        let head = self.inline[..self.inline_len as usize].iter();
        let tail = self.overflow.as_deref().unwrap_or(&[]).iter();
        head.chain(tail)
    }
}

/// The edge keys along a link's cells.
pub fn edge_keys_of(cells: &[usize]) -> Vec<RoadEdgeKey> {
    let mut keys = Vec::with_capacity(cells.len().saturating_sub(1));
    for k in 0..cells.len().saturating_sub(1) {
        keys.push(road_edge_key(cells[k], cells[k + 1]));
    }
    keys
}

/// The links that use each edge (by link id), kept up by the callers that move links. `link_by_id`
/// maps a link id to its index in `net.links`.
pub struct EdgeUsers {
    pub users_of: FxHashMap<RoadEdgeKey, LinkIdSet>,
    pub link_by_id: FxHashMap<u32, usize>,
}

pub fn build_edge_users(net: &LandNetwork) -> EdgeUsers {
    let mut users_of: FxHashMap<RoadEdgeKey, LinkIdSet> =
        FxHashMap::with_capacity_and_hasher(net.road_graph.edges.len(), Default::default());
    for l in &net.links {
        let id = l.id as u32;
        for k in 0..l.cells.len().saturating_sub(1) {
            users_of.entry(road_edge_key(l.cells[k], l.cells[k + 1])).or_default().insert(id);
        }
    }
    let mut link_by_id = FxHashMap::with_capacity_and_hasher(net.links.len(), Default::default());
    for (i, l) in net.links.iter().enumerate() {
        link_by_id.insert(l.id as u32, i);
    }
    EdgeUsers { users_of, link_by_id }
}

/// Gives link `link_idx` new cells, keeping `users` in step.
pub fn move_link(users: &mut EdgeUsers, net: &mut LandNetwork, link_idx: usize, cells: Vec<usize>) {
    let link = &mut net.links[link_idx];
    let id = link.id as u32;
    for k in 0..link.cells.len().saturating_sub(1) {
        let key = road_edge_key(link.cells[k], link.cells[k + 1]);
        if let Some(set) = users.users_of.get_mut(&key) {
            set.remove(&id);
            if set.is_empty() {
                users.users_of.remove(&key);
            }
        }
    }
    link.cells = cells;
    for k in 0..link.cells.len().saturating_sub(1) {
        users.users_of.entry(road_edge_key(link.cells[k], link.cells[k + 1])).or_default().insert(id);
    }
}

const RANKED: [RoadSurface; 3] = [RoadSurface::Trail, RoadSurface::UnpavedRoad, RoadSurface::PavedRoad];

/// The unpinned edges of `keys`, each once in first-seen order with rank 0, and where each sits.
fn wanted_edges(net: &LandNetwork, keys: &[RoadEdgeKey]) -> (Vec<(RoadEdgeKey, u8)>, FxHashMap<RoadEdgeKey, usize>) {
    let mut wanted: Vec<(RoadEdgeKey, u8)> = Vec::with_capacity(keys.len());
    let mut at: FxHashMap<RoadEdgeKey, usize> = FxHashMap::with_capacity_and_hasher(keys.len(), Default::default());
    for &key in keys {
        if !net.pinned_edges.contains(&key) {
            at.entry(key).or_insert_with(|| {
                wanted.push((key, 0));
                wanted.len() - 1
            });
        }
    }
    (wanted, at)
}

/// The links (by index) using any edge of `wanted`, in first-seen order; every link without `users`.
fn links_touching(net: &LandNetwork, wanted: &[(RoadEdgeKey, u8)], users: Option<&EdgeUsers>) -> Vec<usize> {
    let Some(users) = users else {
        return (0..net.links.len()).collect();
    };
    let mut touching: Vec<usize> = Vec::new();
    let mut seen: FxHashSet<u32> = FxHashSet::default();
    for (key, _) in wanted {
        if let Some(set) = users.users_of.get(key) {
            for &id in set.iter() {
                if seen.insert(id) {
                    touching.push(users.link_by_id[&id]);
                }
            }
        }
    }
    touching
}

/// Road keeps its surface only while a link that needs it uses it (see the TS).
pub fn settle_surfaces(net: &mut LandNetwork, keys: &[RoadEdgeKey], users: Option<&EdgeUsers>) {
    let (mut wanted, at) = wanted_edges(net, keys);
    if wanted.is_empty() {
        return;
    }
    let mut hits: Vec<usize> = Vec::new();
    for li in links_touching(net, &wanted, users) {
        let cells = &net.links[li].cells;
        let mut lowest = 2u8;
        hits.clear();
        for k in 0..cells.len().saturating_sub(1) {
            let key = road_edge_key(cells[k], cells[k + 1]);
            lowest = lowest.min(surface_rank(net.surface_of_edge.surface(&key).unwrap_or(RoadSurface::Trail)));
            if let Some(&i) = at.get(&key) {
                hits.push(i);
            }
        }
        for &i in &hits {
            let w = &mut wanted[i].1;
            *w = (*w).max(lowest);
        }
    }
    for &(key, rank) in &wanted {
        if surface_rank(net.surface_of_edge.surface(&key).unwrap_or(RoadSurface::Trail)) > rank {
            net.surface_of_edge.set(key, RANKED[rank as usize]);
        }
    }
}

/// Detaches one directed endpoint `(a -> b)` from `net.road_graph`, removing node `a` when isolated.
fn detach_directed_edge(state: &WorldState, net: &mut LandNetwork, a: usize, b: usize) {
    let mesh = &state.mesh;
    let g = &mut net.road_graph;
    for k in mesh.cell_neighbor_offsets[a] as usize..mesh.cell_neighbor_offsets[a + 1] as usize {
        if mesh.cell_neighbor_ids[k] as usize == b {
            g.edge_by_half_edge[k] = false;
        }
    }
    let became_empty = if let Some(nbs) = g.node_neighbors.get_mut(&a) {
        nbs.remove(&b);
        nbs.is_empty()
    } else {
        false
    };
    if let Some(dists) = g.node_neighbor_dists.get_mut(&a) {
        dists.retain(|nd| nd.to != b);
        if dists.is_empty() {
            g.node_neighbor_dists.remove(&a);
        }
    }
    if became_empty {
        g.node_neighbors.remove(&a);
        if g.nodes.remove(&a) {
            for k in mesh.cell_neighbor_offsets[a] as usize..mesh.cell_neighbor_offsets[a + 1] as usize {
                let nb = mesh.cell_neighbor_ids[k] as usize;
                g.near_road_node_count[nb] = g.near_road_node_count[nb].saturating_sub(1);
            }
        }
    }
}

/// Removes an unused, unpinned edge from `net.road_graph` while keeping its planar segment cache safe.
fn remove_unused_edge(state: &WorldState, net: &mut LandNetwork, key: RoadEdgeKey) {
    if !net.road_graph.edges.remove(&key) {
        return;
    }
    let (u, v) = key;
    let cc = net.road_graph.cell_count;
    net.road_graph.edge_numbers.remove(&(u * cc + v));
    detach_directed_edge(state, net, u, v);
    detach_directed_edge(state, net, v, u);
    net.surface_of_edge.set(key, RoadSurface::Trail);
}

/// Prunes unpinned edges in `keys` that are no longer used by any active link in `net.links`.
pub fn prune_unused_edges(state: &WorldState, net: &mut LandNetwork, keys: &[RoadEdgeKey], users: Option<&EdgeUsers>) {
    let mut candidates: Vec<RoadEdgeKey> = Vec::new();
    for &key in keys {
        if !net.pinned_edges.contains(&key) && net.road_graph.edges.contains(&key) {
            if let Some(u) = users {
                if u.users_of.get(&key).is_some_and(|s| !s.is_empty()) {
                    continue;
                }
            }
            candidates.push(key);
        }
    }
    if candidates.is_empty() {
        return;
    }
    candidates.sort_unstable();
    candidates.dedup();
    if users.is_none() {
        for link in &net.links {
            for k in 0..link.cells.len().saturating_sub(1) {
                let key = road_edge_key(link.cells[k], link.cells[k + 1]);
                if let Ok(pos) = candidates.binary_search(&key) {
                    candidates.remove(pos);
                    if candidates.is_empty() {
                        return;
                    }
                }
            }
        }
    }
    for key in candidates {
        remove_unused_edge(state, net, key);
    }
}
