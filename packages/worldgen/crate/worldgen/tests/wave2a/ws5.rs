//! WS-5: Thalweg river trade routes, gap-free/kink-free sea stitching, hydro-indexed world highways & bridges.

use super::{dist_m, point_in_flat_ring};
use crate::transport_common::{route_points, self_crosses, turn_deg_lonlat};
use fmg_worldgen::core::{Route, RouteMedium, WorldState};
use fmg_worldgen::gen::road_graph::river_crossing_index::{get_river_crossing_index, RiverCrossingIndex};
use std::f64::consts::PI;

#[derive(Default, Debug)]
pub struct Ws5Stats {
    pub river_routes: usize,
    pub river_island_hits: usize,
    pub dup_mouth_pts: usize,
    pub land_routes: usize,
    pub waterfall_hits: usize,
    pub longitudinal_water_runs: usize,
    pub total_bridge_spans: usize,
    pub total_ferry_spans: usize,
    pub unbridged_wide_crossings: usize,
    pub oversized_world_bridges: usize,
    pub sea_or_mouth_self_crossings: usize,
    pub offshore_hairpins_gt_95: usize,
}

pub fn audit_ws5(state: &WorldState) -> Ws5Stats {
    let mut st = Ws5Stats::default();
    let river_idx = get_river_crossing_index(state);
    audit_river_trade_routes(state, &mut st);
    audit_sea_and_mouth_routes(state, &mut st);
    // 2. World land highways + rural spurs: waterfalls, longitudinal water runs, bridge/ferry spans.
    let rural_routes = state.rural_routes.as_deref().unwrap_or(&[]);
    for rt in state.routes.iter().chain(rural_routes.iter()) {
        if rt.medium != RouteMedium::Land {
            continue;
        }
        st.land_routes += 1;
        audit_land_route(state, rt, &river_idx, &mut st);
    }
    st
}

/// 1. River trade routes: 0 vertices inside island holes & 0 duplicate consecutive vertices.
fn audit_river_trade_routes(state: &WorldState, st: &mut Ws5Stats) {
    for rt in &state.routes {
        if rt.medium == RouteMedium::River {
            st.river_routes += 1;
            let n = rt.coordinates.len() >> 1;
            for i in 0..n {
                let p = [rt.coordinates[i * 2] as f64, rt.coordinates[i * 2 + 1] as f64];
                if i > 0 {
                    let prev = [rt.coordinates[(i - 1) * 2] as f64, rt.coordinates[(i - 1) * 2 + 1] as f64];
                    if dist_m(state, prev, p) < 0.25 {
                        st.dup_mouth_pts += 1;
                    }
                }
                for rv in &state.rivers {
                    if let Some(ref polys) = rv.water_polygons {
                        for poly in polys {
                            for isl in &poly.islands {
                                if point_in_flat_ring(p[0], p[1], isl) {
                                    st.river_island_hits += 1;
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

/// 1b. Sea routes & river-to-sea connectors: 0 self-intersections and 0 interior > 95° offshore hairpins!
fn audit_sea_and_mouth_routes(state: &WorldState, st: &mut Ws5Stats) {
    let wb_idx = fmg_worldgen::gen::hydrology::water_boundary_index::WaterBoundaryIndex::new(
        state,
        state.meta.planet_radius_meters * PI / 180.0,
    );
    for rt in &state.routes {
        if rt.medium != RouteMedium::Sea && rt.medium != RouteMedium::River {
            continue;
        }
        let n = rt.coordinates.len() >> 1;
        if n < 3 {
            continue;
        }
        let pts = route_points(&rt.coordinates);
        if self_crosses(&pts) {
            st.sea_or_mouth_self_crossings += 1;
        }
        for i in 1..n - 1 {
            let is_offshore = rt.medium == RouteMedium::Sea || !wb_idx.is_inside_landmass(state, pts[i]);
            if is_offshore && turn_deg_lonlat(pts[i - 1], pts[i], pts[i + 1]) > 95.0 {
                st.offshore_hairpins_gt_95 += 1;
                break;
            }
        }
    }
}

fn audit_land_route(state: &WorldState, rt: &Route, river_idx: &RiverCrossingIndex, st: &mut Ws5Stats) {
    let bridges = rt.bridge_spans.as_deref().unwrap_or(&[]);
    let ferries = rt.ferry_spans.as_deref().unwrap_or(&[]);
    st.total_bridge_spans += bridges.len();
    st.total_ferry_spans += ferries.len();
    let n = rt.coordinates.len() >> 1;
    for &[s, e] in bridges {
        if (s as usize) < n && (e as usize) < n {
            let mut span_m = 0.0;
            for k in (s as usize)..(e as usize) {
                let a = [rt.coordinates[k * 2] as f64, rt.coordinates[k * 2 + 1] as f64];
                let b = [rt.coordinates[(k + 1) * 2] as f64, rt.coordinates[(k + 1) * 2 + 1] as f64];
                span_m += dist_m(state, a, b);
            }
            if span_m > 320.0 {
                st.oversized_world_bridges += 1;
            }
        }
    }
    audit_wet_runs(state, rt, river_idx, st);
}

/// A stretch of a land route running in river water: its length, widest river, segments and
/// length-weighted parallelism to the river.
#[derive(Default)]
struct WetRun {
    m: f64,
    max_w: f64,
    segs: usize,
    par_weighted: f64,
}

fn audit_wet_runs(state: &WorldState, rt: &Route, river_idx: &RiverCrossingIndex, st: &mut Ws5Stats) {
    let bridges = rt.bridge_spans.as_deref().unwrap_or(&[]);
    let ferries = rt.ferry_spans.as_deref().unwrap_or(&[]);
    let n = rt.coordinates.len() >> 1;
    let seg_covered = |k: usize| -> bool {
        bridges.iter().any(|&[s, e]| k >= s as usize && k < e as usize) || ferries.iter().any(|&[s, e]| k >= s as usize && k < e as usize)
    };
    let mut run = WetRun::default();
    let m_lat_r = state.meta.planet_radius_meters * PI / 180.0;
    for k in 0..n.saturating_sub(1) {
        let a = [rt.coordinates[k * 2] as f64, rt.coordinates[k * 2 + 1] as f64];
        let b = [rt.coordinates[(k + 1) * 2] as f64, rt.coordinates[(k + 1) * 2 + 1] as f64];
        let seg_len = dist_m(state, a, b);
        if river_idx.near_waterfall(a[0], a[1], -60.0) {
            st.waterfall_hits += 1;
        }
        let mid = [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5];
        if let Some(hit) = river_idx.query_river_water(mid[0], mid[1], -2.0, 22.0) {
            let m_lon_r = m_lat_r * (mid[1] * PI / 180.0).cos().max(0.15);
            let sdx = (b[0] - a[0]) * m_lon_r;
            let sdy = (b[1] - a[1]) * m_lat_r;
            let sl = fmg_worldgen::math::len2(sdx, sdy).max(1e-6);
            let par = ((sdx / sl) * hit.tangent[0] + (sdy / sl) * hit.tangent[1]).abs();
            run.m += seg_len;
            run.par_weighted += par * seg_len;
            run.max_w = run.max_w.max(hit.width_m);
            run.segs += 1;
            if !seg_covered(k) && hit.width_m >= 24.0 && seg_len >= 12.0 {
                st.unbridged_wide_crossings += 1;
            }
        } else {
            end_wet_run(rt, &run, (k, n), st);
            run = WetRun::default();
        }
    }
}

/// A wet run ending at segment `k` of `n`: flags parallel longitudinal runs and ping-pong ferries.
fn end_wet_run(rt: &Route, run: &WetRun, (k, n): (usize, usize), st: &mut Ws5Stats) {
    let ferries = rt.ferry_spans.as_deref().unwrap_or(&[]);
    let (wet_run_m, wet_run_max_w, wet_run_segs) = (run.m, run.max_w, run.segs);
    if wet_run_m > (wet_run_max_w * 1.85).max(380.0) {
        let avg_par = run.par_weighted / wet_run_m.max(1.0);
        // Flag BOTH parallel longitudinal runs AND ping-pong multi-ferry anomalies!
        let is_ping_pong = ferries.len() > 4 || wet_run_m > (wet_run_max_w * 3.0).max(950.0);
        if avg_par > 0.55 || is_ping_pong {
            println!(
                "    [bad-wet-run] route={} rural={:?} surf={:?} segs={} k_end={}/{} wet_run_m={:.1} max_w={:.1} par_dot={:.2} ferries={}",
                rt.id, rt.to_rural_site_id, rt.surface, wet_run_segs, k, n, wet_run_m, wet_run_max_w, avg_par, ferries.len()
            );
            st.longitudinal_water_runs += 1;
        }
    }
}
