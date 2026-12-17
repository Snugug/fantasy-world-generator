//! 2. Sea routes & river-to-sea stitching: offshore coastal turn angle <= 40 deg & river-to-sea gap <= 25 m

use super::Wave4bStats;
use crate::transport_common::{route_points, self_crosses, turn_deg_lonlat};
use fmg_worldgen::core::geo::haversine_meters;
use fmg_worldgen::core::{Route, RouteMedium, WorldState};
use fmg_worldgen::gen::hydrology::water_boundary_index::WaterBoundaryIndex;
use fmg_worldgen::gen::routes::resolve_settlement_harbor::{resolve_settlement_harbor, HarborCache};
use std::f64::consts::PI;

pub fn audit_sea_and_river_routes(state: &WorldState, st: &mut Wave4bStats) {
    let r = state.meta.planet_radius_meters;
    let mut harbor_cache = HarborCache::default();
    let harbor_pts: Vec<(u32, [f64; 2])> = state
        .settlements
        .iter()
        .filter_map(|s| resolve_settlement_harbor(state, s, Some(&mut harbor_cache)).map(|h| (s.id, h.sea_pt)))
        .collect();
    let wb_idx = WaterBoundaryIndex::new(state, r * PI / 180.0);
    for rt in &state.routes {
        let n = rt.coordinates.len() >> 1;
        if n < 3 {
            continue;
        }
        if rt.medium == RouteMedium::Sea || rt.medium == RouteMedium::River {
            audit_crossings_and_hairpins(state, rt, &wb_idx, st);
        }
        if rt.medium == RouteMedium::Sea {
            // Check coastal departure & arrival vertices (first 4 and last 4 interior points).
            for i in 1..n - 1 {
                if i > 4 && i + 5 < n {
                    continue;
                }
                let a = [rt.coordinates[(i - 1) * 2] as f64, rt.coordinates[(i - 1) * 2 + 1] as f64];
                let b = [rt.coordinates[i * 2] as f64, rt.coordinates[i * 2 + 1] as f64];
                let c = [rt.coordinates[(i + 1) * 2] as f64, rt.coordinates[(i + 1) * 2 + 1] as f64];
                if turn_deg_lonlat(a, b, c) > 40.5 {
                    st.sea_route_kinks_gt_40 += 1;
                }
            }
        } else if rt.medium == RouteMedium::River {
            audit_river_route(state, rt, &harbor_pts, st);
        }
    }
}

fn audit_crossings_and_hairpins(state: &WorldState, rt: &Route, wb_idx: &WaterBoundaryIndex, st: &mut Wave4bStats) {
    let n = rt.coordinates.len() >> 1;
    let rpts = route_points(&rt.coordinates);
    if self_crosses(&rpts) {
        st.sea_or_mouth_self_crossings.push(format!("{:?}#{}", rt.medium, rt.id));
    }
    for i in 1..n - 1 {
        let is_offshore = rt.medium == RouteMedium::Sea || !wb_idx.is_inside_landmass(state, rpts[i]);
        if is_offshore {
            let ang = turn_deg_lonlat(rpts[i - 1], rpts[i], rpts[i + 1]);
            if ang > 95.0 {
                st.offshore_hairpins_gt_95.push(format!("{:?}#{} v{i} ({ang:.1}°)", rt.medium, rt.id));
                break;
            }
        }
    }
}

/// Wave 5A: 0 commercial river trade routes on `< 20 m` headwater creeks!
/// Match the actual river carrying `start_pt` (widest river within 45 m if at a confluence).
fn audit_river_route(state: &WorldState, rt: &Route, harbor_pts: &[(u32, [f64; 2])], st: &mut Wave4bStats) {
    let r = state.meta.planet_radius_meters;
    let n = rt.coordinates.len() >> 1;
    let start_pt = [rt.coordinates[0] as f64, rt.coordinates[1] as f64];
    let map_w_km = state.meta.params.map_width_km.unwrap_or(3200.0);
    let mut matched_w = 0.0_f64;
    for rv in &state.rivers {
        let vc = rv.coordinates.len() >> 1;
        for vi in 0..vc {
            let rx = rv.coordinates[vi * 2] as f64;
            let ry = rv.coordinates[vi * 2 + 1] as f64;
            if (rx - start_pt[0]).abs() > 0.02 || (ry - start_pt[1]).abs() > 0.02 {
                continue;
            }
            if haversine_meters(start_pt[0], start_pt[1], rx, ry, r) <= 45.0 {
                let w = rv
                    .width_meters_at_vertex
                    .as_ref()
                    .and_then(|ws| ws.get(vi).copied())
                    .map(|v| v as f64)
                    .unwrap_or_else(|| fmg_worldgen::core::river_vertex_width_meters(rv, vi, map_w_km));
                matched_w = matched_w.max(w);
            }
        }
    }
    if matched_w > 0.0 && matched_w < 20.0 {
        st.narrow_creek_river_routes.push(format!("route#{} w={matched_w:.1}m", rt.id));
    }
    // If destination is a coastal harbor, endpoint must stitch within <= 25 m of harbor.sea_pt!
    let dst_id = rt.to_settlement_id as u32;
    if let Some(&(_, sea_pt)) = harbor_pts.iter().find(|&&(id, _)| id == dst_id) {
        let end_pt = [rt.coordinates[(n - 1) * 2] as f64, rt.coordinates[(n - 1) * 2 + 1] as f64];
        let gap_m = haversine_meters(end_pt[0], end_pt[1], sea_pt[0], sea_pt[1], r);
        if gap_m > 25.0 {
            let s_info = gap_report(state, dst_id, end_pt);
            st.river_to_sea_gaps_gt_25m.push(format!("route#{}({}->sett#{}) gap={gap_m:.1}m {s_info}", rt.id, rt.from_settlement_id, dst_id));
        }
    }
}

/// The destination settlement and the rivers within 500 m of the route's end, for the report.
fn gap_report(state: &WorldState, dst_id: u32, end_pt: [f64; 2]) -> String {
    let r = state.meta.planet_radius_meters;
    state
        .settlements
        .iter()
        .find(|s| s.id == dst_id)
        .map(|s| {
            let near_r: Vec<String> = state
                .rivers
                .iter()
                .filter_map(|rv| {
                    let vc = rv.coordinates.len() >> 1;
                    let best = (0..vc)
                        .map(|vi| (vi, haversine_meters(end_pt[0], end_pt[1], rv.coordinates[vi * 2] as f64, rv.coordinates[vi * 2 + 1] as f64, r)))
                        .min_by(|a, b| a.1.total_cmp(&b.1));
                    best.filter(|x| x.1 < 500.0).map(|(vi, d)| {
                        let md = haversine_meters(s.lon, s.lat, rv.coordinates[(vc - 1) * 2] as f64, rv.coordinates[(vc - 1) * 2 + 1] as f64, r);
                        format!("rv#{}({}/{},wb={},md={:.0}m,d={:.0}m)", rv.id, vi, vc, rv.mouth_waterbody_id, md, d)
                    })
                })
                .collect();
            format!("{}({}) rvs={:?}", s.name, s.cell_id, near_r)
        })
        .unwrap_or_default()
}
