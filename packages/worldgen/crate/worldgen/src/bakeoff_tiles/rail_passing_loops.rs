//! Open-line passing loops (single track) and paired intermediate refuges (double track)
//! with C1 cosine S-curve turnouts matching `packages/tiles/src/world-geojson/rail-passing-loops.ts`.

use super::macro_prep::PreprojectedMacroLine;
use crate::core::geo::lon_lat_to_mercator_normalized;
use crate::core::rail_stations::{
    holding_point_stand_m, RailStretchCapacity, HOLDING_POINT_TURNOUT_M, VICTORIAN_RAIL_PARAMS,
};
use crate::core::{Route, RouteMedium, WorldState};
use crate::math::len2;
use rustc_hash::FxHashMap;

pub const PASSING_LOOP_SCALAR_B: f32 = -2.0;
const TURNOUT_SAMPLES_PER_END: usize = 8;

struct LineSample {
    lon: f64,
    lat: f64,
    nx: f64,
    ny: f64,
    m_per_deg_lon: f64,
    blocked: bool,
}

struct MeasuredLine {
    pts: Vec<[f64; 2]>,
    cum_m: Vec<f64>,
    total_m: f64,
    blocked_seg: Vec<u8>,
    m_per_deg_lat: f64,
}

fn measure_line(r: &Route, pts: Vec<[f64; 2]>, m_per_deg_lat: f64) -> MeasuredLine {
    let n = pts.len();
    let mut cum_m = vec![0.0; n];
    for i in 1..n {
        let (a, b) = (pts[i - 1], pts[i]);
        let mid_lat = (a[1] + b[1]) * 0.5 * std::f64::consts::PI / 180.0;
        let m_lon = (m_per_deg_lat * mid_lat.cos()).max(1e-3);
        cum_m[i] = cum_m[i - 1] + len2((b[0] - a[0]) * m_lon, (b[1] - a[1]) * m_per_deg_lat);
    }
    let mut blocked_seg = vec![0u8; n];
    for spans in [r.tunnel_spans.as_deref(), r.bridge_spans.as_deref(), r.shared_spans.as_deref()] {
        for &[a, b] in spans.unwrap_or(&[]) {
            let lo = (a.min(b) as usize).min(n.saturating_sub(1));
            let hi = (a.max(b) as usize).min(n.saturating_sub(1));
            for slot in &mut blocked_seg[lo..hi] {
                *slot = 1;
            }
        }
    }
    let total_m = cum_m[n - 1];
    MeasuredLine { pts, cum_m, total_m, blocked_seg, m_per_deg_lat }
}

fn span_has_blocked_seg(line: &MeasuredLine, s_start: f64, s_end: f64) -> bool {
    for i in 0..line.pts.len().saturating_sub(1) {
        if line.blocked_seg[i] == 1 && line.cum_m[i + 1] > s_start && line.cum_m[i] < s_end {
            return true;
        }
    }
    false
}

fn sample_at(line: &MeasuredLine, s_m: f64) -> LineSample {
    let s = s_m.clamp(0.0, line.total_m);
    let (mut lo, mut hi) = (0usize, line.pts.len().saturating_sub(2));
    while lo < hi {
        let mid = (lo + hi + 1) >> 1;
        if line.cum_m[mid] <= s { lo = mid; } else { hi = mid - 1; }
    }
    let seg_len = (line.cum_m[lo + 1] - line.cum_m[lo]).max(1e-6);
    let t = ((s - line.cum_m[lo]) / seg_len).clamp(0.0, 1.0);
    let (a, b) = (line.pts[lo], line.pts[lo + 1]);
    let lon = a[0] + (b[0] - a[0]) * t;
    let lat = a[1] + (b[1] - a[1]) * t;
    let m_per_deg_lon = (line.m_per_deg_lat * (lat * std::f64::consts::PI / 180.0).cos()).max(1e-3);
    let dx_m = (b[0] - a[0]) * m_per_deg_lon;
    let dy_m = (b[1] - a[1]) * line.m_per_deg_lat;
    let len_m = len2(dx_m, dy_m).max(1e-6);
    LineSample {
        lon,
        lat,
        nx: -dy_m / len_m,
        ny: dx_m / len_m,
        m_per_deg_lon,
        blocked: line.blocked_seg[lo] == 1,
    }
}

fn span_samples(total_span: f64, div_m: f64) -> Vec<f64> {
    let mut vals = Vec::with_capacity(TURNOUT_SAMPLES_PER_END * 2 + 16);
    for k in 0..=TURNOUT_SAMPLES_PER_END {
        vals.push((div_m * k as f64) / TURNOUT_SAMPLES_PER_END as f64);
    }
    let mid_steps = ((total_span - 2.0 * div_m) / 45.0).ceil().max(3.0) as usize;
    for k in 1..mid_steps {
        vals.push(div_m + ((total_span - 2.0 * div_m) * k as f64) / mid_steps as f64);
    }
    for k in 0..=TURNOUT_SAMPLES_PER_END {
        vals.push(total_span - div_m + (div_m * k as f64) / TURNOUT_SAMPLES_PER_END as f64);
    }
    vals.sort_by(|a, b| a.total_cmp(b));
    vals.dedup_by(|a, b| (*a - *b).abs() <= 1e-9);
    vals
}

fn loop_coords(
    evaluated: &[(f64, LineSample)],
    total_span: f64,
    div_m: f64,
    base_off: f64,
    lat_off: f64,
    m_per_deg_lat: f64,
) -> Vec<[f64; 2]> {
    evaluated
        .iter()
        .map(|(u, p)| {
            let blend = if *u < div_m {
                0.5 * (1.0 - (std::f64::consts::PI * *u / div_m).cos())
            } else if *u > total_span - div_m {
                0.5 * (1.0 - (std::f64::consts::PI * (total_span - *u) / div_m).cos())
            } else {
                1.0
            };
            let off_m = base_off + lat_off * blend;
            [p.lon + (p.nx * off_m) / p.m_per_deg_lon, p.lat + (p.ny * off_m) / m_per_deg_lat]
        })
        .collect()
}

fn stretch_loops(cap: &RailStretchCapacity, line: &MeasuredLine) -> Vec<Vec<[f64; 2]>> {
    let spacing = VICTORIAN_RAIL_PARAMS.track_spacing_m;
    let div_m = HOLDING_POINT_TURNOUT_M;
    let half_span = holding_point_stand_m(cap.single_track, &VICTORIAN_RAIL_PARAMS) * 0.5 + div_m;
    let single_offs = [(0.0, spacing)];
    let double_offs = [(spacing * 0.5, spacing), (-spacing * 0.5, -spacing)];
    let offsets: &[(f64, f64)] = if cap.single_track { &single_offs } else { &double_offs };
    let mut loops = Vec::new();
    for &center_m in &cap.holding_along_m {
        let (s0, s1) = (center_m - half_span, center_m + half_span);
        if span_has_blocked_seg(line, s0, s1) {
            continue;
        }
        let total_span = s1 - s0;
        let evaluated: Vec<(f64, LineSample)> =
            span_samples(total_span, div_m).into_iter().map(|u| (u, sample_at(line, s0 + u))).collect();
        if evaluated.len() < 4 || evaluated.iter().any(|(_, p)| p.blocked) {
            continue;
        }
        for &(base_off, lat_off) in offsets {
            loops.push(loop_coords(&evaluated, total_span, div_m, base_off, lat_off, line.m_per_deg_lat));
        }
    }
    loops
}

fn push_loop_line(
    out: &mut Vec<PreprojectedMacroLine>,
    loop_seq: i32,
    route_id: u32,
    scalar_a: f32,
    single_track: bool,
    pts: &[[f64; 2]],
) {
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
        fid: -(100_000 + loop_seq) as f32,
        cat: 5.0,
        scalar_a,
        scalar_b: PASSING_LOOP_SCALAR_B,
        is_tunnel: false,
        is_single_track: single_track,
        is_passing_loop: true,
        portal_start: false,
        portal_end: false,
        min_nx,
        min_ny,
        max_nx,
        max_ny,
        nx,
        ny,
    });
}

/// Emits open-line passing loops (single track) and paired intermediate refuges (double track).
pub fn append_rail_passing_loops(
    state: &WorldState,
    capacities: &FxHashMap<u32, RailStretchCapacity>,
    out: &mut Vec<PreprojectedMacroLine>,
) {
    let m_per_deg_lat = state.meta.planet_radius_meters * std::f64::consts::PI / 180.0;
    let mut loop_seq = 0i32;
    for r in &state.routes {
        if r.medium != RouteMedium::Rail {
            continue;
        }
        let Some(cap) = capacities.get(&r.id) else { continue };
        if cap.holding_along_m.is_empty() {
            continue;
        }
        let pts: Vec<[f64; 2]> = r.coordinates[..].as_chunks::<2>().0.iter().map(|c| [c[0] as f64, c[1] as f64]).collect();
        if pts.len() < 2 {
            continue;
        }
        let scalar_a = (r.traffic.trade + r.traffic.administrative) as f32;
        let line = measure_line(r, pts, m_per_deg_lat);
        for coords in stretch_loops(cap, &line) {
            loop_seq += 1;
            push_loop_line(out, loop_seq, r.id, scalar_a, cap.single_track, &coords);
        }
    }
}
