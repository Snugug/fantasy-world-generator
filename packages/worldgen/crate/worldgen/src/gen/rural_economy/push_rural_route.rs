//! Port of packages/generator/src/rural-economy/push-rural-route.ts.

use super::generate_rural_economy_args::GenerateRuralEconomyArgs;
use super::is_too_close::RuralEconomyIsTooClose;
use super::routes::RuralEconomyRoutes;
use super::spur_priority::RuralEconomySpurPriority;
use crate::core::{
    LandRouteSurface, Route, RouteMedium, RouteTraffic, RuralSite, RuralSiteKind, WorldState, RURAL_ROUTE_KEY_ORDER,
};
use crate::gen::det_geo::haversine_meters;
use crate::gen::det_math::det_cos;
use crate::gen::min_heap::MinHeap;
use crate::gen::road_graph::smooth_single_road_chain_coords::{smooth_single_road_chain_coords, SettlementByCell};
use fmg_js::jsb::{Float32Array, Uint32Array};
use fmg_js::math::hypot2;
use fmg_js::{fround, max};
use std::f64::consts::PI;

/// The `pushRuralRoute` closure.
#[allow(clippy::too_many_arguments)]
fn push_rural_route(
    state: &WorldState,
    settlement_by_cell: &SettlementByCell,
    r: f64,
    rural_routes: &mut Vec<Route>,
    site: &RuralSite,
    cell_chain_from_network: &[u32],
    start_coord: [f64; 2],
    from_settlement_id: i32,
    surface: LandRouteSurface,
) -> Vec<[f64; 2]> {
    let mut smooth_pts: Vec<[f64; 2]>;
    if cell_chain_from_network.len() >= 2 {
        smooth_pts = {
            let chain: Vec<usize> = cell_chain_from_network.iter().map(|&c| c as usize).collect();
            smooth_single_road_chain_coords(state, &chain, settlement_by_cell)
        };
        if smooth_pts.len() >= 2 {
            smooth_pts[0] = [fround(start_coord[0]), fround(start_coord[1])];
            let last = smooth_pts.len() - 1;
            smooth_pts[last] = [fround(site.lon), fround(site.lat)];
        }
    } else {
        smooth_pts = vec![[fround(start_coord[0]), fround(start_coord[1])], [fround(site.lon), fround(site.lat)]];
    }
    if smooth_pts.len() < 2 {
        return Vec::new();
    }
    let mut flat = Float32Array::zeros(smooth_pts.len() * 2);
    let mut length_m = 0.0;
    for i in 0..smooth_pts.len() {
        flat[i * 2] = smooth_pts[i][0] as f32;
        flat[i * 2 + 1] = smooth_pts[i][1] as f32;
        if i > 0 {
            length_m +=
                haversine_meters(smooth_pts[i - 1][0], smooth_pts[i - 1][1], smooth_pts[i][0], smooth_pts[i][1], r);
        }
    }
    let route = Route {
        id: 900_000 + site.id,
        medium: RouteMedium::Land,
        surface: Some(surface),
        cell_path: Uint32Array::from(cell_chain_from_network.to_vec()),
        coordinates: flat,
        tunnel_spans: None,
        shared_spans: None,
        from_settlement_id,
        to_settlement_id: -1,
        to_rural_site_id: Some(site.id),
        traffic: RouteTraffic {
            trade: if surface == LandRouteSurface::UnpavedRoad { 0.32 } else { 0.16 },
            administrative: 0.0,
            pilgrimage: 0.0,
            military: 0.0,
        },
        pinned: false,
        length_meters: Some(length_m),
        surface_before_rail: None,
        key_order: RURAL_ROUTE_KEY_ORDER.to_vec(),
    };
    rural_routes.push(route);
    smooth_pts
}

/// The point of the polyline `pts` nearest `p` (planar in degrees, as the TS spur geometry is).
fn nearest_point_on(pts: &[[f64; 2]], p: [f64; 2]) -> [f64; 2] {
    let mut best = pts[0];
    let mut best_d = f64::INFINITY;
    for w in pts.windows(2) {
        let (a, b) = (w[0], w[1]);
        let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
        let l2 = dx * dx + dy * dy;
        let t = if l2 == 0.0 { 0.0 } else { (((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2).clamp(0.0, 1.0) };
        let q = [a[0] + t * dx, a[1] + t * dy];
        let d = (q[0] - p[0]) * (q[0] - p[0]) + (q[1] - p[1]) * (q[1] - p[1]);
        if d < best_d {
            best_d = d;
            best = q;
        }
    }
    best
}

/// Part of `generateRuralEconomy`: `pushRuralRoute`.
pub fn rural_economy_push_rural_route(
    args: &mut GenerateRuralEconomyArgs,
    routes_part: RuralEconomyRoutes,
    is_too_close_part: RuralEconomyIsTooClose,
    spur_priority_part: RuralEconomySpurPriority,
) {
    let state = &*args.state;
    let RuralEconomyRoutes { n, mut rural_routes, .. } = routes_part;
    let RuralEconomyIsTooClose { mut rural_sites, .. } = is_too_close_part;
    let RuralEconomySpurPriority {
        max_spur_hops,
        r,
        mut dist_arr,
        mut hops_arr,
        mut network_coord_by_cell,
        mut network_sett_by_cell,
        mut parent_arr,
        mut search_gen,
        mut seen_arr,
        settlement_by_cell,
        sites_for_spurs,
    } = spur_priority_part;
    let (mesh, cells) = (&state.mesh, &state.cells);
    let mut heap = MinHeap::new();
    // `settlementByCell` as road-graph takes it (cell -> settlement; the last settlement on a cell wins).
    let mut smooth_sbc: SettlementByCell = SettlementByCell::default();
    for &si in settlement_by_cell.values() {
        let s = &state.settlements[si];
        smooth_sbc.insert(s.cell_id as usize, s);
    }
    for &si in &sites_for_spurs {
        let site = &rural_sites[si];
        let start_cell = site.cell_id;
        if start_cell as usize >= n {
            continue;
        }

        let is_cart_spur = matches!(
            site.kind,
            RuralSiteKind::Mine
                | RuralSiteKind::Quarry
                | RuralSiteKind::Smelter
                | RuralSiteKind::Saltworks
                | RuralSiteKind::KilnWorks
                | RuralSiteKind::BreweryWinery
        );
        let spur_surface = if is_cart_spur { LandRouteSurface::UnpavedRoad } else { LandRouteSurface::Trail };

        if let Some(&direct_target) = network_coord_by_cell.get(&start_cell) {
            let d = hypot2(direct_target[0] - site.lon, direct_target[1] - site.lat);
            if d > 0.0004 {
                let from_id =
                    network_sett_by_cell.get(&start_cell).copied().unwrap_or(site.nearest_settlement_id as i32);
                push_rural_route(
                    state,
                    &smooth_sbc,
                    r,
                    &mut rural_routes,
                    site,
                    &[start_cell],
                    direct_target,
                    from_id,
                    spur_surface,
                );
            }
            continue;
        }

        // Bounded Dijkstra over dry land cells to the nearest road/settlement/trunk-spur cell
        search_gen += 1;
        heap.clear();
        let sc = start_cell as usize;
        seen_arr[sc] = search_gen;
        dist_arr[sc] = 0.0;
        parent_arr[sc] = -1;
        hops_arr[sc] = 0;
        heap.push(start_cell as u32, 0.0);

        let mut goal_cell: i64 = -1;
        while heap.size() > 0 {
            let d_u = heap.peek_key();
            let u = heap.pop_id() as usize;
            if d_u > dist_arr[u] + 1e-12 {
                continue;
            }
            if u != sc && network_coord_by_cell.contains_key(&(u as u32)) {
                goal_cell = u as i64;
                break;
            }
            let h_u = hops_arr[u];
            if h_u >= max_spur_hops {
                continue;
            }

            let u_lon = mesh.cell_lon[u] as f64;
            let u_lat = mesh.cell_lat[u] as f64;
            let u_elev = cells.elevation_meters[u] as f64;
            let cos_lat = max(0.2, det_cos((u_lat * PI) / 180.0));
            let s_off = mesh.cell_neighbor_offsets[u] as usize;
            let e_off = mesh.cell_neighbor_offsets[u + 1] as usize;
            for k in s_off..e_off {
                let v = mesh.cell_neighbor_ids[k] as usize;
                let v_elev = cells.elevation_meters[v] as f64;
                if v_elev < 0.0 || cells.waterbody_id[v] != -1 {
                    continue;
                }
                let dx = (mesh.cell_lon[v] as f64 - u_lon) * cos_lat;
                let dy = mesh.cell_lat[v] as f64 - u_lat;
                let step_dist = hypot2(dx, dy);
                let climb = (v_elev - u_elev).abs();
                let river_pen = if cells.runoff_flux[v] as f64 >= 14.0 { 0.55 } else { 0.0 };
                let step_cost = step_dist * (1.0 + climb / 260.0 + river_pen);
                let nd = d_u + step_cost;

                if seen_arr[v] != search_gen || nd < dist_arr[v] {
                    seen_arr[v] = search_gen;
                    dist_arr[v] = nd;
                    parent_arr[v] = u as i32;
                    hops_arr[v] = h_u + 1;
                    heap.push(v as u32, nd);
                }
            }
        }

        if goal_cell >= 0 {
            let goal = goal_cell as u32;
            // Trace goalCell -> ... -> startCell (from settlement/road OUTWARD to the rural site!)
            let mut cell_chain_from_network: Vec<u32> = Vec::new();
            let mut cur = goal_cell;
            while cur >= 0 {
                cell_chain_from_network.push(cur as u32);
                if cur == start_cell as i64 {
                    break;
                }
                cur = parent_arr[cur as usize] as i64;
            }
            let start_coord = network_coord_by_cell
                .get(&goal)
                .copied()
                .unwrap_or([mesh.cell_lon[goal as usize] as f64, mesh.cell_lat[goal as usize] as f64]);
            let from_id = settlement_by_cell
                .get(&goal)
                .map(|&i| state.settlements[i].id as i32)
                .or_else(|| network_sett_by_cell.get(&goal).copied())
                .unwrap_or(site.nearest_settlement_id as i32);
            let spur_pts = push_rural_route(
                state,
                &smooth_sbc,
                r,
                &mut rural_routes,
                site,
                &cell_chain_from_network,
                start_coord,
                from_id,
                spur_surface,
            );

            // Register spur cells so neighboring mines/smelters branch cleanly off this haulage road
            for &cid in &cell_chain_from_network[1..] {
                if let std::collections::hash_map::Entry::Vacant(e) = network_coord_by_cell.entry(cid) {
                    let centre = [mesh.cell_lon[cid as usize] as f64, mesh.cell_lat[cid as usize] as f64];
                    e.insert(if cid == start_cell {
                        [site.lon, site.lat]
                    } else if !crate::compat::ts_compat() && spur_pts.len() >= 2 {
                        // Fix (crate::compat): a spur that later branches here starts on this
                        // spur's road, not at the cell centre the road does not pass through.
                        nearest_point_on(&spur_pts, centre)
                    } else {
                        centre
                    });
                    network_sett_by_cell.insert(cid, from_id);
                }
            }
        }
    }
    // Deterministic ordering by id
    fmg_js::sort::sort_by(&mut rural_sites, |a, b2| a.id as f64 - b2.id as f64);
    fmg_js::sort::sort_by(&mut rural_routes, |a, b2| a.id as f64 - b2.id as f64);
    let state = &mut *args.state;
    state.rural_sites = Some(rural_sites);
    state.set_rural_routes(rural_routes);
}
