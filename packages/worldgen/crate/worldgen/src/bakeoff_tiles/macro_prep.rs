//! World-level preprojection and physical-segment deduplication for macro `routes` and `rails`.

use crate::core::geo::{deg_to_rad, lon_lat_to_mercator_normalized};
use crate::core::rail_stations::{rail_stretch_capacities, station_approach_m, VICTORIAN_RAIL_PARAMS};
use crate::core::{LandRouteSurface, Route, RouteMedium, WorldState};
use rustc_hash::FxHashSet;

pub const SINGLE_TRACK_RAIL_SCALAR_B: f32 = -3.0;
pub const SINGLE_TRACK_BRIDGE_SCALAR_B: f32 = 6.0;
pub const STATION_THROUGH_SCALAR_B: f32 = -1.0;

/// Preprojected macro transit polyline (road, sea/river route, or rail stretch).
#[derive(Clone, Debug)]
pub struct PreprojectedMacroLine {
    pub route_id: u32,
    pub fid: f32,
    pub cat: f32,
    pub scalar_a: f32,
    pub scalar_b: f32,
    pub is_tunnel: bool,
    pub is_single_track: bool,
    pub min_nx: f64,
    pub min_ny: f64,
    pub max_nx: f64,
    pub max_ny: f64,
    pub nx: Vec<f64>,
    pub ny: Vec<f64>,
}

#[inline]
fn quant_pt(lon: f64, lat: f64) -> u64 {
    let qlon = ((lon * 1e5).round() as i64 + 20_000_000).max(0) as u64;
    let qlat = ((lat * 1e5).round() as i64 + 10_000_000).max(0) as u64;
    qlon.wrapping_mul(25_000_000).wrapping_add(qlat)
}

#[inline]
fn seg_key(ka: u64, kb: u64) -> (u64, u64) {
    if ka < kb { (ka, kb) } else { (kb, ka) }
}

fn push_projected_run(
    out: &mut Vec<PreprojectedMacroLine>,
    route_id: u32,
    cat: f32,
    scalar_a: f32,
    scalar_b: f32,
    is_tunnel: bool,
    is_single_track: bool,
    pts: &[[f64; 2]],
) {
    if pts.len() < 2 {
        return;
    }
    let mut nx = Vec::with_capacity(pts.len());
    let mut ny = Vec::with_capacity(pts.len());
    let (mut min_nx, mut min_ny, mut max_nx, mut max_ny) =
        (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
    for &[lon, lat] in pts {
        let [mx, my] = lon_lat_to_mercator_normalized(lon, lat);
        nx.push(mx);
        ny.push(my);
        min_nx = min_nx.min(mx);
        min_ny = min_ny.min(my);
        max_nx = max_nx.max(mx);
        max_ny = max_ny.max(my);
    }
    out.push(PreprojectedMacroLine {
        route_id,
        fid: route_id as f32,
        cat,
        scalar_a,
        scalar_b,
        is_tunnel,
        is_single_track,
        min_nx,
        min_ny,
        max_nx,
        max_ny,
        nx,
        ny,
    });
}

fn route_points(r: &Route) -> Vec<[f64; 2]> {
    let coords = &r.coordinates[..];
    coords.chunks_exact(2).map(|c| [c[0] as f64, c[1] as f64]).collect()
}

fn land_span_kinds(r: &Route, n_pts: usize) -> Option<Vec<u8>> {
    let has_bridge = r.bridge_spans.as_ref().is_some_and(|s| !s.is_empty());
    let has_ferry = r.ferry_spans.as_ref().is_some_and(|s| !s.is_empty());
    if !has_bridge && !has_ferry {
        return None;
    }
    let mut kinds = vec![0u8; n_pts];
    for (spans, kind) in [(r.ferry_spans.as_deref(), 4u8), (r.bridge_spans.as_deref(), 3u8)] {
        for &[a, b] in spans.unwrap_or(&[]) {
            let lo = (a.min(b) as usize).min(n_pts.saturating_sub(1));
            let hi = (a.max(b) as usize).min(n_pts.saturating_sub(1));
            for slot in &mut kinds[lo..hi] {
                *slot = kind;
            }
        }
    }
    Some(kinds)
}

fn append_surface_route(
    r: &Route,
    surface_cat: f32,
    seen: &mut FxHashSet<(u64, u64)>,
    out: &mut Vec<PreprojectedMacroLine>,
) {
    let pts = route_points(r);
    if pts.len() < 2 {
        return;
    }
    let scalar_a = (r.traffic.trade + r.traffic.administrative) as f32;
    let is_maritime = matches!(r.medium, RouteMedium::Sea | RouteMedium::River);
    let base_b = match r.medium {
        RouteMedium::River => 2.0_f32,
        RouteMedium::Sea => 1.0_f32,
        _ => 0.0_f32,
    };
    let span_kinds = if is_maritime { None } else { land_span_kinds(r, pts.len()) };
    let mut run: Vec<[f64; 2]> = Vec::new();
    let mut run_b = base_b;
    for i in 0..pts.len() - 1 {
        let (ka, kb) = (quant_pt(pts[i][0], pts[i][1]), quant_pt(pts[i + 1][0], pts[i + 1][1]));
        if ka == kb {
            continue;
        }
        if !seen.insert(seg_key(ka, kb)) {
            push_projected_run(out, r.id, surface_cat, scalar_a, run_b, false, false, &run);
            run.clear();
            continue;
        }
        let seg_b = span_kinds.as_ref().map(|k| if k[i] != 0 { k[i] as f32 } else { base_b }).unwrap_or(base_b);
        if !run.is_empty() && seg_b != run_b {
            push_projected_run(out, r.id, surface_cat, scalar_a, run_b, false, false, &run);
            run.clear();
        }
        if run.is_empty() {
            run.push(pts[i]);
            run.push(pts[i + 1]);
            run_b = seg_b;
        } else {
            run.push(pts[i + 1]);
        }
    }
    push_projected_run(out, r.id, surface_cat, scalar_a, run_b, false, false, &run);
}

/// Preprojects and deduplicates all land, sea, and river routes in surface-priority order.
pub fn build_macro_routes(state: &WorldState) -> Vec<PreprojectedMacroLine> {
    let mut surface_routes: Vec<(&Route, u8)> = state
        .routes
        .iter()
        .chain(state.rural_routes.as_deref().unwrap_or(&[]).iter())
        .filter(|r| matches!(r.medium, RouteMedium::Land | RouteMedium::Sea | RouteMedium::River))
        .map(|r| {
            let cat = if matches!(r.medium, RouteMedium::Sea | RouteMedium::River) {
                4
            } else {
                match r.surface {
                    Some(LandRouteSurface::PavedRoad) => 3,
                    Some(LandRouteSurface::UnpavedRoad) => 2,
                    _ => 1,
                }
            };
            (r, cat)
        })
        .collect();
    surface_routes.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.id.cmp(&b.0.id)));

    let mut seen_land = FxHashSet::default();
    let mut seen_sea = FxHashSet::default();
    let mut out = Vec::new();
    for (r, cat) in surface_routes {
        let seen = if cat == 4 { &mut seen_sea } else { &mut seen_land };
        append_surface_route(r, cat as f32, seen, &mut out);
    }
    out
}

struct StationZone {
    lon: f64,
    lat: f64,
    m_per_deg_lon: f64,
    r2: f64,
}

fn build_station_zones(state: &WorldState) -> (f64, Vec<StationZone>) {
    let mut rail_ids = FxHashSet::default();
    for r in &state.routes {
        if r.medium == RouteMedium::Rail {
            if r.from_settlement_id >= 0 {
                rail_ids.insert(r.from_settlement_id as u32);
            }
            if r.to_settlement_id >= 0 {
                rail_ids.insert(r.to_settlement_id as u32);
            }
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

fn rail_segment_modes(r: &Route, pts: &[[f64; 2]], m_per_deg_lat: f64, zones: &[StationZone]) -> Vec<u8> {
    let mut modes = vec![0u8; pts.len()];
    for &[a, b] in r.bridge_spans.as_deref().unwrap_or(&[]) {
        let lo = (a.min(b) as usize).min(pts.len().saturating_sub(1));
        let hi = (a.max(b) as usize).min(pts.len().saturating_sub(1));
        for i in lo..hi {
            if !near_station(pts[i], m_per_deg_lat, zones) && !near_station(pts[i + 1], m_per_deg_lat, zones) {
                modes[i] = 2;
            }
        }
    }
    for &[a, b] in r.tunnel_spans.as_deref().unwrap_or(&[]) {
        let lo = (a.min(b) as usize).min(pts.len().saturating_sub(1));
        let hi = (a.max(b) as usize).min(pts.len().saturating_sub(1));
        for slot in &mut modes[lo..hi] {
            *slot = 1;
        }
    }
    modes
}

fn rail_scalar_b(mode: u8, single_track: bool) -> (f32, bool) {
    match mode {
        1 => (1.0, true),
        2 => (if single_track { SINGLE_TRACK_BRIDGE_SCALAR_B } else { 5.0 }, false),
        _ => (if single_track { SINGLE_TRACK_RAIL_SCALAR_B } else { 0.0 }, false),
    }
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
    if pts.len() < 2 {
        return;
    }
    let scalar_a = (r.traffic.trade + r.traffic.administrative) as f32;
    let modes = rail_segment_modes(r, &pts, m_per_deg_lat, zones);
    let mut run: Vec<[f64; 2]> = Vec::new();
    let mut run_mode = 0u8;
    for i in 0..pts.len() - 1 {
        let (ka, kb) = (quant_pt(pts[i][0], pts[i][1]), quant_pt(pts[i + 1][0], pts[i + 1][1]));
        if ka == kb {
            continue;
        }
        if !seen.insert(seg_key(ka, kb)) {
            let (sb, tun) = rail_scalar_b(run_mode, single_track);
            push_projected_run(out, r.id, 5.0, scalar_a, sb, tun, single_track, &run);
            run.clear();
            continue;
        }
        if !run.is_empty() && modes[i] != run_mode {
            let (sb, tun) = rail_scalar_b(run_mode, single_track);
            push_projected_run(out, r.id, 5.0, scalar_a, sb, tun, single_track, &run);
            run.clear();
        }
        if run.is_empty() {
            run.push(pts[i]);
            run.push(pts[i + 1]);
            run_mode = modes[i];
        } else {
            run.push(pts[i + 1]);
        }
    }
    let (sb, tun) = rail_scalar_b(run_mode, single_track);
    push_projected_run(out, r.id, 5.0, scalar_a, sb, tun, single_track, &run);
}

/// Preprojects and deduplicates all rail stretches (double-track before single-track).
pub fn build_macro_rails(state: &WorldState) -> Vec<PreprojectedMacroLine> {
    let caps = rail_stretch_capacities(state, &VICTORIAN_RAIL_PARAMS);
    let is_single = |r: &Route| caps.get(&r.id).is_some_and(|c| c.single_track);
    let mut rail_routes: Vec<&Route> = state.routes.iter().filter(|r| r.medium == RouteMedium::Rail).collect();
    rail_routes.sort_by(|a, b| is_single(a).cmp(&is_single(b)).then_with(|| a.id.cmp(&b.id)));
    let (m_per_deg_lat, zones) = build_station_zones(state);
    let mut seen = FxHashSet::default();
    let mut out = Vec::new();
    for r in rail_routes {
        append_rail_route(r, is_single(r), m_per_deg_lat, &zones, &mut seen, &mut out);
    }
    out
}
