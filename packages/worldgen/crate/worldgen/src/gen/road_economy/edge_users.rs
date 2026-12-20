//! The links that use each road edge, and the surface road keeps once links move off it.

use crate::gen::road_economy::EdgeSurfacesExt;
use super::surface_rank;
use crate::gen::land_network::{LandNetwork, RoadSurface};
use crate::gen::road_graph::{road_edge_key, RoadEdgeKey};
use rustc_hash::{FxHashMap, FxHashSet};
use std::collections::BTreeMap;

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
    pub users_of: FxHashMap<RoadEdgeKey, FxHashSet<u32>>,
    pub link_by_id: FxHashMap<u32, usize>,
}

pub fn build_edge_users(net: &LandNetwork) -> EdgeUsers {
    let mut users_of: FxHashMap<RoadEdgeKey, FxHashSet<u32>> = FxHashMap::default();
    for l in &net.links {
        for key in edge_keys_of(&l.cells) {
            users_of.entry(key).or_default().insert(l.id as u32);
        }
    }
    let mut link_by_id = FxHashMap::default();
    for (i, l) in net.links.iter().enumerate() {
        link_by_id.insert(l.id as u32, i);
    }
    EdgeUsers { users_of, link_by_id }
}

/// Gives link `link_idx` new cells, keeping `users` in step.
pub fn move_link(users: &mut EdgeUsers, net: &mut LandNetwork, link_idx: usize, cells: Vec<usize>) {
    let link = &mut net.links[link_idx];
    for key in edge_keys_of(&link.cells) {
        if let Some(set) = users.users_of.get_mut(&key) {
            set.remove(&(link.id as u32));
            if set.is_empty() {
                users.users_of.remove(&key);
            }
        }
    }
    link.cells = cells;
    for key in edge_keys_of(&link.cells) {
        users.users_of.entry(key).or_default().insert(link.id as u32);
    }
}

const RANKED: [RoadSurface; 3] = [RoadSurface::Trail, RoadSurface::UnpavedRoad, RoadSurface::PavedRoad];

/// Road keeps its surface only while a link that needs it uses it (see the TS).
pub fn settle_surfaces(net: &mut LandNetwork, keys: &[RoadEdgeKey], users: Option<&EdgeUsers>) {
    let mut wanted: BTreeMap<RoadEdgeKey, u8> = BTreeMap::new();
    for &key in keys {
        if !net.pinned_edges.contains(&key) {
            wanted.insert(key, 0);
        }
    }
    if wanted.is_empty() {
        return;
    }
    let touching: Vec<usize> = match users {
        Some(users) => {
            let mut ids: Vec<u32> = Vec::new();
            let mut seen: FxHashSet<u32> = FxHashSet::default();
            for key in wanted.keys() {
                if let Some(set) = users.users_of.get(key) {
                    for &id in set {
                        if seen.insert(id) {
                            ids.push(id);
                        }
                    }
                }
            }
            ids.iter().map(|id| users.link_by_id[id]).collect()
        }
        None => (0..net.links.len()).collect(),
    };
    for li in touching {
        let link_keys = edge_keys_of(&net.links[li].cells);
        let mut lowest = 2u8;
        let mut touches = false;
        for key in &link_keys {
            lowest = lowest.min(surface_rank(net.surface_of_edge.surface(key).unwrap_or(RoadSurface::Trail)));
            if wanted.contains_key(key) {
                touches = true;
            }
        }
        if !touches {
            continue;
        }
        for key in &link_keys {
            if let Some(w) = wanted.get_mut(key) {
                if lowest > *w {
                    *w = lowest;
                }
            }
        }
    }
    for (&key, &rank) in &wanted {
        if surface_rank(net.surface_of_edge.surface(&key).unwrap_or(RoadSurface::Trail)) > rank {
            net.surface_of_edge.set(key, RANKED[rank as usize]);
        }
    }
}
