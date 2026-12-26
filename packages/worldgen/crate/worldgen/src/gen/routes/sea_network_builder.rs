//! Maritime ocean-basin spanning trees (2A) and regional coastal cabotage / cross-sea trade
//! routes (2B), extracted from `emit_sea_route.rs`.

use super::emit_sea_route::{pair_key_for, RoutesEmitSeaRoute};
use super::find_sea_path::{find_sea_path, shortest_land_network_distance, OceanCellOverrides, SeaEnds};
use super::resolve_settlement_harbor::resolve_settlement_harbor;
use super::segment_stays_ocean::find_safe_ocean_crossing_in;
use crate::core::{AdministrativeTier, RouteMedium, Settlement, WorldState};
use crate::core::geo::{haversine_lat_lower_bound_meters, haversine_meters};
use crate::gen::road_graph::{get_route_spatial_cache, is_ocean_cell};
use std::sync::atomic::Ordering;
use rustc_hash::FxHashSet;
use std::collections::{BTreeMap, BTreeSet};

/// Labels every ocean cell with the id of its connected ocean basin (-1 for other cells).
fn label_ocean_basins(state: &WorldState) -> Vec<i32> {
    let mesh = &state.mesh;
    let spatial = get_route_spatial_cache(state);
    let n = mesh.cell_count as usize;
    let mut ocean_comp = vec![-1i32; n];
    let mut next_ocean_comp = 0;
    let mut oq: Vec<usize> = Vec::new();
    for c in 0..n {
        if ocean_comp[c] != -1 || !is_ocean_cell(state, c) {
            continue;
        }
        let oc_id = next_ocean_comp;
        next_ocean_comp += 1;
        ocean_comp[c] = oc_id;
        oq.clear();
        oq.push(c);
        let mut qi = 0;
        while qi < oq.len() {
            let cur = oq[qi];
            qi += 1;
            let s = mesh.cell_neighbor_offsets[cur] as usize;
            let e = mesh.cell_neighbor_offsets[cur + 1] as usize;
            for k in s..e {
                let nb = mesh.cell_neighbor_ids[k] as usize;
                if ocean_comp[nb] != -1 || !is_ocean_cell(state, nb) {
                    continue;
                }
                let mut step = spatial.sea_step[k].load(Ordering::Relaxed);
                if step == 0 {
                    step = if find_safe_ocean_crossing_in(&spatial, state, cur, nb).is_some() { 1 } else { -1 };
                    spatial.sea_step[k].store(step, Ordering::Relaxed);
                }
                if step > 0 {
                    ocean_comp[nb] = oc_id;
                    oq.push(nb);
                }
            }
        }
    }
    ocean_comp
}

/// Lists the harbors on each ocean basin (a harbor fronting several basins is in each).
fn group_harbors_by_basin<'s>(
    state: &'s WorldState,
    part: &mut RoutesEmitSeaRoute<'s>,
    ocean_comp: &[i32],
) -> BTreeMap<i32, Vec<&'s Settlement>> {
    let mut harbors_by_basin: BTreeMap<i32, Vec<&'s Settlement>> = BTreeMap::new();
    for &h in &part.harbors {
        let Some(resolved) = resolve_settlement_harbor(state, h, Some(&mut part.harbor_cache)) else { continue };
        let mut basins: BTreeSet<i32> = BTreeSet::new();
        for &oc in &resolved.ocean_cells {
            if ocean_comp[oc] >= 0 {
                basins.insert(ocean_comp[oc]);
            }
        }
        for b_id in basins {
            harbors_by_basin.entry(b_id).or_default().push(h);
        }
    }
    harbors_by_basin
}

/// For every harbor not yet in the tree, its nearest harbor in the tree: `(src, dst, meters)`,
/// nearest pair first.
fn nearest_links_into_tree<'s>(
    basin_harbors: &[&'s Settlement],
    in_sea_tree: &FxHashSet<u32>,
    planet_radius_meters: f64,
) -> Vec<(&'s Settlement, &'s Settlement, f64)> {
    let mut bridge_cands: Vec<(&'s Settlement, &'s Settlement, f64)> = Vec::new();
    for &dst in basin_harbors {
        if in_sea_tree.contains(&dst.id) {
            continue;
        }
        let mut best_src: Option<&'s Settlement> = None;
        let mut best_d = f64::INFINITY;
        for &src in basin_harbors {
            if !in_sea_tree.contains(&src.id) {
                continue;
            }
            // `d < best_d` cannot hold when this bound already reaches `best_d`.
            if haversine_lat_lower_bound_meters(src.lon, src.lat, dst.lon, dst.lat, planet_radius_meters) >= best_d {
                continue;
            }
            let d = haversine_meters(src.lon, src.lat, dst.lon, dst.lat, planet_radius_meters);
            if d < best_d {
                best_d = d;
                best_src = Some(src);
            }
        }
        if let Some(src) = best_src {
            bridge_cands.push((src, dst, best_d));
        }
    }
    bridge_cands.sort_by(|x, y| x.2.total_cmp(&y.2));
    bridge_cands
}

/// Maritime spanning tree of one ocean basin: repeatedly links the nearest outside harbor that a
/// sea path reaches (of the 4 nearest), giving up on the nearest one when none does.
fn span_basin_with_sea_routes<'s>(state: &'s WorldState, part: &mut RoutesEmitSeaRoute<'s>, basin_harbors: &[&'s Settlement]) {
    let mut in_sea_tree: FxHashSet<u32> = FxHashSet::default();
    in_sea_tree.insert(basin_harbors[0].id);
    let mut guard = 0;
    while in_sea_tree.len() < basin_harbors.len() && {
        let g = guard;
        guard += 1;
        g < basin_harbors.len() + 4
    } {
        let bridge_cands = nearest_links_into_tree(basin_harbors, &in_sea_tree, state.meta.planet_radius_meters);
        if bridge_cands.is_empty() {
            break;
        }
        let mut bridged = false;
        for &(src, dst, _) in bridge_cands.iter().take(4) {
            let sea_result = find_sea_path(
                state, SeaEnds { from_settlement: src, to_settlement: dst }, &part.existing_sea_edges, f64::INFINITY,
                Some(&mut part.route_scratch),
                OceanCellOverrides { start_oceans_override: None, goal_oceans_override: None },
                Some(&mut part.harbor_cache),
            );
            if let Some(sea_result) = sea_result {
                if !sea_result.ocean_path.is_empty() {
                    part.emit_sea_route(src, dst, &sea_result);
                    in_sea_tree.insert(dst.id);
                    bridged = true;
                    break;
                }
            }
        }
        if !bridged {
            in_sea_tree.insert(bridge_cands[0].1.id);
        }
    }
}

fn regional_sea_max_meters(cand_dist: f64, existing_sea_dist: f64, land_dist: f64, port_links: usize) -> f64 {
    let mut max_m = cand_dist * 3.2;
    if existing_sea_dist.is_finite() {
        max_m = max_m.min(existing_sea_dist / 1.65 + 1.0);
    }
    if port_links > 0 && land_dist.is_finite() {
        max_m = max_m.min(land_dist * 6.0 + 1.0);
    }
    max_m
}

/// Regional coastal cabotage & cross-sea trade routes from harbor `a` to its 4 nearest harbors,
/// where the sea route beats the existing sea and land networks, up to the port's link limit.
fn add_regional_sea_links<'s>(state: &'s WorldState, part: &mut RoutesEmitSeaRoute<'s>, a: &'s Settlement, harbors: &[&'s Settlement]) {
    let meta = &state.meta;
    let mut candidates: Vec<(&'s Settlement, f64)> = harbors
        .iter()
        .copied()
        .filter(|b| b.id != a.id)
        .map(|b| (b, haversine_meters(a.lon, a.lat, b.lon, b.lat, meta.planet_radius_meters)))
        .collect();
    candidates.sort_by(|x, y| x.1.total_cmp(&y.1));
    let max_port_links = match a.administrative_tier {
        AdministrativeTier::Capital => 4,
        AdministrativeTier::Provincial => 3,
        _ => 2,
    };
    let mut port_links = part.sea_network_adj.get(&(a.id as i64)).map_or(0, |l| l.len());
    for &(b, cand_dist) in candidates.iter().take(4) {
        if port_links >= max_port_links || part.connected_pairs.contains(&pair_key_for(RouteMedium::Sea, a.id as i64, b.id as i64)) {
            continue;
        }
        let existing_sea_dist = shortest_land_network_distance(&part.sea_network_adj, a.id as i64, b.id as i64);
        if existing_sea_dist <= cand_dist * 1.65 {
            continue;
        }
        let land_dist = if port_links > 0 { shortest_land_network_distance(&part.land_network_adj, a.id as i64, b.id as i64) } else { f64::INFINITY };
        if port_links > 0 && land_dist.is_finite() && cand_dist > land_dist * 6.0 {
            continue;
        }
        let max_m = regional_sea_max_meters(cand_dist, existing_sea_dist, land_dist, port_links);
        let Some(sea_result) = find_sea_path(
            state, SeaEnds { from_settlement: a, to_settlement: b }, &part.existing_sea_edges, max_m,
            Some(&mut part.route_scratch),
            OceanCellOverrides { start_oceans_override: None, goal_oceans_override: None },
            Some(&mut part.harbor_cache),
        ) else {
            continue;
        };
        if sea_result.ocean_path.is_empty()
            || existing_sea_dist <= sea_result.length_meters * 1.65
            || (port_links > 0 && land_dist.is_finite() && sea_result.length_meters > land_dist * 6.0)
        {
            continue;
        }
        part.emit_sea_route(a, b, &sea_result);
        port_links += 1;
    }
}

/// 2A. Groups the harbors by connected ocean basin and spans each basin with a maritime tree.
pub(super) fn span_ocean_basins<'s>(state: &'s WorldState, part: &mut RoutesEmitSeaRoute<'s>) {
    let ocean_comp = label_ocean_basins(state);
    let harbors_by_basin = group_harbors_by_basin(state, part, &ocean_comp);
    for basin_harbors in harbors_by_basin.values() {
        if basin_harbors.len() < 2 {
            continue;
        }
        span_basin_with_sea_routes(state, part, basin_harbors);
    }
    part.harbors_by_basin = harbors_by_basin;
}

/// 2B. Regional coastal cabotage & cross-sea trade routes (reads the land network's distances).
pub(super) fn add_regional_sea_routes<'s>(state: &'s WorldState, part: &mut RoutesEmitSeaRoute<'s>) {
    let harbors = part.harbors.clone();
    for &a in &harbors {
        if a.administrative_tier == AdministrativeTier::None {
            continue;
        }
        add_regional_sea_links(state, part, a, &harbors);
    }
}
