//! Post roads between bordering capitals (rework E) and scalar clamp helper.

use super::{link_current_cost, surface_of, StepCosts, WaterLane};
use super::find_upgrade_line::{apply_upgrade_line_with_users, find_upgrade_line, EdgeUsers};
use super::run_paved_step::{bordering_capital_pairs, links_by_id};
use super::through_towns_on_the_way::{ends_joined_by_road, link_is_at_least, pop_cell};
use crate::core::{Settlement, WorldState};
use crate::gen::economy_trade::UpgradeTier;
use crate::gen::land_network::{LandNetwork, RoadSurface};
use crate::gen::min_heap::MinHeap;
use crate::gen::road_graph::compute_dry_land_components;
use rustc_hash::{FxHashMap, FxHashSet};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PostRoadStatus {
    Road,
    Water,
    Built,
    Blocked,
    NoLandPath,
}

#[derive(Clone, Debug)]
pub struct PostRoadPair {
    pub capitals: [u32; 2],
    pub status: PostRoadStatus,
    pub built_link_ids: Vec<u32>,
    pub blocked_link_ids: Vec<u32>,
}

/// True when cells a and b are joined over network edges of cart road or better.
fn joined_by_road(net: &LandNetwork, a: usize, b: usize) -> bool {
    let mut seen: FxHashSet<usize> = FxHashSet::default();
    seen.insert(a);
    let mut queue = vec![a];
    let mut q = 0;
    while q < queue.len() {
        let c = queue[q];
        q += 1;
        if c == b {
            return true;
        }
        if let Some(nbs) = net.road_graph.node_neighbors.get(&c) {
            for &nb in nbs.iter() {
                if seen.contains(&nb) || surface_of(net, c, nb) == RoadSurface::Trail {
                    continue;
                }
                seen.insert(nb);
                queue.push(nb);
            }
        }
    }
    false
}

/// The root of settlement `x` in the lanes' union-find.
fn find(parent: &FxHashMap<i32, i32>, mut x: i32) -> i32 {
    while parent[&x] != x {
        x = parent[&x];
    }
    x
}

/// Union-find over the settlements the water lanes join.
fn settlements_joined_by_lanes(lanes: &[WaterLane]) -> FxHashMap<i32, i32> {
    let mut parent: FxHashMap<i32, i32> = FxHashMap::default();
    for lane in lanes {
        for id in [lane.from_settlement_id, lane.to_settlement_id] {
            parent.entry(id).or_insert(id);
        }
        let ra = find(&parent, lane.from_settlement_id);
        let rb = find(&parent, lane.to_settlement_id);
        if ra != rb {
            parent.insert(ra.max(rb), ra.min(rb));
        }
    }
    parent
}

/// The links (by index) of the cheapest way over the network's links from cell `ca` to cell
/// `cb`, or `None` when no links join them.
fn cheapest_link_path(state: &WorldState, net: &LandNetwork, links: &[usize], river_threshold: f64, ca: usize, cb: usize) -> Option<Vec<usize>> {
    let mut adj: FxHashMap<usize, Vec<(usize, usize, f64)>> = FxHashMap::default();
    let costs = StepCosts::new(state, net, river_threshold);
    for &li in links {
        let link = &net.links[li];
        let u = link.cells[0];
        let v = link.cells[link.cells.len() - 1];
        let cost = link_current_cost(&costs, link).1;
        adj.entry(u).or_default().push((v, li, cost));
        adj.entry(v).or_default().push((u, li, cost));
    }
    let mut dist: FxHashMap<usize, f64> = FxHashMap::default();
    dist.insert(ca, 0.0);
    let mut via: FxHashMap<usize, (usize, usize)> = FxHashMap::default();
    let mut heap = MinHeap::new();
    heap.push(ca as u32, 0.0);
    while heap.size() > 0 {
        let (c, key) = pop_cell(&mut heap).unwrap();
        if key > dist[&c] {
            continue;
        }
        if c == cb {
            break;
        }
        if let Some(list) = adj.get(&c) {
            for &(to, li, cost) in list {
                let d = key + cost;
                if d < dist.get(&to).copied().unwrap_or(f64::INFINITY) {
                    dist.insert(to, d);
                    via.insert(to, (c, li));
                    heap.push(to as u32, d);
                }
            }
        }
    }
    if !dist.contains_key(&cb) {
        return None;
    }
    let mut path: Vec<usize> = Vec::new();
    let mut c = cb;
    while c != ca {
        let (from, li) = via[&c];
        path.push(li);
        c = from;
    }
    path.reverse();
    Some(path)
}

/// Raises every link of `path` not yet joined by cart road to a cart road, noting in `entry`
/// which links were built and which could not be.
fn build_cart_road_along(
    state: &WorldState,
    (net, users): (&mut LandNetwork, &mut EdgeUsers),
    path: Vec<usize>,
    weight_by_link: &FxHashMap<u32, f64>,
    river_threshold: f64,
    entry: &mut PostRoadPair,
) {
    for li in path {
        if link_is_at_least(net, &net.links[li], RoadSurface::UnpavedRoad)
            || ends_joined_by_road(state, net, &net.links[li], RoadSurface::UnpavedRoad)
        {
            continue;
        }
        let id = net.links[li].id as u32;
        let w = f64::max(1.0, weight_by_link.get(&id).copied().unwrap_or(0.0));
        let Some(line) = find_upgrade_line(state, net, li, UpgradeTier::UnpavedRoad, w, river_threshold, true) else {
            entry.blocked_link_ids.push(id);
            continue;
        };
        apply_upgrade_line_with_users(state, net, li, &line, UpgradeTier::UnpavedRoad, users);
        entry.built_link_ids.push(id);
    }
}

/// Rework E, the post road (see the TS). `users` must hold the links using each edge of `net`
/// (see `build_edge_users`); it is kept in step.
pub fn build_post_roads(
    state: &WorldState,
    net: &mut LandNetwork,
    users: &mut EdgeUsers,
    lanes: &[WaterLane],
    weight_by_link: &FxHashMap<u32, f64>,
    river_threshold: f64,
) -> Vec<PostRoadPair> {
    let mut by_id: FxHashMap<u32, &Settlement> = FxHashMap::default();
    for s in &state.settlements {
        by_id.insert(s.id, s);
    }
    let land_comp = compute_dry_land_components(state);
    let parent = settlements_joined_by_lanes(lanes);
    let links = links_by_id(net);
    let mut out: Vec<PostRoadPair> = Vec::new();
    for [ida, idb] in bordering_capital_pairs(state) {
        let a = by_id[&ida];
        let b = by_id[&idb];
        if a.population <= 0.0 || b.population <= 0.0 {
            continue;
        }
        let (ca, cb) = (a.cell_id as usize, b.cell_id as usize);
        if land_comp[ca] < 0 || land_comp[ca] != land_comp[cb] {
            continue;
        }
        let mut entry = PostRoadPair {
            capitals: [ida, idb],
            status: PostRoadStatus::Road,
            built_link_ids: Vec::new(),
            blocked_link_ids: Vec::new(),
        };
        if joined_by_road(net, ca, cb) {
            out.push(entry);
            continue;
        }
        let (ia, ib) = (ida as i32, idb as i32);
        if parent.contains_key(&ia) && parent.contains_key(&ib) && find(&parent, ia) == find(&parent, ib) {
            entry.status = PostRoadStatus::Water;
            out.push(entry);
            continue;
        }
        let Some(path) = cheapest_link_path(state, net, &links, river_threshold, ca, cb) else {
            entry.status = PostRoadStatus::NoLandPath;
            out.push(entry);
            continue;
        };
        build_cart_road_along(state, (&mut *net, &mut *users), path, weight_by_link, river_threshold, &mut entry);
        entry.status = if !entry.blocked_link_ids.is_empty() { PostRoadStatus::Blocked } else { PostRoadStatus::Built };
        out.push(entry);
    }
    out
}

/// `clamp(lo, hi, x)` = `Math.min(hi, Math.max(lo, x))`.
pub fn clamp(lo: f64, hi: f64, x: f64) -> f64 {
    f64::min(hi, f64::max(lo, x))
}
