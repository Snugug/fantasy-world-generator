//! River trade entry point and sea-harbor continuation helper for `RiverNavigationGraph`.

use super::build_safe_sea_coordinates::build_safe_sea_coordinates_with_tangent;
use super::emit_sea_route::{new_route, pair_key_for, RoutesEmitSeaRoute};
use super::find_sea_path::find_sea_path;
use super::resolve_river_mouth_exit_2::{RiverMouthExit, RoutesResolveRiverMouthExitResolveRiverMouthExit};
use super::resolve_settlement_harbor::resolve_settlement_harbor;
use super::river_graph::route_river_network;
use super::river_mouth_link::{push_dedup_f32, smooth_mouth_seam};
use super::segment_stays_ocean::segment_stays_ocean;
use crate::core::{RouteMedium, RouteTraffic, Settlement, WorldState};
use crate::gen::det_geo::haversine_meters;
use fmg_js::jsb::{Float32Array, Uint32Array};

/// Part of `routesResolveRiverMouthExit`: routes river trade along the navigable hydrological graph.
pub fn routes_resolve_river_mouth_exit_step2<'s>(
    state: &'s WorldState,
    part: &mut RoutesEmitSeaRoute<'s>,
    rme: &RoutesResolveRiverMouthExitResolveRiverMouthExit,
) {
    route_river_network(state, part, rme);
}

/// Extends a river trade route from an un-harbored river mouth via ocean lane to the nearest port.
#[allow(clippy::too_many_arguments)]
pub fn connect_mouth_to_sea_harbor<'s>(
    state: &'s WorldState,
    part: &mut RoutesEmitSeaRoute<'s>,
    rme: &RoutesResolveRiverMouthExitResolveRiverMouthExit,
    s: &'s Settlement,
    harbors: &[&'s Settlement],
    mouth_exit: &RiverMouthExit,
    full_coords: &[f32],
) {
    let r = state.meta.planet_radius_meters;
    let mut virtual_mouth: Settlement = s.clone();
    virtual_mouth.cell_id = mouth_exit.mouth_cell as u32;
    virtual_mouth.lon = mouth_exit.mouth_sea_pt[0];
    virtual_mouth.lat = mouth_exit.mouth_sea_pt[1];

    let mut nearest_ports: Vec<(&'s Settlement, f64)> = harbors
        .iter()
        .filter(|h| h.id != s.id)
        .map(|&h| (h, haversine_meters(mouth_exit.mouth_sea_pt[0], mouth_exit.mouth_sea_pt[1], h.lon, h.lat, r)))
        .filter(|&(_, d)| d <= rme.diag_meters * 0.85)
        .collect();
    nearest_ports.sort_by(|a, b| a.1.total_cmp(&b.1));
    nearest_ports.truncate(8);

    for &(h, d) in &nearest_ports {
        let r_key = pair_key_for(RouteMedium::River, s.id as i64, h.id as i64);
        if part.connected_pairs.contains(&r_key) {
            break;
        }
        let Some(dst_harbor) = resolve_settlement_harbor(state, h, Some(&mut part.harbor_cache)) else { continue };
        let Some(sea_leg) = find_sea_path(
            state,
            &virtual_mouth,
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
        let sea_coords = build_safe_sea_coordinates_with_tangent(
            state,
            &sea_leg.ocean_path,
            &virtual_mouth,
            h,
            Some(mouth_exit.mouth_sea_pt),
            Some(dst_harbor.sea_pt),
            Some(&mut part.harbor_cache),
            Some(mouth_exit.exit_dir),
        );
        if sea_coords.len() < 4 {
            continue;
        }
        let last_sea_pt = [sea_coords[sea_coords.len() - 2] as f64, sea_coords[sea_coords.len() - 1] as f64];
        if haversine_meters(last_sea_pt[0], last_sea_pt[1], dst_harbor.sea_pt[0], dst_harbor.sea_pt[1], r) > 25.0 {
            continue;
        }
        let first_sea_pt = [sea_coords[0] as f64, sea_coords[1] as f64];
        if (first_sea_pt[0] != mouth_exit.mouth_sea_pt[0] || first_sea_pt[1] != mouth_exit.mouth_sea_pt[1])
            && !segment_stays_ocean(state, mouth_exit.mouth_sea_pt, first_sea_pt, mouth_exit.mouth_ocean_cell)
        {
            continue;
        }
        for k in 0..sea_leg.ocean_path.len().saturating_sub(1) {
            let u = sea_leg.ocean_path[k];
            let v = sea_leg.ocean_path[k + 1];
            part.existing_sea_edges.insert(if u < v { (u, v) } else { (v, u) });
        }
        let mut combined = full_coords.to_vec();
        let seam_idx = (combined.len() / 2).saturating_sub(1);
        push_dedup_f32(&mut combined, mouth_exit.mouth_sea_pt);
        let mut k = 0usize;
        while k + 1 < sea_coords.len() {
            push_dedup_f32(&mut combined, [sea_coords[k] as f64, sea_coords[k + 1] as f64]);
            k += 2;
        }
        smooth_mouth_seam(state, &mut combined, seam_idx, mouth_exit.mouth_ocean_cell);
        let id = part.next_route_id;
        part.next_route_id += 1;
        part.routes.push(new_route(
            id,
            RouteMedium::River,
            Uint32Array::from(vec![s.cell_id, h.cell_id]),
            Float32Array::from(combined),
            s.id as i32,
            h.id as i32,
            RouteTraffic { trade: 0.78, administrative: 0.25, pilgrimage: 0.2, military: 0.22 },
        ));
        part.connected_pairs.insert(r_key);
        break;
    }
}
