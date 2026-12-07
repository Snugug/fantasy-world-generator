//! Port of packages/generator/src/road-economy/find-upgrade-line.ts.

use crate::gen::road_economy::EdgeSurfacesExt;
use super::build_transport::{
    link_current_cost, mode_of_surface, per_tonne_cost, scratch_for, surface_changes_per_tonne, surface_rank,
    REUSE_TRAVEL_SHARE, SETTLEMENT_PULL_SHARE, UPGRADE_SEARCH_BOUND_RATIO,
};
use super::reroute_onto_existing_road::PostRoadPair;
use super::through_towns_on_the_way::{
    charge_build_cost, end_polities, ends_joined_by_road, link_is_at_least, network_per_tonne, through_towns_on_the_way,
};
use crate::core::WorldState;
use crate::gen::economy_trade::{
    mode_cost_per_tonne_km, SettlementGoods, TrafficByClass, UpgradeCandidate, UpgradeDecision, UpgradeTier,
};
use crate::gen::land_network::{build_cost, build_cost_per_km, road_effective_km, LandNetwork, RoadSurface};
use crate::gen::road_graph::{find_mesh_path, half_edge_index, road_edge_key, RoadEdgeKey, FindMeshPathOpts};
use fmg_js::collections::js_map;
use fmg_js::JsMap;
use rustc_hash::{FxHashMap, FxHashSet};

/// An `UpgradeTier` as the land surface of the same name.
pub fn tier_surface(t: UpgradeTier) -> RoadSurface {
    match t {
        UpgradeTier::UnpavedRoad => RoadSurface::UnpavedRoad,
        UpgradeTier::PavedRoad => RoadSurface::PavedRoad,
    }
}

/// `UpgradeLine`: `{ cells, builtEdges, candidate }` (`builtEdges` is also `candidate.built_edges`).
#[derive(Clone, Debug)]
pub struct UpgradeLine {
    pub cells: Vec<usize>,
    pub candidate: UpgradeCandidate,
}

/// What `onLine` returns for an edge on the upgraded line.
struct OnLine {
    build: f64,
    per_tonne: f64,
    surface: RoadSurface,
}

/// Build cost (0 when already at `tier` or better) and per-tonne travel cost of an edge on the
/// upgraded line.
fn on_line(state: &WorldState, net: &LandNetwork, tier: RoadSurface, river_threshold: f64, u: usize, v: usize, i: usize) -> OnLine {
    let surface = net.surface_of_edge.of_step(u, v, i);
    if let Some(s) = surface {
        if surface_rank(s) >= surface_rank(tier) {
            return OnLine { build: 0.0, per_tonne: per_tonne_cost(state, u, v, i, s, || 1.0), surface: s };
        }
    }
    if !net.pinned_edges.is_empty() && net.pinned_edges.contains(&road_edge_key(u, v)) {
        return OnLine { build: f64::INFINITY, per_tonne: f64::INFINITY, surface: surface.unwrap_or(RoadSurface::Trail) };
    }
    let full = build_cost(state, u, v, i, tier, river_threshold);
    OnLine { build: full, per_tonne: per_tonne_cost(state, u, v, i, tier, || 1.0), surface: tier }
}

/// §6.6 step 2, whole link (see the TS). Returns `None` when the link is already at `tier`
/// throughout or no line pays (unless `force`).
#[allow(clippy::too_many_arguments)]
pub fn find_upgrade_line(
    state: &WorldState,
    net: &mut LandNetwork,
    link_idx: usize,
    tier_u: UpgradeTier,
    weighted_tonnes: f64,
    river_threshold: f64,
    force: bool,
) -> Option<UpgradeLine> {
    let tier = tier_surface(tier_u);
    let link = &net.links[link_idx];
    let (Some(&start), Some(&goal)) = (link.cells.first(), link.cells.last()) else { return None };
    if start == goal {
        return None;
    }
    let w = fmg_js::max(0.0, weighted_tonnes);
    if !(w > 0.0) && !force {
        return None;
    }
    if link_is_at_least(net, link, tier) {
        return None;
    }
    if ends_joined_by_road(state, net, link, tier) {
        return None;
    }

    let mut cheapest_per_km = build_cost_per_km(tier) + w * mode_cost_per_tonne_km(mode_of_surface(tier));
    for &s in net.surface_of_edge.values() {
        if surface_rank(s) >= surface_rank(tier) {
            cheapest_per_km = fmg_js::min(cheapest_per_km, w * mode_cost_per_tonne_km(mode_of_surface(s)));
        }
        if s == RoadSurface::PavedRoad {
            break;
        }
    }

    let (current_length_km, current_per_tonne) = link_current_cost(state, net, link, river_threshold);
    let status_quo = w
        * fmg_js::min(current_per_tonne, network_per_tonne(state, net, start, goal, river_threshold, current_per_tonne));
    let mut is_settlement_cell = vec![0u8; state.mesh.cell_count as usize];
    for s in &state.settlements {
        is_settlement_cell[s.cell_id as usize] = 1;
    }
    let link_id = link.id as u32;
    let has_pinned = !net.pinned_edges.is_empty();
    let tier_rank = surface_rank(tier);
    let tier_mode_cost = mode_cost_per_tonne_km(mode_of_surface(tier));
    let scratch = scratch_for(state);
    let found = {
        let surfaces = &net.surface_of_edge;
        let pinned = &net.pinned_edges;
        let mut edge_cost = |u: usize, v: usize, i: usize| -> f64 {
            let surface = surfaces.of_step(u, v, i);
            let cost;
            match surface {
                Some(s) if s != RoadSurface::Trail && surface_rank(s) >= tier_rank => {
                    let per_tonne = road_effective_km(state, u, v, i, s) * mode_cost_per_tonne_km(mode_of_surface(s));
                    cost = w * per_tonne * REUSE_TRAVEL_SHARE;
                }
                _ => {
                    if has_pinned && pinned.contains(&road_edge_key(u, v)) {
                        return f64::INFINITY;
                    }
                    let on_road = matches!(surface, Some(s) if s != RoadSurface::Trail);
                    let full = build_cost(state, u, v, i, tier, river_threshold);
                    let search_build = if on_road {
                        fmg_js::max(0.0, full - build_cost(state, u, v, i, surface.unwrap(), river_threshold))
                    } else {
                        full
                    };
                    let per_tonne = road_effective_km(state, u, v, i, tier) * tier_mode_cost;
                    cost = search_build + w * per_tonne * if on_road { REUSE_TRAVEL_SHARE } else { 1.0 };
                }
            }
            if v != goal && is_settlement_cell[v] == 1 {
                cost * SETTLEMENT_PULL_SHARE
            } else {
                cost
            }
        };
        let mut scratch = scratch.borrow_mut();
        find_mesh_path(
            state,
            start,
            goal,
            &mut net.road_graph,
            &mut edge_cost,
            FindMeshPathOpts {
                min_cost_per_meter: (cheapest_per_km * REUSE_TRAVEL_SHARE * SETTLEMENT_PULL_SHARE) / 1000.0,
                max_raw_meters: Some(UPGRADE_SEARCH_BOUND_RATIO * current_length_km * 1000.0),
                max_cost: Some(if force { f64::INFINITY } else { status_quo * (1.0 + 1e-9) }),
                scratch: Some(&mut scratch),
            },
        )
    };
    let found = found?;
    let settlement_cells: FxHashSet<usize> = state.settlements.iter().map(|s| s.cell_id as usize).collect();
    let (path, _) = through_towns_on_the_way(
        state,
        net,
        &found.path,
        &settlement_cells,
        &|net, u, v, i, _t| on_line(state, net, tier, river_threshold, u, v, i).build.is_finite(),
        &|_net, _p, _a, _b| Some(tier),
    );

    let link = &net.links[link_idx];
    let ends = end_polities(state, link);
    let mut built_edges: Vec<[u32; 2]> = Vec::new();
    let mut build_cost_by_polity: JsMap<u32, f64> = js_map();
    let mut surfaces: Vec<RoadSurface> = Vec::with_capacity(path.len());
    let mut travel = 0.0;
    for k in 0..path.len() - 1 {
        let u = path[k];
        let v = path[k + 1];
        let e = on_line(state, net, tier, river_threshold, u, v, half_edge_index(state, u, v));
        travel += w * e.per_tonne;
        surfaces.push(e.surface);
        if let Some(existing) = net.surface_of_edge.surface(&road_edge_key(u, v)) {
            if surface_rank(existing) >= surface_rank(tier) {
                continue;
            }
        }
        built_edges.push([u as u32, v as u32]);
        charge_build_cost(&mut build_cost_by_polity, state.cells.polity_id[v] as u32, ends, e.build);
    }
    travel += w * surface_changes_per_tonne(&surfaces);

    // `[...new Set(ends.filter((p) => p !== 0))].sort((x, y) => x - y)`.
    let mut end_polity_ids: Vec<u32> = Vec::with_capacity(2);
    for p in ends {
        if p != 0 && !end_polity_ids.contains(&p) {
            end_polity_ids.push(p);
        }
    }
    fmg_js::sort::v8_sort_copy(&mut end_polity_ids, |x, y| x as f64 - y as f64);

    Some(UpgradeLine {
        cells: path,
        candidate: UpgradeCandidate {
            link_id,
            tier: tier_u,
            status_quo_cost: status_quo,
            new_travel_cost: travel,
            build_cost_by_polity,
            built_edges: Some(built_edges),
            end_polity_ids: Some(end_polity_ids),
        },
    })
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
    let mut wanted: JsMap<RoadEdgeKey, u8> = js_map();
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

/// §6.6 steps 3–4: add the line, raise every edge of it below `tier` to `tier`, and move the link
/// onto it. Road on the old line falls back to what the links still using it need.
pub fn apply_upgrade_line(state: &WorldState, net: &mut LandNetwork, link_idx: usize, line: &UpgradeLine, tier_u: UpgradeTier) {
    let tier = tier_surface(tier_u);
    net.road_graph.add_path(state, &line.cells);
    for k in 0..line.cells.len() - 1 {
        let key = road_edge_key(line.cells[k], line.cells[k + 1]);
        if net.pinned_edges.contains(&key) {
            continue;
        }
        if surface_rank(net.surface_of_edge.surface(&key).unwrap_or(RoadSurface::Trail)) < surface_rank(tier) {
            net.surface_of_edge.set(key, tier);
        }
    }
    let old = std::mem::replace(&mut net.links[link_idx].cells, line.cells.clone());
    let keys = edge_keys_of(&old);
    settle_surfaces(net, &keys, None);
}

/// `RoadEconomyResult` (see the TS). `edge_traffic` and `lane_traffic` are read by key only.
pub struct RoadEconomyResult {
    pub net: LandNetwork,
    pub population: FxHashMap<u32, f64>,
    pub prosperity: FxHashMap<u32, f64>,
    pub goods: FxHashMap<u32, SettlementGoods>,
    pub throughput: FxHashMap<u32, f64>,
    pub edge_traffic: FxHashMap<RoadEdgeKey, TrafficByClass>,
    /// key = `${mode}:${low}-${high}`: (is sea, low, high). Insertion-ordered (its values are scanned).
    pub lane_traffic: JsMap<(bool, i32, i32), TrafficByClass>,
    pub decisions: Vec<UpgradeDecision>,
    pub post_roads: Vec<PostRoadPair>,
    pub searches_per_pass: Vec<u32>,
}
