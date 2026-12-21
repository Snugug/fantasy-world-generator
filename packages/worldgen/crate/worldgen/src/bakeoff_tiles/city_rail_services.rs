//! Station track rail-service stripes (`service_station_code`, `open_line_end_bands`,
//! `push_station_service_pieces`) and city-local `rail-services` override compilation matching
//! `packages/tiles/src/city-tile/push-station-service-pieces.ts` & `service-stripes.ts`.

use super::city_macro_ctx::RailStationLookup;
use super::line_extrude::{
    append_run_as_clipped_segments, build_line_pts, clip_tile_polyline_with_phase, DEFAULT_MAX_MITER,
};
use super::macro_adjust::{adjust_rail_runs_full, CityHubAdjustCtx};
use crate::core::city_geometry::{CityRailServicePath, CityTransitHubs, RailThroatEnd, TRIP_SERVICE_ID_BASE};
use crate::core::WorldState;
use crate::math::len2;
use crate::tile_clip::ClipBox;
use crate::tile_lines::LinePt;
use rustc_hash::{FxHashMap, FxHashSet};

const SERVICE_STATION_CODE: i32 = 10_000;
const SERVICE_STATION_SHOWN_CODE: i32 = 2_000_000;

/// Precomputed open-line rail service piece (reused for both world overlay and city overrides).
#[derive(Clone, Debug)]
pub struct RailServicePiece {
    pub service_id: u32,
    pub route_id: u32,
    pub cat: f32,
    pub colour: u32,
    pub slot: f64,
    pub lanes: usize,
    pub band: usize,
    pub pts_lon_lat: Vec<[f64; 2]>,
    pub min_nx: f64,
    pub min_ny: f64,
    pub max_nx: f64,
    pub max_ny: f64,
    pub nx: Vec<f64>,
    pub ny: Vec<f64>,
}

/// Encodes per-point station-track service stripe `scalar_b` matching `service-stripes.ts`.
#[inline]
pub fn service_station_code(k: f64, n: f64, shown: bool) -> f32 {
    let nq = (10.0 * n).round().clamp(10.0, 999.0) as i32;
    let kq = (10.0 * k).round().clamp(0.0, 999.0) as i32;
    let base = SERVICE_STATION_CODE + if shown { SERVICE_STATION_SHOWN_CODE } else { 0 };
    -(base + nq * 1000 + kq) as f32
}

#[inline]
fn service_lane_code_local(copy: u32, slot: f64, lanes: usize, band: usize, through: bool) -> f64 {
    let n = lanes.clamp(1, 99) as i32;
    let k = (band as i32).clamp(0, n - 1);
    let s = slot.clamp(-24.5, 24.5);
    let code = if through { 4_000_000 } else { 0 }
        + (copy as i32) * 1_000_000
        + k * 10_000
        + 100 * n
        + (2.0 * s + 50.0).round() as i32;
    f64::from(code)
}

fn line_comes_within(coords: &[[f64; 2]], node: [f64; 2], m_lon: f64, m_lat: f64, max_r2: f64) -> bool {
    for i in 0..coords.len() {
        let (ax, ay) = ((coords[i][0] - node[0]) * m_lon, (coords[i][1] - node[1]) * m_lat);
        if ax * ax + ay * ay <= max_r2 { return true; }
        if i + 1 < coords.len() {
            let (bx, by) = ((coords[i + 1][0] - node[0]) * m_lon, (coords[i + 1][1] - node[1]) * m_lat);
            let (dx, dy) = (bx - ax, by - ay);
            let l2 = dx * dx + dy * dy;
            let t = if l2 > 1e-6 { (-(ax * dx + ay * dy) / l2).clamp(0.0, 1.0) } else { 0.0 };
            let (cx, cy) = (ax + dx * t, ay + dy * t);
            if cx * cx + cy * cy <= max_r2 { return true; }
        }
    }
    false
}

/// Computes `(service_id, end) -> Vec<(band, lanes)>` for open-line service pieces meeting a station.
pub fn open_line_end_bands(
    pieces: &[RailServicePiece],
    state: &WorldState,
    settlement_id: u32,
    s_lon: f64,
    s_lat: f64,
    hubs: &CityTransitHubs,
    nodes_lon_lat: &FxHashMap<u32, [f64; 2]>,
) -> FxHashMap<(u32, RailThroatEnd), Vec<[f64; 2]>> {
    let mut out: FxHashMap<(u32, RailThroatEnd), Vec<[f64; 2]>> = FxHashMap::default();
    let Some(Some(ref rs)) = hubs.rail_services else { return out };
    let Some(ref route_ends) = rs.route_ends else { return out };
    let services: FxHashSet<u32> = rs.paths.iter().map(|p| p.service_id).collect();
    let node = nodes_lon_lat.get(&settlement_id).copied().unwrap_or([s_lon, s_lat]);
    let m_lat = state.meta.planet_radius_meters * std::f64::consts::PI / 180.0;
    let m_lon = m_lat * (node[1] * std::f64::consts::PI / 180.0).cos().max(0.15);
    let max_reach_m = hubs.rail_throat_ends_m.a.max(hubs.rail_throat_ends_m.b) + 1_200.0;
    let max_r2 = max_reach_m * max_reach_m;

    for p in pieces {
        if !services.contains(&p.service_id) || p.lanes == 0 { continue; }
        let Some(&end) = route_ends.get(&p.route_id) else { continue };
        if !line_comes_within(&p.pts_lon_lat, node, m_lon, m_lat, max_r2) { continue; }
        let band = [p.band as f64, p.lanes as f64];
        let list = out.entry((p.service_id, end)).or_default();
        if !list.iter().any(|x| (x[0] - band[0]).abs() < 1e-6 && (x[1] - band[1]).abs() < 1e-6) {
            list.push(band);
        }
    }
    out
}

fn keep_segments_in_box(pts: &[[f64; 4]], clip: ClipBox) -> Vec<(Vec<[f64; 4]>, f64)> {
    let mut out = Vec::new();
    let (mut cur, mut cur_start, mut cum): (Vec<[f64; 4]>, f64, f64) = (Vec::new(), 0.0, 0.0);
    for win in pts.windows(2) {
        let (a, b) = (win[0], win[1]);
        let seg_len = len2(b[0] - a[0], b[1] - a[1]);
        if clip.segment([a[0], a[1]], [b[0], b[1]]).is_some() {
            if cur.is_empty() { cur_start = cum; cur.push(a); }
            cur.push(b);
        } else if cur.len() >= 2 {
            out.push((std::mem::take(&mut cur), cur_start));
        } else {
            cur.clear();
        }
        cum += seg_len;
    }
    if cur.len() >= 2 { out.push((cur, cur_start)); }
    out
}

/// Emits station-track service stripes (passenger + freight + trip trains) into `out` segments.
pub fn push_station_service_pieces(
    city: &CityHubAdjustCtx,
    paths: &[CityRailServicePath],
    open_ends: &FxHashMap<(u32, RailThroatEnd), Vec<[f64; 2]>>,
    service_style: &FxHashMap<u32, (f32, u32)>,
    clip: ClipBox,
    out: &mut Vec<f32>,
    scratch: &mut Vec<LinePt>,
) {
    let mut tags_of: FxHashMap<u32, (f32, u32)> = FxHashMap::default();
    let mut used = [0u32; 10];
    for p in paths {
        if let Some(&(cat, col)) = service_style.get(&p.service_id) {
            if tags_of.insert(p.service_id, (cat, col)).is_none() && (col as usize) < 10 {
                used[col as usize] += 1;
            }
        }
    }
    for p in paths {
        if tags_of.contains_key(&p.service_id) || p.service_id < TRIP_SERVICE_ID_BASE { continue; }
        let mut best_c = 0usize;
        for c in 1..10 { if used[c] < used[best_c] { best_c = c; } }
        used[best_c] += 1;
        tags_of.insert(p.service_id, (9.0, best_c as u32));
    }
    for path in paths {
        let Some(&(cat, col)) = tags_of.get(&path.service_id) else { continue };
        let shown = path.freight.unwrap_or(false);
        let tb = [f64::from(path.track_band[0]), f64::from(path.track_band[1])];
        let bands_at = |end: Option<RailThroatEnd>, own: Option<[u32; 2]>| -> Vec<[f64; 2]> {
            if let Some(e) = end {
                if let Some(list) = open_ends.get(&(path.service_id, e)) { return list.clone(); }
                if let Some(o) = own { return vec![[f64::from(o[0]), f64::from(o[1])]]; }
            }
            vec![tb]
        };
        for [kf, nf] in bands_at(path.from, path.end_bands.from) {
            for [ke, ne] in bands_at(path.to, path.end_bands.to) {
                let pts: Vec<[f64; 4]> = path.pts.iter().enumerate().map(|(i, &[x, y])| {
                    let q = path.end_weights.get(i).copied().unwrap_or(0.0);
                    let w = q.abs();
                    let (k1, n1) = if q < 0.0 { (kf, nf) } else { (ke, ne) };
                    [city.origin_x + x * city.scale, city.origin_y - y * city.scale, tb[0] + (k1 - tb[0]) * w, tb[1] + (n1 - tb[1]) * w]
                }).collect();
                for (run, start_dist) in keep_segments_in_box(&pts, clip) {
                    scratch.clear();
                    let mut d = start_dist;
                    for (i, &p) in run.iter().enumerate() {
                        if i > 0 { d += len2(p[0] - run[i - 1][0], p[1] - run[i - 1][1]); }
                        let code = f64::from(service_station_code(p[2], p[3], shown));
                        scratch.push(LinePt { x: p[0], y: p[1], d, a: col as f64, b: code });
                    }
                    append_run_as_clipped_segments(scratch, [path.service_id as f32, cat], DEFAULT_MAX_MITER as f32, out);
                }
            }
        }
    }
}

/// Compiles city-local `city_rail_services` segments (adjusted open-line approaches + station-track stripes).
#[allow(clippy::too_many_arguments)]
pub fn build_city_rail_services_segments(
    state: &WorldState,
    pieces: &[RailServicePiece],
    cities: &[CityHubAdjustCtx],
    lookup: &RailStationLookup,
    lo: [f64; 2],
    hi: [f64; 2],
    origin_nx: f64,
    origin_ny: f64,
    merc_per_meter: f64,
    out_clip: ClipBox,
) -> Vec<f32> {
    if pieces.is_empty() { return Vec::new(); }
    let inv_mpm = 1.0 / merc_per_meter;
    let pad = (hi[0] - lo[0]).max(hi[1] - lo[1]) * 0.5;
    let mut service_style: FxHashMap<u32, (f32, u32)> = FxHashMap::default();
    let (mut out, mut scratch, mut through) = (Vec::new(), Vec::with_capacity(128), Vec::new());

    for p in pieces {
        service_style.entry(p.service_id).or_insert((p.cat, p.colour));
        if p.max_nx < lo[0] - pad || p.min_nx > hi[0] + pad || p.max_ny < lo[1] - pad || p.min_ny > hi[1] + pad {
            continue;
        }
        let local: Vec<[f64; 2]> = p.nx.iter().zip(&p.ny).map(|(&x, &y)| [(x - origin_nx) * inv_mpm, (y - origin_ny) * inv_mpm]).collect();
        if local.len() < 2 { continue; }
        through.clear();
        let drawn_for = lookup.service_settlements.get(&p.service_id).map(Vec::as_slice).unwrap_or(&[]);
        let runs = adjust_rail_runs_full(vec![local], p.route_id, Some(p.service_id), drawn_for, false, cities, &mut through);
        for (list, is_through) in [(&runs, false), (&through, true)] {
            for run in list {
                for clipped in clip_tile_polyline_with_phase(run, out_clip, 0.0) {
                    for copy in [1u32, 2u32] {
                        let sb = service_lane_code_local(copy, p.slot, p.lanes, p.band, is_through);
                        build_line_pts(&clipped, p.colour as f64, sb, &mut scratch);
                        append_run_as_clipped_segments(&scratch, [p.service_id as f32, p.cat], DEFAULT_MAX_MITER as f32, &mut out);
                    }
                }
            }
        }
    }

    for city in cities {
        let Some(ref hubs) = city.geom.transit_hubs else { continue };
        let Some(Some(ref rs)) = hubs.rail_services else { continue };
        if rs.paths.is_empty() { continue; }
        let (s_lon, s_lat) = state.settlements.iter().find(|s| s.id == city.settlement_id).map(|s| (s.lon, s.lat)).unwrap_or((0.0, 0.0));
        let open_ends = open_line_end_bands(pieces, state, city.settlement_id, s_lon, s_lat, hubs, &lookup.nodes_lon_lat);
        push_station_service_pieces(city, &rs.paths, &open_ends, &service_style, out_clip, &mut out, &mut scratch);
    }
    out
}
