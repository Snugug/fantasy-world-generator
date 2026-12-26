//! Rail preprojection, mode splitting (plain / bridge / tunnel), deduplication, and passing loops.

use super::macro_prep::{
    push_projected_run, quant_pt, route_points, seg_key, PreprojectedMacroLine, RawRailModeRun,
    SINGLE_TRACK_BRIDGE_SCALAR_B, SINGLE_TRACK_RAIL_SCALAR_B, RailRunFlags,
};
use super::rail_passing_loops::append_rail_passing_loops;
use crate::core::geo::{deg_to_rad, lon_lat_to_mercator_normalized};
use crate::core::rail_stations::{rail_stretch_capacities, station_approach_m, VICTORIAN_RAIL_PARAMS};
use crate::core::{Route, RouteMedium, WorldState};
use rustc_hash::FxHashSet;

pub struct StationZone {
    lon: f64,
    lat: f64,
    m_per_deg_lon: f64,
    r2: f64,
}

pub fn build_station_zones(state: &WorldState) -> (f64, Vec<StationZone>) {
    let mut rail_ids = FxHashSet::default();
    for r in &state.routes {
        if r.medium == RouteMedium::Rail {
            if r.from_settlement_id >= 0 { rail_ids.insert(r.from_settlement_id as u32); }
            if r.to_settlement_id >= 0 { rail_ids.insert(r.to_settlement_id as u32); }
        }
    }
    let m_per_deg_lat = state.meta.planet_radius_meters * std::f64::consts::PI / 180.0;
    let zones = state
        .settlements
        .iter()
        .filter(|s| rail_ids.contains(&s.id))
        .map(|s| {
            let r = station_approach_m(s.population);
            StationZone {
                lon: s.lon,
                lat: s.lat,
                m_per_deg_lon: (m_per_deg_lat * deg_to_rad(s.lat).cos()).max(1e-3),
                r2: r * r,
            }
        })
        .collect();
    (m_per_deg_lat, zones)
}

fn near_station(p: [f64; 2], m_per_deg_lat: f64, zones: &[StationZone]) -> bool {
    zones.iter().any(|z| {
        let dx = (p[0] - z.lon) * z.m_per_deg_lon;
        let dy = (p[1] - z.lat) * m_per_deg_lat;
        dx * dx + dy * dy <= z.r2
    })
}

fn rail_segment_modes(
    r: &Route,
    pts: &[[f64; 2]],
    m_per_deg_lat: f64,
    zones: &[StationZone],
) -> (Vec<u8>, Vec<u8>) {
    let mut modes = vec![0u8; pts.len()];
    let mut portal = vec![0u8; pts.len()];
    for &[a, b] in r.bridge_spans.as_deref().unwrap_or(&[]) {
        let lo = (a.min(b) as usize).min(pts.len().saturating_sub(1));
        let hi = (a.max(b) as usize).min(pts.len().saturating_sub(1));
        for i in lo..hi {
            if !near_station(pts[i], m_per_deg_lat, zones)
                && !near_station(pts[i + 1], m_per_deg_lat, zones)
            {
                modes[i] = 2;
            }
        }
    }
    for &[a, b] in r.tunnel_spans.as_deref().unwrap_or(&[]) {
        let lo = (a.min(b) as usize).min(pts.len().saturating_sub(1));
        let hi = (a.max(b) as usize).min(pts.len().saturating_sub(1));
        if hi <= lo { continue; }
        for slot in &mut modes[lo..hi] { *slot = 1; }
        portal[lo] = 1;
        portal[hi] = 1;
    }
    (modes, portal)
}

#[inline]
pub fn tunnel_portal_scalar_b(portal_start: bool, portal_end: bool) -> f32 {
    (1 + u8::from(portal_start) + 2 * u8::from(portal_end)) as f32
}

fn rail_scalar_b(mode: u8, single_track: bool, portal_start: bool, portal_end: bool) -> (f32, bool) {
    match mode {
        1 => (tunnel_portal_scalar_b(portal_start, portal_end), true),
        2 => (if single_track { SINGLE_TRACK_BRIDGE_SCALAR_B } else { 5.0 }, false),
        _ => (if single_track { SINGLE_TRACK_RAIL_SCALAR_B } else { 0.0 }, false),
    }
}

/// Splits one rail route into un-deduplicated mode runs (preserving full shared stems for city approaches).
pub fn rail_route_mode_runs(
    r: &Route,
    single_track: bool,
    m_per_deg_lat: f64,
    zones: &[StationZone],
) -> Vec<RawRailModeRun> {
    let pts = route_points(r);
    if pts.len() < 2 { return Vec::new(); }
    let scalar_a = (r.traffic.trade + r.traffic.administrative) as f32;
    let (modes, portal) = rail_segment_modes(r, &pts, m_per_deg_lat, zones);
    let mut out = Vec::new();
    let (mut run, mut run_mode, mut s_idx, mut e_idx): (Vec<[f64; 2]>, u8, usize, usize) =
        (Vec::new(), 0, 0, 0);
    let flush = |run: &mut Vec<[f64; 2]>, mode: u8, si: usize, ei: usize, out: &mut Vec<RawRailModeRun>| {
        if run.len() >= 2 {
            let (ps, pe) = (mode == 1 && portal[si] == 1, mode == 1 && portal[ei] == 1);
            let (sb, tun) = rail_scalar_b(mode, single_track, ps, pe);
            let (mut nx, mut ny) = (Vec::with_capacity(run.len()), Vec::with_capacity(run.len()));
            for &[lon, lat] in run.iter() {
                let [mx, my] = lon_lat_to_mercator_normalized(lon, lat);
                nx.push(mx);
                ny.push(my);
            }
            out.push(RawRailModeRun {
                route_id: r.id,
                fid: r.id as f32,
                scalar_a,
                scalar_b: sb,
                is_tunnel: tun,
                is_single_track: single_track,
                portal_start: ps,
                portal_end: pe,
                nx,
                ny,
            });
        }
        run.clear();
    };
    for i in 0..pts.len() - 1 {
        if quant_pt(pts[i][0], pts[i][1]) == quant_pt(pts[i + 1][0], pts[i + 1][1]) { continue; }
        if !run.is_empty() && modes[i] != run_mode {
            flush(&mut run, run_mode, s_idx, e_idx, &mut out);
        }
        if run.is_empty() {
            run.push(pts[i]);
            run.push(pts[i + 1]);
            run_mode = modes[i];
            s_idx = i;
        } else {
            run.push(pts[i + 1]);
        }
        e_idx = i + 1;
    }
    flush(&mut run, run_mode, s_idx, e_idx, &mut out);
    out
}

fn append_rail_route(
    r: &Route,
    single_track: bool,
    m_per_deg_lat: f64,
    zones: &[StationZone],
    seen: &mut FxHashSet<(u64, u64)>,
    out: &mut Vec<PreprojectedMacroLine>,
) {
    let pts = route_points(r);
    if pts.len() < 2 { return; }
    let scalar_a = (r.traffic.trade + r.traffic.administrative) as f32;
    let (modes, portal) = rail_segment_modes(r, &pts, m_per_deg_lat, zones);
    let (mut run, mut run_mode, mut s_idx, mut e_idx): (Vec<[f64; 2]>, u8, usize, usize) =
        (Vec::new(), 0, 0, 0);
    let flush = |run: &mut Vec<[f64; 2]>, mode: u8, si: usize, ei: usize, out: &mut Vec<PreprojectedMacroLine>| {
        if run.len() >= 2 {
            let (ps, pe) = (mode == 1 && portal[si] == 1, mode == 1 && portal[ei] == 1);
            let (sb, tun) = rail_scalar_b(mode, single_track, ps, pe);
            push_projected_run(
                out, r.id, 5.0, scalar_a, sb,
                RailRunFlags { is_tunnel: tun, is_single_track: single_track, portal_start: ps, portal_end: pe }, run,
            );
        }
        run.clear();
    };
    for i in 0..pts.len() - 1 {
        let (ka, kb) = (quant_pt(pts[i][0], pts[i][1]), quant_pt(pts[i + 1][0], pts[i + 1][1]));
        if ka == kb { continue; }
        if !seen.insert(seg_key(ka, kb)) {
            flush(&mut run, run_mode, s_idx, e_idx, out);
            continue;
        }
        if !run.is_empty() && modes[i] != run_mode {
            flush(&mut run, run_mode, s_idx, e_idx, out);
        }
        if run.is_empty() {
            run.push(pts[i]);
            run.push(pts[i + 1]);
            run_mode = modes[i];
            s_idx = i;
        } else {
            run.push(pts[i + 1]);
        }
        e_idx = i + 1;
    }
    flush(&mut run, run_mode, s_idx, e_idx, out);
}

/// Preprojects and deduplicates all rail stretches (double-track before single-track) + passing loops.
pub fn build_macro_rails(state: &WorldState) -> Vec<PreprojectedMacroLine> {
    let caps = rail_stretch_capacities(state, &VICTORIAN_RAIL_PARAMS);
    let is_single = |r: &Route| caps.get(&r.id).is_some_and(|c| c.single_track);
    let mut rail_routes: Vec<&Route> =
        state.routes.iter().filter(|r| r.medium == RouteMedium::Rail).collect();
    rail_routes.sort_by(|a, b| is_single(a).cmp(&is_single(b)).then_with(|| a.id.cmp(&b.id)));
    let (m_per_deg_lat, zones) = build_station_zones(state);
    let (mut seen, mut out) = (FxHashSet::default(), Vec::new());
    for r in rail_routes {
        append_rail_route(r, is_single(r), m_per_deg_lat, &zones, &mut seen, &mut out);
    }
    append_rail_passing_loops(state, &caps, &mut out);
    out
}
