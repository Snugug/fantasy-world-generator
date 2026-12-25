//! Unified 1.62 m switch timber compilation, dead-end buffer-stop detection, and trackwork
//! draw-order / line-kind constants matching `station-switch-timbers.ts` & `station-buffer-stops.ts`.

use super::station_trackwork::{boxes_near, IndexedTrack};
use crate::core::city_geometry::{CityGroundKind, CityStreetTier, RealizedSettlementGeometry, CITY_METER_SCALE};
use crate::math::len2;

pub const LINE_KIND_BUFFER_STOP: f64 = 40.0;
pub const LINE_KIND_SWITCH_RAILS: f64 = 41.0;
pub const LINE_KIND_SWITCH_TIMBER: f64 = 42.0;
pub const LINE_KIND_CHECK_RAIL: f64 = 43.0;
pub const SWITCH_TIMBER_WIDTH_M: f64 = 0.52;
pub const CHECK_RAIL_WIDTH_M: f64 = 0.22;
pub const BUFFER_STOP_WIDTH_M: f64 = 0.90;

const SLEEPER_PITCH_M: f64 = 1.62;
const SLEEPER_HALF_LEN_M: f64 = 1.161;
const TIMBER_EXTEND_MAX_M: f64 = 2.60;
const BUFFER_HALF_SPAN_M: f64 = 1.45;
const CONNECT_TOL_SQ_M: f64 = 1.35 * 1.35;
const THROAT_TOL_SQ_M: f64 = 3.8 * 3.8;

#[derive(Clone, Copy, Debug)]
pub struct BufferStopGeom {
    pub center: [f64; 2],
    pub bar: [[f64; 2]; 2],
}

#[derive(Clone, Copy, Debug)]
pub struct TurntablePit {
    pub cx: f64,
    pub cy: f64,
    pub r: f64,
}

#[inline]
pub fn rail_track_draw_order(kind: f64) -> u8 {
    match kind.round() as i32 {
        35 => 0,
        42 => 2,
        40 | 43 => 3,
        _ => 1,
    }
}

fn sample_track_at(t: &IndexedTrack, s: f64) -> ([f64; 2], f64, f64) {
    let (mut lo, mut hi) = (0usize, t.pts.len().saturating_sub(2));
    while lo < hi {
        let mid = (lo + hi + 1) >> 1;
        if t.cum[mid] <= s { lo = mid; } else { hi = mid - 1; }
    }
    let (a, b) = (t.pts[lo], t.pts[lo + 1]);
    let seg_len = (t.cum[lo + 1] - t.cum[lo]).max(1e-6);
    let u = ((s - t.cum[lo]) / seg_len).clamp(0.0, 1.0);
    let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
    let len = len2(dx, dy).max(1e-6);
    ([a[0] + dx * u, a[1] + dy * u], dx / len, dy / len)
}

fn extend_sleeper_under_tracks(span: &mut [f64; 2], lower_near: &[&IndexedTrack], pt: [f64; 2], tx: f64, ty: f64) -> bool {
    let (nx, ny) = (-ty, tx);
    let mut extended = false;
    for tj in lower_near {
        for win in tj.pts.windows(2) {
            let (a, b) = (win[0], win[1]);
            let ua = (a[0] - pt[0]) * tx + (a[1] - pt[1]) * ty;
            let ub = (b[0] - pt[0]) * tx + (b[1] - pt[1]) * ty;
            if (ua < -0.9 && ub < -0.9) || (ua > 0.9 && ub > 0.9) { continue; }
            let frac = if (ub - ua).abs() > 1e-6 { (-ua / (ub - ua)).clamp(0.0, 1.0) } else { 0.5 };
            let (qx, qy) = (a[0] + (b[0] - a[0]) * frac, a[1] + (b[1] - a[1]) * frac);
            if ((qx - pt[0]) * tx + (qy - pt[1]) * ty).abs() > 0.9 { continue; }
            let lat = (qx - pt[0]) * nx + (qy - pt[1]) * ny;
            if lat.abs() < TIMBER_EXTEND_MAX_M {
                span[0] = span[0].min(lat - SLEEPER_HALF_LEN_M);
                span[1] = span[1].max(lat + SLEEPER_HALF_LEN_M);
                extended = true;
            }
        }
    }
    extended
}

pub(super) fn compile_switch_timbers(indexed: &[IndexedTrack], overlap_ivs: &[Vec<[f64; 2]>]) -> Vec<[[f64; 2]; 2]> {
    let mut timbers = Vec::new();
    for (i, ti) in indexed.iter().enumerate() {
        let lower_near: Vec<&IndexedTrack> = indexed[i + 1..]
            .iter()
            .filter(|tj| boxes_near(ti.bbox, tj.bbox, TIMBER_EXTEND_MAX_M + 1.0))
            .collect();
        if lower_near.is_empty() { continue; }
        let mut s = SLEEPER_PITCH_M * 0.5;
        while s < ti.arc_len {
            if !overlap_ivs[i].iter().any(|&[a, b]| s >= a && s <= b) {
                let (pt, tx, ty) = sample_track_at(ti, s);
                let (nx, ny) = (-ty, tx);
                let mut span = [-SLEEPER_HALF_LEN_M, SLEEPER_HALF_LEN_M];
                if extend_sleeper_under_tracks(&mut span, &lower_near, pt, tx, ty)
                    && span[1] - span[0] > SLEEPER_HALF_LEN_M * 2.0 + 0.08
                {
                    timbers.push([
                        [pt[0] + nx * span[0], pt[1] + ny * span[0]],
                        [pt[0] + nx * span[1], pt[1] + ny * span[1]],
                    ]);
                }
            }
            s += SLEEPER_PITCH_M;
        }
    }
    timbers
}

fn point_to_seg_dist_sq(px: f64, py: f64, a: [f64; 2], b: [f64; 2]) -> f64 {
    let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
    let l2 = dx * dx + dy * dy;
    let t = if l2 > 1e-9 { (((px - a[0]) * dx + (py - a[1]) * dy) / l2).clamp(0.0, 1.0) } else { 0.0 };
    let (qx, qy) = (a[0] + dx * t, a[1] + dy * t);
    (px - qx).powi(2) + (py - qy).powi(2)
}

/// Detects every genuine dead-end railway terminal and returns perpendicular 2.9 m buffer-stop bars.
pub fn detect_station_buffer_stops(
    tracks: &[Vec<[f64; 2]>],
    throat_anchors: &[[f64; 2]],
    turntable_pits: &[TurntablePit],
) -> Vec<BufferStopGeom> {
    let mut stops = Vec::new();
    for (ti, pts) in tracks.iter().enumerate() {
        if pts.len() < 2 { continue; }
        let endpoints = [(pts[0], pts[1]), (pts[pts.len() - 1], pts[pts.len() - 2])];
        for (pt, adj) in endpoints {
            if throat_anchors.iter().any(|&a| (pt[0] - a[0]).powi(2) + (pt[1] - a[1]).powi(2) <= THROAT_TOL_SQ_M) {
                continue;
            }
            if turntable_pits.iter().any(|pit| len2(pt[0] - pit.cx, pt[1] - pit.cy) <= pit.r + 2.0) { continue; }
            let connected = tracks.iter().enumerate().any(|(oi, other)| {
                oi != ti && other.windows(2).any(|w| point_to_seg_dist_sq(pt[0], pt[1], w[0], w[1]) <= CONNECT_TOL_SQ_M)
            });
            if connected { continue; }
            let (dx, dy) = (pt[0] - adj[0], pt[1] - adj[1]);
            let len = len2(dx, dy);
            if len < 1e-4 { continue; }
            let (nx, ny) = (-dy / len, dx / len);
            stops.push(BufferStopGeom {
                center: pt,
                bar: [
                    [pt[0] - nx * BUFFER_HALF_SPAN_M, pt[1] - ny * BUFFER_HALF_SPAN_M],
                    [pt[0] + nx * BUFFER_HALF_SPAN_M, pt[1] + ny * BUFFER_HALF_SPAN_M],
                ],
            });
        }
    }
    stops
}

/// Computes dead-end buffer stops in city-local Y-up meters for `geom`.
pub fn detect_settlement_buffer_stops(geom: &RealizedSettlementGeometry) -> Vec<BufferStopGeom> {
    let mut tracks = Vec::new();
    for st in &geom.streets {
        if st.rail_crossing.is_some() || st.rail_bridge.unwrap_or(false) { continue; }
        if !st.freight.unwrap_or(false) && st.tier != CityStreetTier::RailSpur { continue; }
        if st.coords.len() < 4 { continue; }
        let pts: Vec<[f64; 2]> = st.coords[..]
            .as_chunks::<2>().0.iter()
            .map(|c| [c[0] as f64 / CITY_METER_SCALE, c[1] as f64 / CITY_METER_SCALE])
            .collect();
        if pts.len() >= 2 { tracks.push(pts); }
    }
    if tracks.is_empty() { return Vec::new(); }

    let mut throat_anchors = Vec::new();
    if let Some(ref hubs) = geom.transit_hubs {
        if let Some([hx, hy]) = hubs.rail_hub_meters {
            let (ux, uy) = (hubs.rail_axis_rad.cos(), hubs.rail_axis_rad.sin());
            if hubs.rail_throat_ends_m.a > 0.0 {
                throat_anchors.push([hx + ux * hubs.rail_throat_ends_m.a, hy + uy * hubs.rail_throat_ends_m.a]);
            }
            if hubs.rail_throat_ends_m.b > 0.0 {
                throat_anchors.push([hx - ux * hubs.rail_throat_ends_m.b, hy - uy * hubs.rail_throat_ends_m.b]);
            }
        }
    }
    let mut pits = Vec::new();
    for g in &geom.ground_areas {
        if g.kind != CityGroundKind::Platform || g.ring.len() < 24 { continue; }
        let n = g.ring.len() >> 1;
        let (mut sx, mut sy) = (0.0, 0.0);
        for c in g.ring[..].as_chunks::<2>().0 {
            sx += c[0] as f64 / CITY_METER_SCALE;
            sy += c[1] as f64 / CITY_METER_SCALE;
        }
        let (cx, cy) = (sx / n as f64, sy / n as f64);
        let mut max_r = 0.0_f64;
        for c in g.ring[..].as_chunks::<2>().0 {
            max_r = max_r.max(len2(c[0] as f64 / CITY_METER_SCALE - cx, c[1] as f64 / CITY_METER_SCALE - cy));
        }
        if (6.0..=24.0).contains(&max_r) { pits.push(TurntablePit { cx, cy, r: max_r }); }
    }
    detect_station_buffer_stops(&tracks, &throat_anchors, &pits)
}
