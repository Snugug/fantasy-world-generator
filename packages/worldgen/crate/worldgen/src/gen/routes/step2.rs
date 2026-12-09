//! Port of packages/generator/src/routes/step2.ts.

use super::build_safe_sea_coordinates::build_safe_sea_coordinates;
use super::emit_sea_route::{new_route, pair_key_for, RoutesEmitSeaRoute};
use super::find_sea_path::find_sea_path;
use super::resolve_river_mouth_exit_2::RoutesResolveRiverMouthExitResolveRiverMouthExit;
use super::resolve_settlement_harbor::resolve_settlement_harbor;
use super::segment_stays_ocean::segment_stays_ocean;
use crate::core::{River, RouteMedium, RouteTraffic, Settlement, WorldState};
use crate::gen::det_geo::{haversine_lat_lower_bound_meters, haversine_meters};
use crate::gen::spline::Point2D;
use crate::gen::voronoi_geom::find_nearest_cell;
use fmg_js::fround;
use fmg_js::jsb::{Float32Array, Uint32Array};

/// Part of `routesResolveRiverMouthExit`: set-up.
pub fn routes_resolve_river_mouth_exit_step2<'s>(
    state: &'s WorldState,
    part: &mut RoutesEmitSeaRoute<'s>,
    rme: &RoutesResolveRiverMouthExitResolveRiverMouthExit,
) {
    let mesh = &state.mesh;
    let meta = &state.meta;
    let r = meta.planet_radius_meters;
    let river_threshold = part.river_threshold;
    let diag_meters = rme.diag_meters;
    let ordered: Vec<&'s Settlement> = part.ordered_settlements.clone();
    let harbors: Vec<&'s Settlement> = part.harbors.clone();
    for &s in &ordered {
        if part.harbor_id_set.contains(&s.id) {
            continue;
        }
        let mut best_river: Option<&River> = None;
        let mut best_v_idx: i64 = -1;
        let mut best_snap_dist = rme.max_river_bank_snap_meters;
        for rv in &state.rivers {
            if rv.mouth_waterbody_id != 0 || rv.coordinates.len() < 6 {
                continue;
            }
            let v_count = rv.coordinates.len() / 2;
            for vi in 0..v_count - 1 {
                if (rv.discharge_at_vertex.get(vi).map_or(0.0, |&d| d as f64)) < river_threshold * 0.6 {
                    continue;
                }
                let rx = rv.coordinates[vi * 2] as f64;
                let ry = rv.coordinates[vi * 2 + 1] as f64;
                // `d >= best_snap_dist` below whenever this bound already is.
                if haversine_lat_lower_bound_meters(s.lon, s.lat, rx, ry, r) >= best_snap_dist {
                    continue;
                }
                let d = haversine_meters(s.lon, s.lat, rx, ry, r);
                if d >= best_snap_dist {
                    continue;
                }
                if d > rme.max_cross_cell_river_snap_meters && find_nearest_cell(mesh, rx, ry, s.cell_id as f64) != s.cell_id as usize {
                    continue;
                }
                best_snap_dist = d;
                best_river = Some(rv);
                best_v_idx = vi as i64;
            }
        }

        let Some(best_river) = best_river else { continue };
        if best_v_idx < 0 {
            continue;
        }
        let best_v_idx = best_v_idx as usize;
        let bc = |k: usize| best_river.coordinates[k] as f64;
        let v_count = best_river.coordinates.len() / 2;
        let mouth_lon = bc((v_count - 1) * 2);
        let mouth_lat = bc((v_count - 1) * 2 + 1);
        let river_to_sea_dist = haversine_meters(s.lon, s.lat, mouth_lon, mouth_lat, r);
        if river_to_sea_dist > diag_meters * 0.22 {
            continue;
        }

        let Some(mouth_exit) = rme.resolve_river_mouth_exit(state, best_river, s.cell_id as usize) else { continue };

        let mut mouth_port: Option<&'s Settlement> = None;
        let mut mouth_port_stop_idx = v_count - 1;
        for &h in &harbors {
            if h.cell_id as usize != mouth_exit.mouth_cell {
                continue;
            }
            let mut closest_d = f64::INFINITY;
            let mut closest_idx = v_count - 1;
            for vi in best_v_idx..v_count {
                let d = haversine_meters(h.lon, h.lat, bc(vi * 2), bc(vi * 2 + 1), r);
                if d < closest_d {
                    closest_d = d;
                    closest_idx = vi;
                }
            }
            if closest_d <= rme.max_mouth_port_snap_meters && closest_idx > best_v_idx {
                mouth_port = Some(h);
                mouth_port_stop_idx = closest_idx;
                break;
            }
        }

        if let Some(mouth_port) = mouth_port {
            let r_key = pair_key_for(RouteMedium::River, s.id as i64, mouth_port.id as i64);
            if part.connected_pairs.contains(&r_key) {
                continue;
            }
            let mut river_coords: Vec<f32> = Vec::new();
            for vi in best_v_idx..=mouth_port_stop_idx {
                river_coords.push(best_river.coordinates[vi * 2]);
                river_coords.push(best_river.coordinates[vi * 2 + 1]);
            }
            if river_coords.len() < 4 {
                continue;
            }
            let id = part.next_route_id;
            part.next_route_id += 1;
            part.routes.push(new_route(
                id,
                RouteMedium::River,
                Uint32Array::from(vec![s.cell_id, mouth_port.cell_id]),
                Float32Array::from(river_coords),
                s.id as i32,
                mouth_port.id as i32,
                RouteTraffic { trade: 0.8, administrative: 0.3, pilgrimage: 0.2, military: 0.25 },
            ));
            part.connected_pairs.insert(r_key);
        } else {
            let mut virtual_mouth_settlement: Settlement = s.clone();
            virtual_mouth_settlement.cell_id = mouth_exit.mouth_cell as u32;
            virtual_mouth_settlement.lon = mouth_exit.mouth_sea_pt[0];
            virtual_mouth_settlement.lat = mouth_exit.mouth_sea_pt[1];
            let mut nearest_ports: Vec<(&'s Settlement, f64)> =
                harbors.iter().map(|&h| (h, haversine_meters(mouth_lon, mouth_lat, h.lon, h.lat, r))).collect();
            fmg_js::sort::sort_by(&mut nearest_ports, |x, y| x.1 - y.1);
            nearest_ports.truncate(3);

            for &(h, d) in &nearest_ports {
                let r_key = pair_key_for(RouteMedium::River, s.id as i64, h.id as i64);
                if part.connected_pairs.contains(&r_key) {
                    break;
                }
                let Some(dst_harbor) = resolve_settlement_harbor(state, h, Some(&mut part.harbor_cache)) else { continue };

                let Some(sea_leg) = find_sea_path(
                    state,
                    &virtual_mouth_settlement,
                    h,
                    &part.existing_sea_edges,
                    d * 3.5,
                    Some(&mut part.route_scratch),
                    Some(&[mouth_exit.mouth_ocean_cell]),
                    Some(&dst_harbor.ocean_cells),
                    Some(&mut part.harbor_cache),
                ) else {
                    continue;
                };
                if sea_leg.ocean_path.is_empty() {
                    continue;
                }

                let sea_coords = build_safe_sea_coordinates(
                    state,
                    &sea_leg.ocean_path,
                    &virtual_mouth_settlement,
                    h,
                    Some(mouth_exit.mouth_sea_pt),
                    Some(dst_harbor.sea_pt),
                    Some(&mut part.harbor_cache),
                );
                if sea_coords.len() < 4 {
                    continue;
                }

                let first_sea_pt: Point2D = [sea_coords[0] as f64, sea_coords[1] as f64];
                if (first_sea_pt[0] != mouth_exit.mouth_sea_pt[0] || first_sea_pt[1] != mouth_exit.mouth_sea_pt[1])
                    && !segment_stays_ocean(state, mouth_exit.mouth_sea_pt, first_sea_pt, mouth_exit.mouth_ocean_cell)
                {
                    continue;
                }

                for k in 0..sea_leg.ocean_path.len() - 1 {
                    let u = sea_leg.ocean_path[k];
                    let v = sea_leg.ocean_path[k + 1];
                    part.existing_sea_edges.insert(if u < v { (u, v) } else { (v, u) });
                }

                let mut combined: Vec<f64> = Vec::new();
                let mut push_pair = |lon: f64, lat: f64| {
                    let fx = fround(lon);
                    let fy = fround(lat);
                    let len = combined.len();
                    if len < 2 || combined[len - 2] != fx || combined[len - 1] != fy {
                        combined.push(fx);
                        combined.push(fy);
                    }
                };
                for vi in best_v_idx..=mouth_exit.river_end_idx {
                    push_pair(bc(vi * 2), bc(vi * 2 + 1));
                }
                push_pair(mouth_exit.mouth_sea_pt[0], mouth_exit.mouth_sea_pt[1]);
                let mut k = 0;
                while k < sea_coords.len() {
                    push_pair(sea_coords[k] as f64, sea_coords[k + 1] as f64);
                    k += 2;
                }
                if combined.len() < 4 {
                    continue;
                }

                let id = part.next_route_id;
                part.next_route_id += 1;
                part.routes.push(new_route(
                    id,
                    RouteMedium::River,
                    Uint32Array::from(vec![s.cell_id, h.cell_id]),
                    Float32Array::from(combined.iter().map(|&x| x as f32).collect::<Vec<f32>>()),
                    s.id as i32,
                    h.id as i32,
                    RouteTraffic { trade: 0.8, administrative: 0.25, pilgrimage: 0.2, military: 0.25 },
                ));
                part.connected_pairs.insert(r_key);
                break;
            }
        }
    }
}
