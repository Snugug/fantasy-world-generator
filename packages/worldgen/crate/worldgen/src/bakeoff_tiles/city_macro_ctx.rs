//! Shared city-local override context builder (`build_overlapping_city_ctxs`), rail node lookup,
//! post-approach shared-stem deduplication, and clip-aware tunnel/passing-loop segment emitters.

use super::cache::{IndexedSettlement, SliceTileCache};
use super::city_codes::project_quantized_into;
use super::line_extrude::{
    append_run_as_clipped_segments, build_line_pts, clip_tile_polyline_with_phase, TileLineRun, DEFAULT_MAX_MITER,
};
use super::macro_adjust::{
    CityHubAdjustCtx, StationThroat, ThroatBetween, THROAT_BEND_MIN_M, THROAT_LEAD_M,
};
use super::macro_clip::{fenced_station_outline, poly_bbox};
use super::macro_prep::tunnel_portal_scalar_b;
use super::rail_river_guard_index::build_city_local_river_guard;
use crate::core::city_geometry::{CityGroundKind, RealizedSettlementGeometry};
use crate::core::geo::{deg_to_rad, lon_lat_to_mercator_normalized};
use crate::core::{RouteMedium, WorldState};
use crate::loaded_world::LoadedWorld;
use crate::math::len2;
use crate::tile_clip::ClipBox;
use crate::tile_lines::LinePt;
use rustc_hash::{FxHashMap, FxHashSet};
use std::sync::Arc;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HubTarget {
    Road,
    Rail,
    Airship,
    Teleport,
}

/// Station rail nodes (lon, lat) and route->settlements / service->settlements maps.
pub struct RailStationLookup {
    pub route_settlements: FxHashMap<u32, Vec<u32>>,
    pub service_settlements: FxHashMap<u32, Vec<u32>>,
    pub nodes_lon_lat: FxHashMap<u32, [f64; 2]>,
}

impl RailStationLookup {
    pub fn build(state: &WorldState) -> Self {
        let mut route_settlements: FxHashMap<u32, Vec<u32>> = FxHashMap::default();
        let mut nodes_lon_lat: FxHashMap<u32, [f64; 2]> = FxHashMap::default();
        for r in &state.routes {
            if r.medium != RouteMedium::Rail { continue; }
            let mut st_ids = Vec::with_capacity(2);
            if r.from_settlement_id >= 0 { st_ids.push(r.from_settlement_id as u32); }
            if r.to_settlement_id >= 0 { st_ids.push(r.to_settlement_id as u32); }
            route_settlements.insert(r.id, st_ids);
            let c = &r.coordinates[..];
            if c.len() < 4 { continue; }
            if r.from_settlement_id >= 0 {
                nodes_lon_lat.entry(r.from_settlement_id as u32).or_insert([f64::from(c[0]), f64::from(c[1])]);
            }
            if r.to_settlement_id >= 0 {
                nodes_lon_lat.entry(r.to_settlement_id as u32).or_insert([f64::from(c[c.len() - 2]), f64::from(c[c.len() - 1])]);
            }
        }
        let mut service_settlements: FxHashMap<u32, Vec<u32>> = FxHashMap::default();
        for sv in state.rail_services.as_deref().unwrap_or(&[]) {
            let mut at: FxHashSet<u32> = sv.station_ids.iter().copied().collect();
            for rid in &sv.route_ids {
                if let Some(v) = route_settlements.get(rid) { at.extend(v.iter().copied()); }
            }
            for sw in sv.short_workings.as_deref().unwrap_or(&[]) {
                at.extend(sw.station_ids.iter().copied());
                for rid in &sw.route_ids {
                    if let Some(v) = route_settlements.get(rid) { at.extend(v.iter().copied()); }
                }
            }
            service_settlements.insert(sv.id, at.into_iter().collect());
        }
        Self { route_settlements, service_settlements, nodes_lon_lat }
    }
}

fn extract_rail_service_maps(
    geom: &RealizedSettlementGeometry,
) -> (FxHashMap<u32, crate::core::city_geometry::RailThroatEnd>, FxHashSet<u32>) {
    let mut route_ends = FxHashMap::default();
    let mut services_on_tracks = FxHashSet::default();
    if let Some(Some(ref rs)) = geom.transit_hubs.as_ref().and_then(|h| h.rail_services.as_ref()) {
        if let Some(ref re) = rs.route_ends {
            for (&rid, &end) in re { route_ends.insert(rid, end); }
        }
        for p in &rs.paths { services_on_tracks.insert(p.service_id); }
    }
    (route_ends, services_on_tracks)
}

fn hub_target_params(geom: &RealizedSettlementGeometry, target: HubTarget, scale: f64) -> ([f64; 2], f64, bool) {
    let (hub_m, deflect_m) = match (target, geom.transit_hubs.as_ref()) {
        (HubTarget::Road, Some(h)) => (h.harbor_hub_meters, h.harbor_deflect_radius_m),
        (HubTarget::Rail, Some(h)) => (h.rail_hub_meters, h.rail_deflect_radius_m),
        (HubTarget::Airship, Some(h)) => (h.skyport_hub_meters, h.skyport_deflect_radius_m),
        (HubTarget::Teleport, Some(h)) => (h.teleport_hub_meters, h.teleport_deflect_radius_m),
        _ => (None, 0.0),
    };
    let hub_shift = hub_m.map(|[hx, hy]| [hx * scale, -hy * scale]).unwrap_or([0.0, 0.0]);
    let deflect_r = deflect_m * scale;
    (hub_shift, deflect_r, hub_m.is_some() && deflect_r > 0.0)
}

fn build_one_city_ctx(
    state: &WorldState,
    s: &IndexedSettlement,
    geom: Arc<RealizedSettlementGeometry>,
    target: HubTarget,
    [ref_origin_nx, ref_origin_ny]: [f64; 2],
    ref_mpm: f64,
    rail_nodes: &FxHashMap<u32, [f64; 2]>,
) -> CityHubAdjustCtx {
    let [nx, ny] = lon_lat_to_mercator_normalized(s.lon, s.lat);
    let inv_ref = 1.0 / ref_mpm;
    let (origin_x, origin_y) = ((nx - ref_origin_nx) * inv_ref, (ny - ref_origin_ny) * inv_ref);
    let cos_lat = deg_to_rad(s.lat).cos().max(1e-4);
    let scale = inv_ref / (2.0 * std::f64::consts::PI * state.meta.planet_radius_meters * cos_lat);

    let mut ring_buf = Vec::new();
    let urban_hull = if target == HubTarget::Road {
        geom.ground_areas.iter().find(|g| g.kind == CityGroundKind::UrbanPad && g.ring.len() >= 6).map(|g| {
            project_quantized_into(&g.ring[..], origin_x, origin_y, scale, &mut ring_buf);
            ring_buf.clone()
        })
    } else { None };
    let urban_box = urban_hull.as_deref().map(poly_bbox).unwrap_or([0.0; 4]);
    let [bx0, by0, bx1, by1] = geom.bounds_meters;
    let (cx_m, cy_m) = ((bx0 + bx1) * 0.5, (by0 + by1) * 0.5);
    let road_handoff_r = geom.transit_hubs.as_ref().map(|h| h.road_hand_off_radius_m).unwrap_or(450.0) * scale;
    let realized_core_r = if target == HubTarget::Road && len2(cx_m, cy_m) > 25.0 {
        road_handoff_r.min((bx1 - bx0).max(by1 - by0) * 0.46 * scale)
    } else { 0.0 };
    let station_quad = if target == HubTarget::Road {
        geom.transit_hubs.as_ref()
            .and_then(|h| h.rail_station_outline_m.as_ref().and_then(|o| o.as_ref()))
            .and_then(|pts| fenced_station_outline(pts, origin_x, origin_y, scale))
    } else { None };
    let station_box = station_quad.as_deref().map(poly_bbox);

    let (hub_shift, deflect_r, has_hub) = hub_target_params(&geom, target, scale);
    let throat = if target == HubTarget::Rail && has_hub {
        build_station_throat(
            &geom, s.id, PlacedCity { origin_x, origin_y, scale }, hub_shift, deflect_r,
            RefFrame { ref_origin_nx, ref_origin_ny, inv_ref }, rail_nodes,
        )
    } else { None };
    let (route_ends, services_on_tracks) = extract_rail_service_maps(&geom);
    let mut max_influence = road_handoff_r.max(deflect_r + len2(hub_shift[0], hub_shift[1]) + 60.0 * scale);
    if let Some(ref th) = throat {
        let th_inf = len2(th.cx - origin_x, th.cy - origin_y) + th.bell_r.max(th.reach) + len2(th.sx, th.sy) + 60.0 * scale;
        max_influence = max_influence.max(th_inf);
    }
    let river_guard = if target == HubTarget::Rail && has_hub {
        Some(Arc::new(build_city_local_river_guard(state, s.lon, s.lat, (max_influence / scale.max(1e-9)).max(1_250.0), Some(&geom))))
    } else { None };

    CityHubAdjustCtx {
        settlement_id: s.id, origin_x, origin_y, scale, road_handoff_r,
        urban_hull, urban_box, realized_center: [origin_x + cx_m * scale, origin_y - cy_m * scale],
        realized_core_r, station_quad, station_box, hub_shift, deflect_r, max_influence,
        has_hub, throat, route_ends, services_on_tracks, river_guard, geom,
    }
}

/// A city placed in the reference city's metres: its origin there and the scale of its own metres.
#[derive(Clone, Copy)]
struct PlacedCity {
    origin_x: f64,
    origin_y: f64,
    scale: f64,
}

/// The reference city's frame: its Mercator origin and its metres per Mercator unit.
#[derive(Clone, Copy)]
struct RefFrame {
    ref_origin_nx: f64,
    ref_origin_ny: f64,
    inv_ref: f64,
}

fn build_station_throat(
    geom: &RealizedSettlementGeometry,
    settlement_id: u32,
    placed: PlacedCity,
    hub_shift: [f64; 2],
    deflect_r: f64,
    frame: RefFrame,
    rail_nodes: &FxHashMap<u32, [f64; 2]>,
) -> Option<StationThroat> {
    let RefFrame { ref_origin_nx, ref_origin_ny, inv_ref } = frame;
    let PlacedCity { origin_x, origin_y, scale } = placed;
    let hubs = geom.transit_hubs.as_ref()?;
    let ta = hubs.rail_throat_ends_m.a.max(0.0);
    let tb = hubs.rail_throat_ends_m.b.max(0.0);
    if ta <= 0.0 && tb <= 0.0 { return None; }
    let [cx, cy] = if let Some(&[nlon, nlat]) = rail_nodes.get(&settlement_id) {
        let [nnx, nny] = lon_lat_to_mercator_normalized(nlon, nlat);
        [(nnx - ref_origin_nx) * inv_ref, (nny - ref_origin_ny) * inv_ref]
    } else {
        [origin_x, origin_y]
    };
    let (hx, hy) = (origin_x + hub_shift[0], origin_y + hub_shift[1]);
    let (sx, sy) = (hx - cx, hy - cy);
    let lead = THROAT_LEAD_M * scale;
    let bend = THROAT_BEND_MIN_M.max(1.5 * ta.max(tb)) * scale;
    Some(StationThroat {
        cx, cy, sx, sy, bell_r: deflect_r.max(2.5 * len2(sx, sy)),
        hx, hy, ux: hubs.rail_axis_rad.cos(), uy: -hubs.rail_axis_rad.sin(),
        la: ta * scale, lb: tb * scale, lead, bend, reach: ta.max(tb) * scale + lead + bend,
        between: ThroatBetween::Fade,
    })
}

/// The square about a city that its line overrides are compiled for: its corners `lo` and `hi` and
/// its centre in normalized Mercator, the Mercator units in a metre there and how many metres one
/// unit is, and the box the city-local lines are clipped to, in metres.
#[derive(Clone, Copy)]
pub struct OverrideWindow {
    pub lo: [f64; 2],
    pub hi: [f64; 2],
    pub origin_nx: f64,
    pub origin_ny: f64,
    pub merc_per_meter: f64,
    pub inv_mpm: f64,
    pub out_clip: ClipBox,
}

/// Resolves ALL settlements whose padded bounds overlap the window into `CityHubAdjustCtx`s in the
/// window's city-local meter space.
pub fn build_overlapping_city_ctxs(
    world: &LoadedWorld,
    slice_cache: &SliceTileCache,
    self_s: &IndexedSettlement,
    self_geom: &Arc<RealizedSettlementGeometry>,
    window: OverrideWindow,
    target: HubTarget,
    rail_nodes: &FxHashMap<u32, [f64; 2]>,
) -> Vec<CityHubAdjustCtx> {
    let OverrideWindow { lo, hi, origin_nx, origin_ny, merc_per_meter, .. } = window;
    let pad = (hi[0] - lo[0]).max(hi[1] - lo[1]) * 0.5;
    let mut cands = Vec::new();
    slice_cache.grids.settlements.collect_sorted([lo[0] - pad, lo[1] - pad], [hi[0] + pad, hi[1] + pad], &mut cands);
    let mut out = Vec::with_capacity(cands.len().max(1));
    let mut seen_self = false;
    for idx_u32 in cands {
        let idx = idx_u32 as usize;
        let s = &slice_cache.settlements[idx];
        if s.max_nx < lo[0] - pad || s.min_nx > hi[0] + pad || s.max_ny < lo[1] - pad || s.min_ny > hi[1] + pad {
            continue;
        }
        let geom = if idx == self_s.index {
            seen_self = true;
            Arc::clone(self_geom)
        } else {
            let Some(g) = slice_cache.resolve_settlement_geometry(world, idx) else { continue };
            g
        };
        out.push(build_one_city_ctx(&world.state, s, geom, target, [origin_nx, origin_ny], merc_per_meter, rail_nodes));
    }
    if !seen_self {
        out.push(build_one_city_ctx(&world.state, self_s, Arc::clone(self_geom), target, [origin_nx, origin_ny], merc_per_meter, rail_nodes));
    }
    out
}

/// Deduplicates physical segments in city-local meters (0.2m quantization) AFTER approach splicing.
pub fn dedup_local_runs(runs: Vec<Vec<[f64; 2]>>, seen: &mut FxHashSet<(i64, i64, i64, i64)>) -> Vec<Vec<[f64; 2]>> {
    let q = |p: [f64; 2]| -> (i64, i64) { ((p[0] * 5.0).round() as i64, (p[1] * 5.0).round() as i64) };
    let mut out = Vec::new();
    for run in runs {
        let mut cur: Vec<[f64; 2]> = Vec::new();
        for win in run.windows(2) {
            let (ka, kb) = (q(win[0]), q(win[1]));
            if ka == kb { continue; }
            let key = if ka < kb { (ka.0, ka.1, kb.0, kb.1) } else { (kb.0, kb.1, ka.0, ka.1) };
            if !seen.insert(key) {
                if cur.len() >= 2 { out.push(std::mem::take(&mut cur)); } else { cur.clear(); }
                continue;
            }
            if cur.is_empty() { cur.push(win[0]); }
            cur.push(win[1]);
        }
        if cur.len() >= 2 { out.push(cur); }
    }
    out
}

/// How a rail run is drawn: its style pair and two line scalars, whether it is a tunnel and which of
/// its ends are portals, and whether it is a passing loop.
#[derive(Clone, Copy)]
pub struct RailRunLook {
    pub style: [f32; 2],
    pub sa: f64,
    pub sb: f64,
    pub is_tunnel: bool,
    pub portal_start: bool,
    pub portal_end: bool,
    pub is_passing_loop: bool,
}

/// Emits local override runs with clip-aware tunnel portal flags & remaining length or passing-loop end taper.
pub fn emit_local_rail_runs(
    runs: &[Vec<[f64; 2]>],
    clip: ClipBox,
    look: RailRunLook,
    out: &mut Vec<f32>,
    scratch: &mut Vec<LinePt>,
) {
    let RailRunLook { style, sa, sb, is_tunnel, portal_start, portal_end, is_passing_loop } = look;
    for run in runs {
        if run.len() < 2 { continue; }
        let mut full_len = 0.0;
        for w in run.windows(2) { full_len += len2(w[1][0] - w[0][0], w[1][1] - w[0][1]); }
        for clipped in clip_tile_polyline_with_phase(run, clip, 0.0) {
            if is_tunnel || is_passing_loop {
                let mut piece_len = 0.0;
                for w in clipped.pts.windows(2) { piece_len += len2(w[1][0] - w[0][0], w[1][1] - w[0][1]); }
                let eff_sb = if is_tunnel {
                    let ps = portal_start && clipped.start_dist <= 1e-4;
                    let pe = portal_end && (clipped.start_dist + piece_len) >= full_len - 1e-4;
                    f64::from(tunnel_portal_scalar_b(ps, pe))
                } else { sb };
                scratch.clear();
                let mut d = 0.0;
                for (i, &p) in clipped.pts.iter().enumerate() {
                    if i > 0 { d += len2(p[0] - clipped.pts[i - 1][0], p[1] - clipped.pts[i - 1][1]); }
                    let local_a = if is_tunnel { (piece_len - d).max(0.0) } else { d.min((piece_len - d).max(0.0)) };
                    scratch.push(LinePt { x: p[0], y: p[1], d: clipped.start_dist + d, a: local_a, b: eff_sb });
                }
                append_run_as_clipped_segments(scratch, style, DEFAULT_MAX_MITER as f32, out);
            } else {
                build_line_pts(&TileLineRun { pts: clipped.pts, start_dist: clipped.start_dist }, sa, sb, scratch);
                append_run_as_clipped_segments(scratch, style, DEFAULT_MAX_MITER as f32, out);
            }
        }
    }
}
