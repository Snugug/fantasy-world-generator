//! Sea-harbor continuation of a river trade route from an un-harbored river mouth.

use super::build_safe_sea_coordinates::build_safe_sea_coordinates_with_tangent;
use super::emit_sea_route::{pair_key_for, RoutesEmitSeaRoute};
use super::find_sea_path::{find_sea_path, SeaPathResult, OceanCellOverrides, SeaEnds};
use super::river_mouth_exit::{RiverMouthExit, RiverMouthExitResolver};
use super::resolve_settlement_harbor::resolve_settlement_harbor;
use super::river_mouth_link::push_dedup_f32;
use super::river_mouth_seam::smooth_mouth_seam;
use super::segment_stays_ocean::{segment_stays_ocean, ResolvedHarbor};
use crate::core::{RouteMedium, RouteTraffic, Settlement, WorldState};
use crate::core::geo::haversine_meters;
use crate::jsb::Float32Array;

/// The (up to 8) harbors nearest to the river mouth within reach, nearest first, with distances.
fn nearest_ports_to_mouth<'s>(
    harbors: &[&'s Settlement],
    s: &Settlement,
    mouth_exit: &RiverMouthExit,
    max_meters: f64,
    r: f64,
) -> Vec<(&'s Settlement, f64)> {
    let mut nearest_ports: Vec<(&'s Settlement, f64)> = harbors
        .iter()
        .filter(|h| h.id != s.id)
        .map(|&h| (h, haversine_meters(mouth_exit.mouth_sea_pt[0], mouth_exit.mouth_sea_pt[1], h.lon, h.lat, r)))
        .filter(|&(_, d)| d <= max_meters)
        .collect();
    nearest_ports.sort_by(|a, b| a.1.total_cmp(&b.1));
    nearest_ports.truncate(8);
    nearest_ports
}

/// Finds the ocean lane from the river mouth to harbor `h` (`d` meters away) and its drawn
/// coordinates; `None` unless the lane leaves the mouth through ocean and ends at the harbor.
fn find_sea_leg_to_port<'s>(
    state: &'s WorldState,
    part: &mut RoutesEmitSeaRoute<'s>,
    virtual_mouth: &Settlement,
    (h, d): (&'s Settlement, f64),
    mouth_exit: &RiverMouthExit,
    dst_harbor: &ResolvedHarbor,
) -> Option<(SeaPathResult, Float32Array)> {
    let r = state.meta.planet_radius_meters;
    let sea_leg = find_sea_path(
        state, SeaEnds { from_settlement: virtual_mouth, to_settlement: h }, &part.existing_sea_edges, d * 3.5,
        Some(&mut part.route_scratch),
        OceanCellOverrides {
            start_oceans_override: Some(&[mouth_exit.mouth_ocean_cell]),
            goal_oceans_override: Some(&dst_harbor.ocean_cells),
        },
        Some(&mut part.harbor_cache),
    )?;
    if sea_leg.ocean_path.is_empty() {
        return None;
    }
    let sea_coords = build_safe_sea_coordinates_with_tangent(
        state, &sea_leg.ocean_path, SeaEnds { from_settlement: virtual_mouth, to_settlement: h },
        Some(mouth_exit.mouth_sea_pt), Some(dst_harbor.sea_pt), Some(&mut part.harbor_cache),
        Some(mouth_exit.exit_dir),
    );
    if sea_coords.len() < 4 {
        return None;
    }
    let last_sea_pt = [sea_coords[sea_coords.len() - 2] as f64, sea_coords[sea_coords.len() - 1] as f64];
    if haversine_meters(last_sea_pt[0], last_sea_pt[1], dst_harbor.sea_pt[0], dst_harbor.sea_pt[1], r) > 25.0 {
        return None;
    }
    let first_sea_pt = [sea_coords[0] as f64, sea_coords[1] as f64];
    if (first_sea_pt[0] != mouth_exit.mouth_sea_pt[0] || first_sea_pt[1] != mouth_exit.mouth_sea_pt[1])
        && !segment_stays_ocean(state, mouth_exit.mouth_sea_pt, first_sea_pt, mouth_exit.mouth_ocean_cell)
    {
        return None;
    }
    Some((sea_leg, sea_coords))
}

/// Joins the river coordinates to the sea leg through the mouth's sea point, smoothing the seam.
fn join_river_to_sea_leg(state: &WorldState, full_coords: &[f32], mouth_exit: &RiverMouthExit, sea_coords: &[f32]) -> Vec<f32> {
    let mut combined = full_coords.to_vec();
    let seam_idx = (combined.len() / 2).saturating_sub(1);
    push_dedup_f32(&mut combined, mouth_exit.mouth_sea_pt);
    let mut k = 0usize;
    while k + 1 < sea_coords.len() {
        push_dedup_f32(&mut combined, [sea_coords[k] as f64, sea_coords[k + 1] as f64]);
        k += 2;
    }
    smooth_mouth_seam(state, &mut combined, seam_idx, mouth_exit.mouth_ocean_cell);
    combined
}

/// Extends a river trade route from an un-harbored river mouth via ocean lane to the nearest port.
pub fn connect_mouth_to_sea_harbor<'s>(
    state: &'s WorldState,
    part: &mut RoutesEmitSeaRoute<'s>,
    rme: &RiverMouthExitResolver,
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

    let nearest_ports = nearest_ports_to_mouth(harbors, s, mouth_exit, rme.diag_meters * 0.85, r);

    for &(h, d) in &nearest_ports {
        let r_key = pair_key_for(RouteMedium::River, s.id as i64, h.id as i64);
        if part.connected_pairs.contains(&r_key) {
            break;
        }
        let Some(dst_harbor) = resolve_settlement_harbor(state, h, Some(&mut part.harbor_cache)) else { continue };
        let Some((sea_leg, sea_coords)) = find_sea_leg_to_port(state, part, &virtual_mouth, (h, d), mouth_exit, &dst_harbor)
        else {
            continue;
        };
        for k in 0..sea_leg.ocean_path.len().saturating_sub(1) {
            let u = sea_leg.ocean_path[k];
            let v = sea_leg.ocean_path[k + 1];
            part.existing_sea_edges.insert(if u < v { (u, v) } else { (v, u) });
        }
        let combined = join_river_to_sea_leg(state, full_coords, mouth_exit, &sea_coords);
        let traffic = RouteTraffic { trade: 0.78, administrative: 0.25, pilgrimage: 0.2, military: 0.22 };
        part.push_river_route(s, h, combined, traffic);
        break;
    }
}
