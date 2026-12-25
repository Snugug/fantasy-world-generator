//! Station trackwork compiler (`smooth_quantized_curve`, `extend_throat_ends`,
//! `split_track_by_overlap`, frog `check_rails`, `compile_settlement_trackwork`) matching
//! `packages/tiles/src/city-tile/station-trackwork*.ts`.

use super::station_trackwork_emit::compile_switch_timbers;
use crate::core::city_geometry::{CityStreetTier, RealizedSettlementGeometry, CITY_METER_SCALE};
use crate::math::len2;

pub const OVERLAP_DIST_M: f64 = 2.50;
const SHADER_RAIL_OFFSET_M: f64 = 0.53 * 1.35;
const SHADER_GAUGE_M: f64 = 2.0 * SHADER_RAIL_OFFSET_M;
const CHECK_RAIL_OFFSET_M: f64 = SHADER_RAIL_OFFSET_M - 0.14;
const CHECK_RAIL_HALF_LEN_M: f64 = 1.55;
const THROAT_EXTEND_M: f64 = 0.65;

#[derive(Clone, Debug)]
pub struct RawStationTrack {
    pub id: u32,
    pub freight: bool,
    pub width_meters: f64,
    pub min_zoom: u32,
    pub pts: Vec<[f64; 2]>,
}

#[derive(Clone, Copy, Debug)]
pub struct StationThroatSpec {
    pub hub: [f64; 2],
    pub axis_ux: f64,
    pub axis_uy: f64,
    pub throat_a: f64,
    pub throat_b: f64,
}

#[derive(Clone, Debug)]
pub struct TrackPieceWithDist {
    pub pts: Vec<[f64; 2]>,
    pub start_dist_m: f64,
}

#[derive(Clone, Debug)]
pub struct CompiledTrackEntry {
    pub id: u32,
    pub freight: bool,
    pub width_meters: f64,
    pub min_zoom: u32,
    pub clear_runs: Vec<TrackPieceWithDist>,
    pub overlap_runs: Vec<TrackPieceWithDist>,
}

#[derive(Clone, Debug, Default)]
pub struct CompiledStationTrackwork {
    pub tracks: Vec<CompiledTrackEntry>,
    pub switch_timbers: Vec<[[f64; 2]; 2]>,
    pub check_rails: Vec<[[f64; 2]; 2]>,
}

pub(super) struct IndexedTrack {
    pub(super) id: u32,
    pub(super) freight: bool,
    pub(super) width_meters: f64,
    pub(super) min_zoom: u32,
    pub(super) pts: Vec<[f64; 2]>,
    pub(super) cum: Vec<f64>,
    pub(super) bbox: [f64; 4],
    pub(super) is_straight: bool,
    pub(super) arc_len: f64,
}

fn compute_bbox(pts: &[[f64; 2]]) -> [f64; 4] {
    let (mut x0, mut y0, mut x1, mut y1) = (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
    for &[x, y] in pts {
        x0 = x0.min(x); y0 = y0.min(y); x1 = x1.max(x); y1 = y1.max(y);
    }
    [x0, y0, x1, y1]
}

#[inline]
pub(super) fn boxes_near(a: [f64; 4], b: [f64; 4], pad: f64) -> bool {
    !(a[2] + pad < b[0] || a[0] - pad > b[2] || a[3] + pad < b[1] || a[1] - pad > b[3])
}

fn cum_arc(pts: &[[f64; 2]]) -> Vec<f64> {
    let mut c = vec![0.0; pts.len()];
    for i in 1..pts.len() {
        c[i] = c[i - 1] + len2(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    }
    c
}

/// Smooths 0.25 m Int16 quantization staircase jitter on curved turnout polylines (clamped <= 0.14 m).
pub fn smooth_quantized_curve(raw: &[[f64; 2]]) -> Vec<[f64; 2]> {
    let mut pts = raw.to_vec();
    if pts.len() < 4 { return pts; }
    for _ in 0..2 {
        let mut next = pts.clone();
        for i in 1..pts.len() - 1 {
            let (a, b, c) = (pts[i - 1], pts[i], pts[i + 1]);
            let sx = 0.25 * a[0] + 0.5 * b[0] + 0.25 * c[0];
            let sy = 0.25 * a[1] + 0.5 * b[1] + 0.25 * c[1];
            let (dx, dy) = (sx - raw[i][0], sy - raw[i][1]);
            let d = len2(dx, dy);
            next[i] = if d > 0.14 { [raw[i][0] + (dx * 0.14) / d, raw[i][1] + (dy * 0.14) / d] } else { [sx, sy] };
        }
        pts = next;
    }
    pts
}

/// Extends station-throat running-track endpoints outward by 0.65 m to eliminate quantization slits.
pub fn extend_throat_ends(pts: &mut [[f64; 2]], throat: Option<&StationThroatSpec>) {
    let Some(th) = throat else { return };
    if pts.len() < 2 { return; }
    let last = pts.len() - 1;
    for (end_idx, adj_idx) in [(0usize, 1usize), (last, last - 1)] {
        let (p, adj) = (pts[end_idx], pts[adj_idx]);
        let (dx, dy) = (p[0] - adj[0], p[1] - adj[1]);
        let len = len2(dx, dy);
        if len < 1e-4 { continue; }
        let align = (dx / len) * th.axis_ux + (dy / len) * th.axis_uy;
        if align.abs() < 0.96 { continue; }
        let (rx, ry) = (p[0] - th.hub[0], p[1] - th.hub[1]);
        let along = rx * th.axis_ux + ry * th.axis_uy;
        let across = (-rx * th.axis_uy + ry * th.axis_ux).abs();
        if across > 3.8 { continue; }
        if th.throat_a > 0.0 && align > 0.0 && (along - th.throat_a).abs() <= 1.2 {
            pts[end_idx] = [p[0] + th.axis_ux * THROAT_EXTEND_M, p[1] + th.axis_uy * THROAT_EXTEND_M];
        } else if th.throat_b > 0.0 && align < 0.0 && (along + th.throat_b).abs() <= 1.2 {
            pts[end_idx] = [p[0] - th.axis_ux * THROAT_EXTEND_M, p[1] - th.axis_uy * THROAT_EXTEND_M];
        }
    }
}

struct TrackProj {
    dist: f64,
    signed_lat: f64,
    pt: [f64; 2],
    tx: f64,
    ty: f64,
}

fn signed_proj_on_track(px: f64, py: f64, t: &IndexedTrack) -> TrackProj {
    let (mut best_d2, mut best_lat, mut best_pt, mut best_tx, mut best_ty) = (f64::INFINITY, 0.0, t.pts[0], 1.0, 0.0);
    for win in t.pts.windows(2) {
        let (a, b) = (win[0], win[1]);
        let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
        let l2 = dx * dx + dy * dy;
        if l2 < 1e-10 { continue; }
        let u = (((px - a[0]) * dx + (py - a[1]) * dy) / l2).clamp(0.0, 1.0);
        let (qx, qy) = (a[0] + dx * u, a[1] + dy * u);
        let (ex, ey) = (px - qx, py - qy);
        let d2 = ex * ex + ey * ey;
        if d2 < best_d2 {
            best_d2 = d2;
            let l = l2.sqrt();
            (best_tx, best_ty) = (dx / l, dy / l);
            best_lat = ex * -best_ty + ey * best_tx;
            best_pt = [qx, qy];
        }
    }
    TrackProj { dist: best_d2.sqrt(), signed_lat: best_lat, pt: best_pt, tx: best_tx, ty: best_ty }
}

fn push_frog_check_rails(
    check_rails: &mut Vec<[[f64; 2]; 2]>,
    h: &IndexedTrack,
    a: [f64; 2],
    b: [f64; 2],
    d0: f64,
    d1: f64,
) {
    let frac = d0.abs() / (d0 - d1).abs().max(1e-6);
    let (fx, fy) = (a[0] + (b[0] - a[0]) * frac, a[1] + (b[1] - a[1]) * frac);
    let fp = signed_proj_on_track(fx, fy, h);
    let side = if fp.signed_lat >= 0.0 { 1.0 } else { -1.0 };
    let (h_nx, h_ny) = (-fp.ty, fp.tx);
    let (chx, chy) = (fp.pt[0] - side * CHECK_RAIL_OFFSET_M * h_nx, fp.pt[1] - side * CHECK_RAIL_OFFSET_M * h_ny);
    check_rails.push([
        [chx - fp.tx * CHECK_RAIL_HALF_LEN_M, chy - fp.ty * CHECK_RAIL_HALF_LEN_M],
        [chx + fp.tx * CHECK_RAIL_HALF_LEN_M, chy + fp.ty * CHECK_RAIL_HALF_LEN_M],
    ]);
    let j_len = len2(b[0] - a[0], b[1] - a[1]).max(1e-6);
    let (j_tx, j_ty) = ((b[0] - a[0]) / j_len, (b[1] - a[1]) / j_len);
    let (j_nx, j_ny) = (-j_ty, j_tx);
    let to_outer = if (fx - fp.pt[0]) * j_nx + (fy - fp.pt[1]) * j_ny >= 0.0 { 1.0 } else { -1.0 };
    let (cjx, cjy) = (fx + to_outer * CHECK_RAIL_OFFSET_M * j_nx, fy + to_outer * CHECK_RAIL_OFFSET_M * j_ny);
    check_rails.push([
        [cjx - j_tx * CHECK_RAIL_HALF_LEN_M, cjy - j_ty * CHECK_RAIL_HALF_LEN_M],
        [cjx + j_tx * CHECK_RAIL_HALF_LEN_M, cjy + j_ty * CHECK_RAIL_HALF_LEN_M],
    ]);
}

fn subdivide_near_tracks(tj: &IndexedTrack, higher_near: &[&IndexedTrack]) -> (Vec<[f64; 2]>, Vec<f64>) {
    let (mut sub_pts, mut sub_s) = (vec![tj.pts[0]], vec![0.0]);
    for si in 0..tj.pts.len() - 1 {
        let (a, b) = (tj.pts[si], tj.pts[si + 1]);
        let seg_len = tj.cum[si + 1] - tj.cum[si];
        let sb = [a[0].min(b[0]), a[1].min(b[1]), a[0].max(b[0]), a[1].max(b[1])];
        let near = higher_near.iter().any(|h| boxes_near(h.bbox, sb, OVERLAP_DIST_M + 0.5));
        let steps = if near { (seg_len / 1.25).ceil().max(1.0) as usize } else { 1 };
        for k in 1..=steps {
            let u = k as f64 / steps as f64;
            sub_pts.push([a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u]);
            sub_s.push(tj.cum[si] + seg_len * u);
        }
    }
    (sub_pts, sub_s)
}

fn flush_overlap_run(
    ov: Option<bool>,
    pts: &mut Vec<[f64; 2]>,
    start_s: f64,
    clear: &mut Vec<TrackPieceWithDist>,
    overlap: &mut Vec<TrackPieceWithDist>,
    ivs: &mut Vec<[f64; 2]>,
) {
    if let Some(is_ov) = ov {
        if pts.len() >= 2 {
            let taken = std::mem::take(pts);
            if is_ov {
                let len = *cum_arc(&taken).last().unwrap_or(&0.0);
                ivs.push([start_s, start_s + len]);
                overlap.push(TrackPieceWithDist { pts: taken, start_dist_m: start_s });
            } else {
                clear.push(TrackPieceWithDist { pts: taken, start_dist_m: start_s });
            }
        }
    }
    pts.clear();
}

fn split_track_by_overlap(
    tj: &IndexedTrack,
    higher_near: &[&IndexedTrack],
    overlap_intervals: &mut Vec<[f64; 2]>,
    check_rails: &mut Vec<[[f64; 2]; 2]>,
) -> (Vec<TrackPieceWithDist>, Vec<TrackPieceWithDist>) {
    let (sub_pts, sub_s) = subdivide_near_tracks(tj, higher_near);
    let (mut clear_runs, mut overlap_runs) = (Vec::new(), Vec::new());
    let (mut cur_ov, mut cur_pts, mut cur_start): (Option<bool>, Vec<[f64; 2]>, f64) = (None, Vec::new(), 0.0);
    let mut prev_lat: Vec<f64> = higher_near.iter().map(|h| signed_proj_on_track(sub_pts[0][0], sub_pts[0][1], h).signed_lat).collect();

    for si in 0..sub_pts.len() - 1 {
        let (a, b) = (sub_pts[si], sub_pts[si + 1]);
        let (mx, my) = (0.5 * (a[0] + b[0]), 0.5 * (a[1] + b[1]));
        let mut min_dist = f64::INFINITY;
        for (hi, h) in higher_near.iter().enumerate() {
            let p_end = signed_proj_on_track(b[0], b[1], h);
            let p_mid = signed_proj_on_track(mx, my, h);
            if p_mid.dist < min_dist { min_dist = p_mid.dist; }
            let d0 = prev_lat[hi].abs() - SHADER_GAUGE_M;
            let d1 = p_end.signed_lat.abs() - SHADER_GAUGE_M;
            if (d0 <= 0.0 && d1 > 0.0) || (d0 >= 0.0 && d1 < 0.0) {
                push_frog_check_rails(check_rails, h, a, b, d0, d1);
            }
            prev_lat[hi] = p_end.signed_lat;
        }
        let ov = min_dist < OVERLAP_DIST_M;
        if cur_ov.is_some_and(|c| c != ov) {
            flush_overlap_run(cur_ov, &mut cur_pts, cur_start, &mut clear_runs, &mut overlap_runs, overlap_intervals);
        }
        if cur_pts.is_empty() {
            cur_ov = Some(ov);
            cur_start = sub_s[si];
            cur_pts.push(a);
            cur_pts.push(b);
        } else {
            cur_pts.push(b);
        }
    }
    flush_overlap_run(cur_ov, &mut cur_pts, cur_start, &mut clear_runs, &mut overlap_runs, overlap_intervals);
    (clear_runs, overlap_runs)
}

/// Compiles raw station tracks into clear/overlap runs, unified 1.62 m switch timbers, and frog check rails.
pub fn compile_station_trackwork(raw: &[RawStationTrack], throat: Option<&StationThroatSpec>) -> CompiledStationTrackwork {
    let mut indexed = Vec::with_capacity(raw.len());
    for rt in raw {
        if rt.pts.len() < 2 { continue; }
        let mut pts = smooth_quantized_curve(&rt.pts);
        extend_throat_ends(&mut pts, throat);
        let cum = cum_arc(&pts);
        let arc_len = *cum.last().unwrap_or(&0.0);
        if arc_len < 0.25 { continue; }
        let chord = len2(pts[pts.len() - 1][0] - pts[0][0], pts[pts.len() - 1][1] - pts[0][1]);
        let bbox = compute_bbox(&pts);
        indexed.push(IndexedTrack {
            id: rt.id, freight: rt.freight, width_meters: rt.width_meters, min_zoom: rt.min_zoom,
            pts, cum, bbox, is_straight: chord / arc_len >= 0.9995, arc_len,
        });
    }
    indexed.sort_by(|a, b| {
        b.is_straight.cmp(&a.is_straight).then_with(|| b.arc_len.total_cmp(&a.arc_len)).then_with(|| a.id.cmp(&b.id))
    });
    let mut tracks = Vec::with_capacity(indexed.len());
    let mut overlap_ivs: Vec<Vec<[f64; 2]>> = vec![Vec::new(); indexed.len()];
    let mut check_rails = Vec::new();
    for j in 0..indexed.len() {
        let tj = &indexed[j];
        let higher_near: Vec<&IndexedTrack> = indexed[..j]
            .iter()
            .filter(|ti| boxes_near(ti.bbox, tj.bbox, OVERLAP_DIST_M + 0.5))
            .collect();
        let (clear_runs, overlap_runs) = if higher_near.is_empty() {
            (vec![TrackPieceWithDist { pts: tj.pts.clone(), start_dist_m: 0.0 }], Vec::new())
        } else {
            split_track_by_overlap(tj, &higher_near, &mut overlap_ivs[j], &mut check_rails)
        };
        tracks.push(CompiledTrackEntry {
            id: tj.id, freight: tj.freight, width_meters: tj.width_meters, min_zoom: tj.min_zoom,
            clear_runs, overlap_runs,
        });
    }
    let switch_timbers = compile_switch_timbers(&indexed, &overlap_ivs);
    CompiledStationTrackwork { tracks, switch_timbers, check_rails }
}

/// Extracts and compiles all station tracks for `geom` in city-local Y-up meters.
pub fn compile_settlement_trackwork(geom: &RealizedSettlementGeometry) -> CompiledStationTrackwork {
    let mut raw = Vec::new();
    for st in &geom.streets {
        if st.rail_crossing.is_some() || st.rail_bridge.unwrap_or(false) { continue; }
        if !st.freight.unwrap_or(false) && st.tier != CityStreetTier::RailSpur { continue; }
        if st.coords.len() < 4 { continue; }
        let pts: Vec<[f64; 2]> = st.coords[..]
            .as_chunks::<2>().0.iter()
            .map(|c| [c[0] as f64 / CITY_METER_SCALE, c[1] as f64 / CITY_METER_SCALE])
            .collect();
        raw.push(RawStationTrack {
            id: st.id, freight: st.freight.unwrap_or(false), width_meters: st.width_meters, min_zoom: st.min_zoom, pts,
        });
    }
    let throat = geom.transit_hubs.as_ref().and_then(|h| {
        let hub = h.rail_hub_meters?;
        Some(StationThroatSpec {
            hub, axis_ux: h.rail_axis_rad.cos(), axis_uy: h.rail_axis_rad.sin(),
            throat_a: h.rail_throat_ends_m.a, throat_b: h.rail_throat_ends_m.b,
        })
    });
    compile_station_trackwork(&raw, throat.as_ref())
}
