//! Eager waterfall whitewater polyline compiler for `WorldGpuScene::waterfalls`.
//!
//! Mirrors `packages/tiles/src/world-geojson/emit-waterfalls.ts`: walks upstream `0.24 * total_len`
//! and downstream `0.76 * total_len` along each river's centerline anchored on `[wf.lon, wf.lat]`,
//! then subdivides into smooth sub-segments so `scalar_a` (width in meters) and `scalar_b`
//! (`uFlow` in `blend_start..blend_end`) interpolate accurately across 64 B/seg `ChunkedLineLayer`.

use super::world_scene::{ChunkedLineLayer, WorldChunkGrid, WORLD_CHUNK_COUNT};
use super::world_scene_lines::{
    finalize_buckets, pack_interp_unit, pack_interp_widths, push_segment_with_flags, SEG_FLAG_INTERP_SCALARS,
    LineSegment,
};
use crate::core::geo::lon_lat_to_mercator_normalized;
use crate::core::{River, Waterfall, WaterfallKind, WorldState};
use crate::math::len2;
use rustc_hash::FxHashMap;
use std::f64::consts::PI;

const CREST_UFLOW: f64 = 0.24;
const WATERFALL_MAX_MITER: f32 = 1.8;
const WATERFALL_SUBDIVISIONS: usize = 16;

struct WaterfallSlice {
    coords: Vec<[f64; 2]>,
    width_start: f64,
    width_end: f64,
    blend_start: f64,
    blend_end: f64,
}

#[inline]
fn river_pt(coords: &[f32], k: usize) -> [f64; 2] {
    [f64::from(coords[k * 2]), f64::from(coords[k * 2 + 1])]
}

#[inline]
fn river_width(river: &River, wf: &Waterfall, k: usize, n: usize) -> f64 {
    let idx = k.min(n - 1);
    river
        .width_meters_at_vertex
        .as_deref()
        .and_then(|arr| arr.get(idx).copied())
        .map(f64::from)
        .filter(|w| w.is_finite() && *w > 0.0)
        .unwrap_or_else(|| wf.width_meters.max(4.0))
}

#[inline]
fn seg_dist_m(a: [f64; 2], b: [f64; 2], m_per_deg_lat: f64) -> f64 {
    let m_lon = m_per_deg_lat * (((a[1] + b[1]) * 0.5 * PI / 180.0).cos()).max(0.15);
    len2((b[0] - a[0]) * m_lon, (b[1] - a[1]) * m_per_deg_lat)
}

fn project_crest_onto_river(river: &River, wf: &Waterfall, n: usize, m_per_deg_lat: f64) -> (usize, [f64; 2], f64) {
    let coords = &river.coordinates[..];
    let vi = wf.vertex_index as usize;
    let lo = vi.saturating_sub(6).min(n - 2);
    let hi = (vi + 6).min(n - 2).max(lo);
    let m_lon_ref = m_per_deg_lat * ((wf.lat * PI / 180.0).cos()).max(0.15);
    let (mut best_seg, mut best_t, mut best_d2) = (vi.saturating_sub(1).min(n - 2), 0.5, f64::INFINITY);
    for s in lo..=hi {
        let (a, b) = (river_pt(coords, s), river_pt(coords, s + 1));
        let (ax, ay) = ((a[0] - wf.lon) * m_lon_ref, (a[1] - wf.lat) * m_per_deg_lat);
        let (vx, vy) = ((b[0] - a[0]) * m_lon_ref, (b[1] - a[1]) * m_per_deg_lat);
        let l2 = vx * vx + vy * vy;
        let t = if l2 > 1e-6 { (-(ax * vx + ay * vy) / l2).clamp(0.0, 1.0) } else { 0.0 };
        let d2 = (ax + vx * t).powi(2) + (ay + vy * t).powi(2);
        if d2 < best_d2 {
            best_d2 = d2;
            best_seg = s;
            best_t = t;
        }
    }
    let (a, b) = (river_pt(coords, best_seg), river_pt(coords, best_seg + 1));
    let crest_pt = [a[0] + (b[0] - a[0]) * best_t, a[1] + (b[1] - a[1]) * best_t];
    let wa = river_width(river, wf, best_seg, n);
    let crest_w = wa + (river_width(river, wf, best_seg + 1, n) - wa) * best_t;
    (best_seg, crest_pt, crest_w)
}

/// A waterfall's crest: the point on the river and the river's width there.
#[derive(Clone, Copy)]
struct Crest {
    crest_pt: [f64; 2],
    crest_w: f64,
}

/// Where a walk along the river starts and which way it steps.
#[derive(Clone, Copy)]
struct WalkFrom {
    start_idx: isize,
    step: isize,
}

fn walk_river(
    river: &River,
    wf: &Waterfall,
    n: usize,
    crest: Crest,
    walk: WalkFrom,
    max_len_m: f64,
    m_per_deg_lat: f64,
) -> (Vec<[f64; 2]>, f64, f64) {
    let WalkFrom { start_idx, step } = walk;
    let Crest { crest_pt, crest_w } = crest;
    let coords = &river.coordinates[..];
    let (mut pts, mut actual_m, mut end_w) = (Vec::new(), 0.0, crest_w);
    let (mut cur_pt, mut cur_w, mut idx) = (crest_pt, crest_w, start_idx);
    while idx >= 0 && (idx as usize) < n && actual_m < max_len_m {
        let nxt_pt = river_pt(coords, idx as usize);
        let nxt_w = river_width(river, wf, idx as usize, n);
        let d = seg_dist_m(cur_pt, nxt_pt, m_per_deg_lat);
        if d < 1e-3 {
            cur_pt = nxt_pt;
            cur_w = nxt_w;
            idx += step;
            continue;
        }
        if actual_m + d >= max_len_m {
            let t = (max_len_m - actual_m) / d;
            pts.push([cur_pt[0] + (nxt_pt[0] - cur_pt[0]) * t, cur_pt[1] + (nxt_pt[1] - cur_pt[1]) * t]);
            end_w = cur_w + (nxt_w - cur_w) * t;
            actual_m = max_len_m;
            break;
        }
        pts.push(nxt_pt);
        end_w = nxt_w;
        actual_m += d;
        cur_pt = nxt_pt;
        cur_w = nxt_w;
        idx += step;
    }
    (pts, actual_m, end_w)
}

fn slice_river_waterfall(river: &River, wf: &Waterfall, up_m: f64, down_m: f64, m_per_deg_lat: f64) -> Option<WaterfallSlice> {
    let n = river.coordinates.len() >> 1;
    if n < 2 {
        return None;
    }
    let (best_seg, crest_pt, crest_w) = project_crest_onto_river(river, wf, n, m_per_deg_lat);
    let (mut up_pts, up_len, up_w) = walk_river(
        river, wf, n, Crest { crest_pt, crest_w }, WalkFrom { start_idx: best_seg as isize, step: -1 }, up_m,
        m_per_deg_lat,
    );
    up_pts.reverse();
    let (down_pts, down_len, down_w) = walk_river(
        river, wf, n, Crest { crest_pt, crest_w }, WalkFrom { start_idx: best_seg as isize + 1, step: 1 }, down_m,
        m_per_deg_lat,
    );
    let mut coords = Vec::with_capacity(up_pts.len() + 1 + down_pts.len());
    coords.extend(up_pts);
    coords.push(crest_pt);
    coords.extend(down_pts);
    if coords.len() < 2 || up_len + down_len < 1.0 {
        return None;
    }
    let blend_start = (CREST_UFLOW * (1.0 - up_len / up_m.max(1.0))).max(0.0);
    let blend_end = (CREST_UFLOW + (1.0 - CREST_UFLOW) * (down_len / down_m.max(1.0))).min(1.0);
    Some(WaterfallSlice { coords, width_start: up_w.max(4.0), width_end: down_w.max(4.0), blend_start, blend_end })
}

fn build_waterfall_geom(wf: &Waterfall, rv: Option<&River>, up_m: f64, down_m: f64, m_per_deg_lat: f64) -> WaterfallSlice {
    if let Some(s) = rv.and_then(|r| slice_river_waterfall(r, wf, up_m, down_m, m_per_deg_lat)) {
        return s;
    }
    let m_lon = m_per_deg_lat * ((wf.lat * PI / 180.0).cos()).max(0.15);
    let (fx, fy) = (wf.bearing_rad.cos(), wf.bearing_rad.sin());
    let w = wf.width_meters.max(4.0);
    WaterfallSlice {
        coords: vec![
            [wf.lon - (fx * up_m) / m_lon, wf.lat - (fy * up_m) / m_per_deg_lat],
            [wf.lon, wf.lat],
            [wf.lon + (fx * down_m) / m_lon, wf.lat + (fy * down_m) / m_per_deg_lat],
        ],
        width_start: w,
        width_end: w,
        blend_start: 0.0,
        blend_end: 1.0,
    }
}

fn resample_mercator(coords: &[[f64; 2]], steps: usize) -> (Vec<[f64; 2]>, Vec<f64>) {
    let raw: Vec<[f64; 2]> = coords.iter().map(|&[lon, lat]| lon_lat_to_mercator_normalized(lon, lat)).collect();
    let mut cum = Vec::with_capacity(raw.len());
    cum.push(0.0);
    for w in raw.windows(2) {
        cum.push(cum.last().copied().unwrap() + len2(w[1][0] - w[0][0], w[1][1] - w[0][1]));
    }
    let total = *cum.last().unwrap_or(&0.0);
    if total <= 1e-12 {
        return (raw, cum);
    }
    let mut pts = Vec::with_capacity(steps + 1);
    let mut dists = Vec::with_capacity(steps + 1);
    let mut seg = 0usize;
    for k in 0..=steps {
        let target = total * (k as f64 / steps as f64);
        while seg + 1 < cum.len() - 1 && cum[seg + 1] < target {
            seg += 1;
        }
        let span = (cum[seg + 1] - cum[seg]).max(1e-18);
        let t = ((target - cum[seg]) / span).clamp(0.0, 1.0);
        let (a, b) = (raw[seg], raw[seg + 1]);
        pts.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
        dists.push(target);
    }
    (pts, dists)
}

fn waterfall_kind_and_len(wf: &Waterfall) -> (f32, f64) {
    match wf.kind {
        WaterfallKind::Cataract => (1.0, (wf.drop_meters * 6.5 + wf.width_meters * 2.4).clamp(240.0, 620.0)),
        WaterfallKind::Plunge => (2.0, (wf.drop_meters * 5.0 + wf.width_meters * 1.8).clamp(180.0, 480.0)),
        WaterfallKind::Cascade => (3.0, (wf.drop_meters * 7.5 + wf.width_meters * 2.0).clamp(220.0, 560.0)),
        WaterfallKind::Rapids => (4.0, (wf.drop_meters * 8.5 + wf.width_meters * 2.6).clamp(260.0, 660.0)),
    }
}

pub(super) fn build_waterfall_line_layer(grid: &mut WorldChunkGrid, state: &WorldState) -> ChunkedLineLayer {
    let waterfalls = state.waterfalls.as_deref().unwrap_or(&[]);
    if waterfalls.is_empty() {
        return ChunkedLineLayer::default();
    }
    let m_per_deg_lat = state.meta.planet_radius_meters * PI / 180.0;
    let river_by_id: FxHashMap<u32, &River> = state.rivers.iter().map(|r| (r.id, r)).collect();
    let mut buckets = vec![Vec::new(); WORLD_CHUNK_COUNT];

    for (idx, wf) in waterfalls.iter().enumerate() {
        let (cat, total_len) = waterfall_kind_and_len(wf);
        let geom = build_waterfall_geom(
            wf,
            river_by_id.get(&wf.river_id).copied(),
            CREST_UFLOW * total_len,
            (1.0 - CREST_UFLOW) * total_len,
            m_per_deg_lat,
        );
        let (pts, dists) = resample_mercator(&geom.coords, WATERFALL_SUBDIVISIONS);
        let total = *dists.last().unwrap_or(&0.0);
        if pts.len() < 2 || total <= 1e-12 {
            continue;
        }
        let fid = (idx + 1) as f32;
        let last = pts.len() - 2;
        for i in 0..=last {
            let t0 = (dists[i] / total).clamp(0.0, 1.0);
            let t1 = (dists[i + 1] / total).clamp(0.0, 1.0);
            let w0 = (geom.width_start + (geom.width_end - geom.width_start) * t0) as f32;
            let w1 = (geom.width_start + (geom.width_end - geom.width_start) * t1) as f32;
            let b0 = (geom.blend_start + (geom.blend_end - geom.blend_start) * t0) as f32;
            let b1 = (geom.blend_start + (geom.blend_end - geom.blend_start) * t1) as f32;
            let sa = pack_interp_widths(w0, w1);
            let sb = pack_interp_unit(b0, b1);
            let prev = (i > 0).then(|| pts[i - 1]);
            let next = (i < last).then(|| pts[i + 2]);
            push_segment_with_flags(
                grid, &mut buckets,
                LineSegment {
                    p0: pts[i], p1: pts[i + 1], prev, next, dist0_merc: dists[i], dist1_merc: dists[i + 1],
                },
                [fid, cat, sa, sb], SEG_FLAG_INTERP_SCALARS, WATERFALL_MAX_MITER,
            );
        }
    }
    finalize_buckets(buckets)
}
