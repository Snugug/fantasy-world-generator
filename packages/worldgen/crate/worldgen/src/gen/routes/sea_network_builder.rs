//! Maritime ocean-basin spanning trees (2A) and regional coastal cabotage / cross-sea trade
//! routes (2B), extracted from `emit_sea_route.rs`.

use super::emit_sea_route::{pair_key_for, RoutesEmitSeaRoute};
use super::find_sea_path::{find_sea_path, shortest_land_network_distance};
use super::resolve_settlement_harbor::resolve_settlement_harbor;
use super::segment_stays_ocean::find_safe_ocean_crossing;
use crate::core::{AdministrativeTier, RouteMedium, Settlement, WorldState};
use crate::gen::det_geo::{haversine_lat_lower_bound_meters, haversine_meters};
use crate::gen::road_graph::is_ocean_cell;
use fmg_js::{JsMap, JsSet};
use rustc_hash::FxHashSet;

/// Builds per-ocean-basin maritime spanning trees and regional coastal cabotage routes.
pub(super) fn build_sea_network_routes<'s>(state: &'s WorldState, part: &mut RoutesEmitSeaRoute<'s>) {
    let meta = &state.meta;
    let mesh = &state.mesh;

    // 2A. Group harbors by connected ocean basin.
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
                if ocean_comp[nb] == -1 && is_ocean_cell(state, nb) && find_safe_ocean_crossing(state, cur, nb).is_some() {
                    ocean_comp[nb] = oc_id;
                    oq.push(nb);
                }
            }
        }
    }
    let mut harbors_by_basin: JsMap<i32, Vec<&'s Settlement>> = JsMap::default();
    for &h in &part.harbors {
        let Some(resolved) = resolve_settlement_harbor(state, h, Some(&mut part.harbor_cache)) else { continue };
        let mut basins: JsSet<i32> = JsSet::default();
        for &oc in &resolved.ocean_cells {
            if ocean_comp[oc] >= 0 {
                basins.insert(ocean_comp[oc]);
            }
        }
        for b_id in basins {
            harbors_by_basin.entry(b_id).or_default().push(h);
        }
    }

    // Maritime spanning tree per ocean basin.
    for basin_harbors in harbors_by_basin.values() {
        if basin_harbors.len() < 2 {
            continue;
        }
        let mut in_sea_tree: FxHashSet<u32> = FxHashSet::default();
        in_sea_tree.insert(basin_harbors[0].id);
        let mut guard = 0;
        while in_sea_tree.len() < basin_harbors.len() && {
            let g = guard;
            guard += 1;
            g < basin_harbors.len() + 4
        } {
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
                    if haversine_lat_lower_bound_meters(src.lon, src.lat, dst.lon, dst.lat, meta.planet_radius_meters) >= best_d {
                        continue;
                    }
                    let d = haversine_meters(src.lon, src.lat, dst.lon, dst.lat, meta.planet_radius_meters);
                    if d < best_d {
                        best_d = d;
                        best_src = Some(src);
                    }
                }
                if let Some(src) = best_src {
                    bridge_cands.push((src, dst, best_d));
                }
            }
            fmg_js::sort::sort_by(&mut bridge_cands, |x, y| x.2 - y.2);
            if bridge_cands.is_empty() {
                break;
            }
            let mut bridged = false;
            for &(src, dst, _) in bridge_cands.iter().take(4) {
                let sea_result = find_sea_path(
                    state,
                    src,
                    dst,
                    &part.existing_sea_edges,
                    f64::INFINITY,
                    Some(&mut part.route_scratch),
                    None,
                    None,
                    Some(&mut part.harbor_cache),
                );
                if let Some(sea_result) = sea_result {
                    if !sea_result.ocean_path.is_empty() {
                        part.emit_sea_route(state, src, dst, &sea_result);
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
    part.harbors_by_basin = harbors_by_basin;

    // 2B. Regional coastal cabotage & cross-sea trade routes.
    let harbors = part.harbors.clone();
    for &a in &harbors {
        if a.administrative_tier == AdministrativeTier::None {
            continue;
        }
        let mut candidates: Vec<(&'s Settlement, f64)> = harbors
            .iter()
            .copied()
            .filter(|b| b.id != a.id)
            .map(|b| (b, haversine_meters(a.lon, a.lat, b.lon, b.lat, meta.planet_radius_meters)))
            .collect();
        fmg_js::sort::sort_by(&mut candidates, |x, y| x.1 - y.1);

        let max_port_links = match a.administrative_tier {
            AdministrativeTier::Capital => 4,
            AdministrativeTier::Provincial => 3,
            _ => 2,
        };
        let mut port_links = part.sea_network_adj.get(&(a.id as i64)).map_or(0, |l| l.len());

        for &(b, cand_dist) in candidates.iter().take(4) {
            if port_links >= max_port_links {
                break;
            }
            let sea_key = pair_key_for(RouteMedium::Sea, a.id as i64, b.id as i64);
            if part.connected_pairs.contains(&sea_key) {
                continue;
            }
            let Some(sea_result) = find_sea_path(
                state,
                a,
                b,
                &part.existing_sea_edges,
                cand_dist * 3.2,
                Some(&mut part.route_scratch),
                None,
                None,
                Some(&mut part.harbor_cache),
            ) else {
                continue;
            };
            if sea_result.ocean_path.is_empty() {
                continue;
            }
            let existing_sea_dist = shortest_land_network_distance(&part.sea_network_adj, a.id as i64, b.id as i64);
            if existing_sea_dist <= sea_result.length_meters * 1.65 {
                continue;
            }
            let land_dist = shortest_land_network_distance(&part.land_network_adj, a.id as i64, b.id as i64);
            if port_links > 0 && land_dist.is_finite() && sea_result.length_meters > land_dist * 6.0 {
                continue;
            }
            part.emit_sea_route(state, a, b, &sea_result);
            port_links += 1;
        }
    }
}
