//! World-level preprojection, physical-segment deduplication, passing loops, and tunnel portal
//! encoding for macro `routes` and `rails`.

pub use super::macro_prep_rails::{
    build_macro_rails, build_station_zones, rail_route_mode_runs, tunnel_portal_scalar_b, StationZone,
};
use crate::core::geo::lon_lat_to_mercator_normalized;
use crate::core::{LandRouteSurface, Route, RouteMedium, WorldState};
use rustc_hash::FxHashSet;

pub const SINGLE_TRACK_RAIL_SCALAR_B: f32 = -3.0;
pub const SINGLE_TRACK_BRIDGE_SCALAR_B: f32 = 6.0;
pub const STATION_THROUGH_SCALAR_B: f32 = -1.0;

/// Preprojected macro transit polyline (road, sea/river route, rail stretch, or passing loop).
#[derive(Clone, Debug)]
pub struct PreprojectedMacroLine {
    pub route_id: u32,
    pub fid: f32,
    pub cat: f32,
    pub scalar_a: f32,
    pub scalar_b: f32,
    pub is_tunnel: bool,
    pub is_single_track: bool,
    pub is_passing_loop: bool,
    pub portal_start: bool,
    pub portal_end: bool,
    pub min_nx: f64,
    pub min_ny: f64,
    pub max_nx: f64,
    pub max_ny: f64,
    pub nx: Vec<f64>,
    pub ny: Vec<f64>,
}

/// Un-deduplicated per-mode rail run (plain / open-line bridge / tunnel) used before shared-stem
/// stripping so city `apply_solved_approach` never misses `splice_meters`.
#[derive(Clone, Debug)]
pub struct RawRailModeRun {
    pub route_id: u32,
    pub fid: f32,
    pub scalar_a: f32,
    pub scalar_b: f32,
    pub is_tunnel: bool,
    pub is_single_track: bool,
    pub portal_start: bool,
    pub portal_end: bool,
    pub nx: Vec<f64>,
    pub ny: Vec<f64>,
}

#[inline]
pub(super) fn quant_pt(lon: f64, lat: f64) -> u64 {
    let qlon = ((lon * 1e5).round() as i64 + 20_000_000).max(0) as u64;
    let qlat = ((lat * 1e5).round() as i64 + 10_000_000).max(0) as u64;
    qlon.wrapping_mul(25_000_000).wrapping_add(qlat)
}

#[inline]
pub(super) fn seg_key(ka: u64, kb: u64) -> (u64, u64) {
    if ka < kb { (ka, kb) } else { (kb, ka) }
}

/// A rail run's flags, all false for any other line: in tunnel, single track, and which ends are portals.
#[derive(Clone, Copy, Default)]
pub(super) struct RailRunFlags {
    pub(super) is_tunnel: bool,
    pub(super) is_single_track: bool,
    pub(super) portal_start: bool,
    pub(super) portal_end: bool,
}

pub(super) fn push_projected_run(
    out: &mut Vec<PreprojectedMacroLine>,
    route_id: u32,
    cat: f32,
    scalar_a: f32,
    scalar_b: f32,
    flags: RailRunFlags,
    pts: &[[f64; 2]],
) {
    let RailRunFlags { is_tunnel, is_single_track, portal_start, portal_end } = flags;
    if pts.len() < 2 { return; }
    let (mut nx, mut ny) = (Vec::with_capacity(pts.len()), Vec::with_capacity(pts.len()));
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
        is_passing_loop: false,
        portal_start,
        portal_end,
        min_nx,
        min_ny,
        max_nx,
        max_ny,
        nx,
        ny,
    });
}

pub(super) fn route_points(r: &Route) -> Vec<[f64; 2]> {
    r.coordinates[..].as_chunks::<2>().0.iter().map(|c| [c[0] as f64, c[1] as f64]).collect()
}

fn land_span_kinds(r: &Route, n_pts: usize) -> Option<Vec<u8>> {
    let has_bridge = r.bridge_spans.as_ref().is_some_and(|s| !s.is_empty());
    let has_ferry = r.ferry_spans.as_ref().is_some_and(|s| !s.is_empty());
    if !has_bridge && !has_ferry { return None; }
    let mut kinds = vec![0u8; n_pts];
    for (spans, kind) in [(r.ferry_spans.as_deref(), 4u8), (r.bridge_spans.as_deref(), 3u8)] {
        for &[a, b] in spans.unwrap_or(&[]) {
            let lo = (a.min(b) as usize).min(n_pts.saturating_sub(1));
            let hi = (a.max(b) as usize).min(n_pts.saturating_sub(1));
            for slot in &mut kinds[lo..hi] { *slot = kind; }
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
    if pts.len() < 2 { return; }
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
        if ka == kb { continue; }
        if !seen.insert(seg_key(ka, kb)) {
            push_projected_run(out, r.id, surface_cat, scalar_a, run_b, RailRunFlags::default(), &run);
            run.clear();
            continue;
        }
        let seg_b = span_kinds.as_ref().map(|k| if k[i] != 0 { k[i] as f32 } else { base_b }).unwrap_or(base_b);
        if !run.is_empty() && seg_b != run_b {
            push_projected_run(out, r.id, surface_cat, scalar_a, run_b, RailRunFlags::default(), &run);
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
    push_projected_run(out, r.id, surface_cat, scalar_a, run_b, RailRunFlags::default(), &run);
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
    let (mut seen_land, mut seen_sea, mut out) = (FxHashSet::default(), FxHashSet::default(), Vec::new());
    for (r, cat) in surface_routes {
        let seen = if cat == 4 { &mut seen_sea } else { &mut seen_land };
        append_surface_route(r, cat as f32, seen, &mut out);
    }
    out
}
