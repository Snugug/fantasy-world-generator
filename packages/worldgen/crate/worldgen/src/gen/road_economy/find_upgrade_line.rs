//! Find upgrade line helpers (`find_upgrade_line`, `apply_upgrade_line`, `apply_upgrade_line_with_users`) for road economy.

use crate::gen::road_economy::EdgeSurfacesExt;
use super::{
    link_current_cost, mode_of_surface, per_tonne_cost, scratch_for, surface_changes_per_tonne, surface_rank,
    REUSE_TRAVEL_SHARE, SETTLEMENT_PULL_SHARE, UPGRADE_SEARCH_BOUND_RATIO,
};
use super::settlement_cells_cache::settlement_cells_for;
pub use super::edge_users::{build_edge_users, edge_keys_of, move_link, prune_unused_edges, settle_surfaces, EdgeUsers};
pub use super::settlement_cells_cache::{tier_surface, RoadEconomyResult, UpgradeLine};
use super::through_towns_on_the_way::{
    charge_build_cost, end_polities, ends_joined_by_road_tracked, link_is_at_least, network_per_tonne, through_towns_on_the_way,
};
use super::upgrade_valid_box::{bbox_of_cells, search_ellipse_box, union_box};
use crate::core::WorldState;
use crate::gen::economy_trade::{mode_cost_per_tonne_km, UpgradeCandidate, UpgradeTier};
use crate::gen::land_network::{build_cost, build_cost_per_km, build_cost_with, road_effective_km_with, LandLink, LandNetwork, RoadSurface};
use crate::gen::road_graph::{find_mesh_path, get_route_spatial_cache, half_edge_index, road_edge_key, FindMeshPathOpts, MeshPathResult};
use std::collections::BTreeMap;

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

/// A whole-link upgrade to `tier` for `w` weighted tonnes of traffic.
struct LineUpgrade<'a> {
    state: &'a WorldState,
    tier: RoadSurface,
    w: f64,
    river_threshold: f64,
}

impl LineUpgrade<'_> {
    /// Admissible lower bound on cost per meter for any edge inside `ellipse_box`.
    /// Uses spatial road occupancy so distant roads elsewhere on the planet do not collapse the A*
    /// heuristic to near-zero.
    fn min_cost_per_meter(&self, net: &LandNetwork, ellipse_box: [f64; 4]) -> f64 {
        let (tier, w) = (self.tier, self.w);
        let tier_travel = w * mode_cost_per_tonne_km(mode_of_surface(tier));
        let mut cheapest_per_km = build_cost_per_km(tier) + tier_travel;
        let has_paved = net.surface_of_edge.has_surface_in_box(RoadSurface::PavedRoad, ellipse_box);
        let has_unpaved = net.surface_of_edge.has_surface_in_box(RoadSurface::UnpavedRoad, ellipse_box);
        if has_paved {
            let paved_reuse = w * mode_cost_per_tonne_km(mode_of_surface(RoadSurface::PavedRoad)) * REUSE_TRAVEL_SHARE;
            cheapest_per_km = f64::min(cheapest_per_km, paved_reuse);
        } else if tier != RoadSurface::PavedRoad && has_unpaved {
            let unpaved_reuse = w * mode_cost_per_tonne_km(mode_of_surface(RoadSurface::UnpavedRoad)) * REUSE_TRAVEL_SHARE;
            cheapest_per_km = f64::min(cheapest_per_km, unpaved_reuse);
        } else if tier == RoadSurface::PavedRoad && has_unpaved {
            let upgrade_over_unpaved =
                (build_cost_per_km(RoadSurface::PavedRoad) - build_cost_per_km(RoadSurface::UnpavedRoad))
                    + tier_travel * REUSE_TRAVEL_SHARE;
            cheapest_per_km = f64::min(cheapest_per_km, upgrade_over_unpaved);
        }
        (cheapest_per_km * SETTLEMENT_PULL_SHARE) / 1000.0
    }

    /// The cheapest line from `start` to `goal` to build or reuse at `tier`, drawn toward
    /// settlement cells on the way, within the limits of `opts`.
    fn search(&self, net: &LandNetwork, (start, goal): (usize, usize), is_settlement_cell: &[u8], opts: FindMeshPathOpts<'_>) -> Option<MeshPathResult> {
        let (state, tier, w, river_threshold) = (self.state, self.tier, self.w, self.river_threshold);
        let has_pinned = !net.pinned_edges.is_empty();
        let tier_rank = surface_rank(tier);
        let tier_mode_cost = mode_cost_per_tonne_km(mode_of_surface(tier));
        let surfaces = &net.surface_of_edge;
        let pinned = &net.pinned_edges;
        let spatial = &*get_route_spatial_cache(state);
        let mut edge_cost = |u: usize, v: usize, i: usize| -> f64 {
            let surface = surfaces.of_step(u, v, i);
            let cost;
            match surface {
                Some(s) if s != RoadSurface::Trail && surface_rank(s) >= tier_rank => {
                    let per_tonne = road_effective_km_with(state, spatial, u, v, i, s) * mode_cost_per_tonne_km(mode_of_surface(s));
                    cost = w * per_tonne * REUSE_TRAVEL_SHARE;
                }
                _ => {
                    if has_pinned && pinned.contains(&road_edge_key(u, v)) {
                        return f64::INFINITY;
                    }
                    let on_road = matches!(surface, Some(s) if s != RoadSurface::Trail);
                    let full = build_cost_with(state, spatial, u, v, i, tier, river_threshold);
                    let search_build = if on_road {
                        f64::max(0.0, full - build_cost_with(state, spatial, u, v, i, surface.unwrap(), river_threshold))
                    } else {
                        full
                    };
                    let per_tonne = road_effective_km_with(state, spatial, u, v, i, tier) * tier_mode_cost;
                    cost = search_build + w * per_tonne * if on_road { REUSE_TRAVEL_SHARE } else { 1.0 };
                }
            }
            if v != goal && is_settlement_cell[v] == 1 {
                cost * SETTLEMENT_PULL_SHARE
            } else {
                cost
            }
        };
        find_mesh_path(state, start, goal, &net.road_graph, &mut edge_cost, opts)
    }

    /// What moving `link` onto the line `path` costs: the traffic's travel, the edges to build
    /// and what each polity pays for them.
    fn candidate(&self, net: &LandNetwork, link: &LandLink, path: &[usize], tier_u: UpgradeTier, status_quo: f64) -> UpgradeCandidate {
        let (state, tier, w) = (self.state, self.tier, self.w);
        let ends = end_polities(state, link);
        let mut built_edges: Vec<[u32; 2]> = Vec::new();
        let mut build_cost_by_polity: BTreeMap<u32, f64> = BTreeMap::new();
        let mut surfaces: Vec<RoadSurface> = Vec::with_capacity(path.len());
        let mut travel = 0.0;
        for k in 0..path.len() - 1 {
            let u = path[k];
            let v = path[k + 1];
            let e = on_line(state, net, tier, self.river_threshold, u, v, half_edge_index(state, u, v));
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
        end_polity_ids.sort_unstable();

        UpgradeCandidate {
            link_id: link.id as u32,
            tier: tier_u,
            status_quo_cost: status_quo,
            new_travel_cost: travel,
            build_cost_by_polity,
            built_edges: Some(built_edges),
            end_polity_ids: Some(end_polity_ids),
        }
    }
}

/// §6.6 step 2, whole link (see the TS). Returns `None` when the link is already at `tier`
/// throughout or no line pays (unless `force`).
#[allow(clippy::too_many_arguments)]
pub fn find_upgrade_line(
    state: &WorldState,
    net: &LandNetwork,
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
    let w = f64::max(0.0, weighted_tonnes);
    if !(w > 0.0) && !force {
        return None;
    }
    if link_is_at_least(net, link, tier) {
        return None;
    }
    let mut valid_box = bbox_of_cells(state, &link.cells);
    if ends_joined_by_road_tracked(state, net, link, tier, Some(&mut valid_box)) {
        return None;
    }

    let upgrade = LineUpgrade { state, tier, w, river_threshold };
    let (current_length_km, current_per_tonne) = link_current_cost(state, net, link, river_threshold);
    let ellipse_box = search_ellipse_box(state, start, goal, current_length_km);
    let min_cost_per_meter = upgrade.min_cost_per_meter(net, ellipse_box);
    valid_box = union_box(valid_box, ellipse_box);
    let status_quo = w
        * f64::min(
            current_per_tonne,
            network_per_tonne(state, net, start, goal, river_threshold, current_per_tonne, Some(&mut valid_box)),
        );
    let sett_lookup = settlement_cells_for(state);
    let scratch = scratch_for(state);
    let found = {
        let mut scratch = scratch.borrow_mut();
        upgrade.search(
            net,
            (start, goal),
            &sett_lookup.mask,
            FindMeshPathOpts {
                min_cost_per_meter,
                max_raw_meters: Some(UPGRADE_SEARCH_BOUND_RATIO * current_length_km * 1000.0),
                max_cost: Some(if force { f64::INFINITY } else { status_quo * (1.0 + 1e-9) }),
                scratch: Some(&mut scratch),
            },
        )
    };
    let found = found?;
    let (path, _) = through_towns_on_the_way(
        state,
        net,
        &found.path,
        &sett_lookup.set,
        |net, u, v, i, _t| on_line(state, net, tier, river_threshold, u, v, i).build.is_finite(),
        |_net, _p, _a, _b| Some(tier),
    );

    let candidate = upgrade.candidate(net, &net.links[link_idx], &path, tier_u, status_quo);
    Some(UpgradeLine { cells: path, candidate, valid_box })
}

/// §6.6 steps 3–4: add the line, raise every edge of it below `tier` to `tier`, and move the link
/// onto it. Road on the old line falls back to what the links still using it need.
pub fn apply_upgrade_line(state: &WorldState, net: &mut LandNetwork, link_idx: usize, line: &UpgradeLine, tier_u: UpgradeTier) {
    apply_upgrade_line_with_users(state, net, link_idx, line, tier_u, None);
}

pub fn apply_upgrade_line_with_users(
    state: &WorldState,
    net: &mut LandNetwork,
    link_idx: usize,
    line: &UpgradeLine,
    tier_u: UpgradeTier,
    users: Option<&mut EdgeUsers>,
) {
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
    let old = if let Some(u) = users {
        let prev = net.links[link_idx].cells.clone();
        move_link(u, net, link_idx, line.cells.clone());
        let keys = edge_keys_of(&prev);
        settle_surfaces(net, &keys, Some(u));
        prune_unused_edges(state, net, &keys, Some(u));
        return;
    } else {
        std::mem::replace(&mut net.links[link_idx].cells, line.cells.clone())
    };
    let keys = edge_keys_of(&old);
    settle_surfaces(net, &keys, None);
    prune_unused_edges(state, net, &keys, None);
}
