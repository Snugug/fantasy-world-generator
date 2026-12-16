//! Wet-neighborhood subdivision, coastal/lake water graze deflection, and same-bank meander
//! hop collapse helpers for macro rail sanitization (`rail_river_bridges.rs`).

use super::rail_bridge_spans::seg_has_any_water;
use crate::core::WorldState;
use crate::core::geo::haversine_meters;
use crate::gen::polities::rendered_dry_land_index::RenderedDryLandIndex;
use crate::gen::road_graph::lake_dry_index::LakePolygonIndex;
use crate::gen::road_graph::river_bridge_probes::deflect_out_of_water;
use crate::gen::road_graph::river_crossing_index::RiverCrossingIndex;
use crate::gen::spline::Point2D;

pub(super) const DEG_TO_RAD: f64 = std::f64::consts::PI / 180.0;
pub(super) const RAIL_MIN_BRIDGE_W_M: f64 = 10.0;

pub(super) fn push_pt_tun(pts: &mut Vec<Point2D>, seg_tun: &mut Vec<bool>, pt: Point2D, tun: bool) {
    let p = [(pt[0] as f32 as f64), (pt[1] as f32 as f64)];
    if let Some(&last) = pts.last() {
        if (last[0] - p[0]).abs() < 1e-6 && (last[1] - p[1]).abs() < 1e-6 {
            return;
        }
        seg_tun.push(tun);
    }
    pts.push(p);
}

/// Projects a point sitting in ocean/lake water onto the nearest dry land outside lakes & rivers.
fn project_out_of_ocean_or_lake(
    idx: &RiverCrossingIndex,
    dry_idx: &RenderedDryLandIndex,
    lake_idx: &LakePolygonIndex,
    p: Point2D,
    prev: Point2D,
    next: Point2D,
    m_per_deg: f64,
) -> Option<Point2D> {
    let cos_lat = libm::cos(p[1] * DEG_TO_RAD).max(0.15);
    let m_lon = m_per_deg * cos_lat;
    let dx = (next[0] - prev[0]) * m_lon;
    let dy = (next[1] - prev[1]) * m_per_deg;
    let dl = dx.hypot(dy).max(1e-6);
    let nx = -dy / dl;
    let ny = dx / dl;
    let is_ok = |cand: Point2D, rv_margin: f64| -> bool {
        dry_idx.is_dry_land(cand[0], cand[1])
            && (!lake_idx.bbox_hits_any_lake(cand, cand) || !lake_idx.point_in_any_lake(cand[0], cand[1]))
            && (!idx.seg_bbox_hits_hydro(cand, cand, rv_margin, RAIL_MIN_BRIDGE_W_M)
                || idx.query_river_water(cand[0], cand[1], rv_margin, RAIL_MIN_BRIDGE_W_M).is_none())
    };
    for &rv_m in &[12.0, 2.0] {
        for step in 1..=64 {
            let d = step as f64 * 22.0;
            for sgn in [1.0, -1.0] {
                let cand = [((p[0] + (nx * d * sgn) / m_lon) as f32 as f64), ((p[1] + (ny * d * sgn) / m_per_deg) as f32 as f64)];
                if is_ok(cand, rv_m) {
                    return Some(cand);
                }
            }
        }
        for step in 1..=36 {
            let rad = step as f64 * 40.0;
            for k in 0..12 {
                let a = (k as f64) * std::f64::consts::TAU / 12.0;
                let cand = [((p[0] + (a.cos() * rad) / m_lon) as f32 as f64), ((p[1] + (a.sin() * rad) / m_per_deg) as f32 as f64)];
                if is_ok(cand, rv_m) {
                    return Some(cand);
                }
            }
        }
    }
    None
}

pub(super) fn subdivide_wet_neighborhoods(
    pts: &[Point2D],
    seg_tun: &[bool],
    idx: &RiverCrossingIndex,
    dry_idx: &RenderedDryLandIndex,
    lake_idx: &LakePolygonIndex,
    r: f64,
) -> (Vec<Point2D>, Vec<bool>) {
    let mut out_pts: Vec<Point2D> = Vec::with_capacity(pts.len() + 32);
    let mut out_tun: Vec<bool> = Vec::with_capacity(seg_tun.len() + 32);
    push_pt_tun(&mut out_pts, &mut out_tun, pts[0], false);
    for k in 0..seg_tun.len() {
        let (a, b, tun) = (pts[k], pts[k + 1], seg_tun[k]);
        if tun {
            push_pt_tun(&mut out_pts, &mut out_tun, b, true);
            continue;
        }
        let has_hydro = idx.seg_bbox_hits_hydro(a, b, 0.0, RAIL_MIN_BRIDGE_W_M);
        let may_water = dry_idx.bbox_may_have_water(a, b);
        if !has_hydro && !may_water {
            push_pt_tun(&mut out_pts, &mut out_tun, b, false);
            continue;
        }
        let len_m = haversine_meters(a[0], a[1], b[0], b[1], r);
        if len_m <= 48.0 {
            push_pt_tun(&mut out_pts, &mut out_tun, b, false);
            continue;
        }
        let has_lake = may_water && lake_idx.bbox_hits_any_lake(a, b);
        let step_m = if has_hydro { 12.0 } else { 24.0 };
        let probes = ((len_m / step_m).ceil() as usize).clamp(4, if has_hydro { 256 } else { 128 });
        let mut first_w: Option<usize> = None;
        let mut last_w: Option<usize> = None;
        for s in 1..probes {
            let t = s as f64 / probes as f64;
            let px = a[0] + (b[0] - a[0]) * t;
            let py = a[1] + (b[1] - a[1]) * t;
            if (has_hydro && idx.query_river_water(px, py, 0.0, RAIL_MIN_BRIDGE_W_M).is_some())
                || (may_water && !dry_idx.is_dry_land(px, py))
                || (has_lake && lake_idx.point_in_any_lake(px, py))
            {
                first_w.get_or_insert(s);
                last_w = Some(s);
            }
        }
        if let (Some(fw), Some(lw)) = (first_w, last_w) {
            let pad_t = (140.0 / len_m).min(0.45);
            let t_lo = (fw as f64 / probes as f64 - pad_t).clamp(0.0, 1.0);
            let t_hi = (lw as f64 / probes as f64 + pad_t).clamp(0.0, 1.0);
            let sub_len = (t_hi - t_lo) * len_m;
            let sub_steps = ((sub_len / 32.0).ceil() as usize).clamp(2, 96);
            if t_lo > 0.02 {
                push_pt_tun(&mut out_pts, &mut out_tun, [a[0] + (b[0] - a[0]) * t_lo, a[1] + (b[1] - a[1]) * t_lo], false);
            }
            for s in 1..sub_steps {
                let t = t_lo + (t_hi - t_lo) * (s as f64 / sub_steps as f64);
                push_pt_tun(&mut out_pts, &mut out_tun, [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], false);
            }
            if t_hi < 0.98 {
                push_pt_tun(&mut out_pts, &mut out_tun, [a[0] + (b[0] - a[0]) * t_hi, a[1] + (b[1] - a[1]) * t_hi], false);
            }
        }
        push_pt_tun(&mut out_pts, &mut out_tun, b, false);
    }
    (out_pts, out_tun)
}

pub(super) fn deflect_ocean_and_lake_grazes(
    idx: &RiverCrossingIndex,
    dry_idx: &RenderedDryLandIndex,
    lake_idx: &LakePolygonIndex,
    mut pts: Vec<Point2D>,
    mut seg_tun: Vec<bool>,
    r: f64,
    m_per_deg: f64,
) -> (Vec<Point2D>, Vec<bool>) {
    let is_ocean_or_lake = |x: f64, y: f64| -> bool {
        let p = [x, y];
        (lake_idx.bbox_hits_any_lake(p, p) && lake_idx.point_in_any_lake(x, y))
            || (!dry_idx.is_dry_land(x, y)
                && (!idx.bbox_has_hydro(p, p, 14.0)
                    || idx.query_river_water(x, y, 14.0, RAIL_MIN_BRIDGE_W_M).is_none()))
    };
    // 1. Deflect any interior vertex sitting in ocean or lake water onto dry land.
    let mut moved_mask = vec![false; pts.len()];
    for i in 1..pts.len().saturating_sub(1) {
        if seg_tun[i - 1] || seg_tun[i] {
            continue;
        }
        if is_ocean_or_lake(pts[i][0], pts[i][1]) {
            if let Some(moved) = project_out_of_ocean_or_lake(idx, dry_idx, lake_idx, pts[i], pts[i - 1], pts[i + 1], m_per_deg) {
                pts[i] = moved;
                moved_mask[i] = true;
            }
        }
    }
    if moved_mask.iter().any(|&m| m) {
        for _ in 0..3 {
            let prev = pts.to_vec();
            for i in 1..pts.len() - 1 {
                if !moved_mask[i] || seg_tun[i - 1] || seg_tun[i] {
                    continue;
                }
                let cand = [
                    ((prev[i - 1][0] * 0.25 + prev[i][0] * 0.5 + prev[i + 1][0] * 0.25) as f32 as f64),
                    ((prev[i - 1][1] * 0.25 + prev[i][1] * 0.5 + prev[i + 1][1] * 0.25) as f32 as f64),
                ];
                if dry_idx.is_dry_land(cand[0], cand[1])
                    && !lake_idx.point_in_any_lake(cand[0], cand[1])
                    && idx.query_river_water(cand[0], cand[1], 8.0, RAIL_MIN_BRIDGE_W_M).is_none()
                {
                    pts[i] = cand;
                }
            }
        }
    }
    // 2. Repair straight chords between dry endpoints that slice across concave coastal coves or lake bays!
    for _pass in 0..5 {
        let mut changed = false;
        let mut out_pts: Vec<Point2D> = Vec::with_capacity(pts.len() + 8);
        let mut out_tun: Vec<bool> = Vec::with_capacity(seg_tun.len() + 8);
        push_pt_tun(&mut out_pts, &mut out_tun, pts[0], false);
        for k in 0..seg_tun.len() {
            let (a, b, tun) = (pts[k], pts[k + 1], seg_tun[k]);
            if tun || !dry_idx.bbox_may_have_water(a, b) {
                push_pt_tun(&mut out_pts, &mut out_tun, b, tun);
                continue;
            }
            let has_lake = lake_idx.bbox_hits_any_lake(a, b);
            let has_hydro = idx.seg_bbox_hits_hydro(a, b, 14.0, RAIL_MIN_BRIDGE_W_M);
            let len_m = haversine_meters(a[0], a[1], b[0], b[1], r);
            if len_m > 10.0 {
                let probes = ((len_m / 12.0).ceil() as usize).clamp(3, 128);
                let mut first_w: Option<usize> = None;
                let mut last_w: Option<usize> = None;
                for s in 1..probes {
                    let t = s as f64 / probes as f64;
                    let px = a[0] + (b[0] - a[0]) * t;
                    let py = a[1] + (b[1] - a[1]) * t;
                    let wet = (has_lake && lake_idx.point_in_any_lake(px, py))
                        || (!dry_idx.is_dry_land(px, py)
                            && (!has_hydro || idx.query_river_water(px, py, 14.0, RAIL_MIN_BRIDGE_W_M).is_none()));
                    if wet {
                        first_w.get_or_insert(s);
                        last_w = Some(s);
                    }
                }
                if let (Some(fw), Some(lw)) = (first_w, last_w) {
                    let tm = ((fw + lw) as f64 * 0.5) / probes as f64;
                    let wm = [a[0] + (b[0] - a[0]) * tm, a[1] + (b[1] - a[1]) * tm];
                    if let Some(wp) = project_out_of_ocean_or_lake(idx, dry_idx, lake_idx, wm, a, b, m_per_deg) {
                        push_pt_tun(&mut out_pts, &mut out_tun, wp, false);
                        changed = true;
                    }
                }
            }
            push_pt_tun(&mut out_pts, &mut out_tun, b, false);
        }
        pts = out_pts;
        seg_tun = out_tun;
        if !changed {
            break;
        }
    }
    (pts, seg_tun)
}

#[allow(clippy::too_many_arguments)]
pub(super) fn collapse_same_bank_meanders(
    state: &WorldState,
    idx: &RiverCrossingIndex,
    dry_idx: &RenderedDryLandIndex,
    lake_idx: &LakePolygonIndex,
    mut pts: Vec<Point2D>,
    mut seg_tun: Vec<bool>,
    r: f64,
    m_per_deg: f64,
) -> (Vec<Point2D>, Vec<bool>) {
    for _pass in 0..3 {
        let n_seg = seg_tun.len();
        if n_seg < 3 {
            break;
        }
        let seg_wet: Vec<bool> = (0..n_seg)
            .map(|k| !seg_tun[k] && idx.seg_bbox_hits_hydro(pts[k], pts[k + 1], 0.0, RAIL_MIN_BRIDGE_W_M) && seg_has_any_water(idx, dry_idx, lake_idx, pts[k], pts[k + 1], r))
            .collect();
        let mut runs: Vec<(usize, usize)> = Vec::new();
        let mut k = 0usize;
        while k < n_seg {
            if !seg_wet[k] {
                k += 1;
                continue;
            }
            let s = k;
            while k + 1 < n_seg && seg_wet[k + 1] {
                k += 1;
            }
            runs.push((s, k + 1));
            k += 1;
        }
        if runs.len() < 2 {
            break;
        }
        let mut rep: Option<(usize, usize, Vec<Point2D>)> = None;
        for ri in 0..runs.len() - 1 {
            let (s0, e0) = runs[ri];
            let (s1, e1) = runs[ri + 1];
            if (s0..e1).any(|x| seg_tun[x]) {
                continue;
            }
            let mut gap_m = 0.0;
            for g in e0..s1 {
                gap_m += haversine_meters(pts[g][0], pts[g][1], pts[g + 1][0], pts[g + 1][1], r);
            }
            if gap_m > 650.0 {
                continue;
            }
            let (p0, p1) = (pts[s0], pts[e1]);
            if haversine_meters(p0[0], p0[1], p1[0], p1[1], r) > 1200.0 || lake_idx.segment_crosses_any_lake(p0, p1) {
                continue;
            }
            if !seg_has_any_water(idx, dry_idx, lake_idx, p0, p1, r) {
                rep = Some((s0, e1, vec![p0, p1]));
                break;
            }
            let mid = [(p0[0] + p1[0]) * 0.5, (p0[1] + p1[1]) * 0.5];
            if let Some(h) = idx.query_river_water(mid[0], mid[1], 160.0, RAIL_MIN_BRIDGE_W_M) {
                let cos_lat = libm::cos(h.axis_pt[1] * DEG_TO_RAD).max(0.15);
                let m_lon = m_per_deg * cos_lat;
                let (nx, ny) = (-h.tangent[1], h.tangent[0]);
                let sa = (p0[0] - h.axis_pt[0]) * m_lon * nx + (p0[1] - h.axis_pt[1]) * m_per_deg * ny;
                let sb = (p1[0] - h.axis_pt[0]) * m_lon * nx + (p1[1] - h.axis_pt[1]) * m_per_deg * ny;
                if sa * sb > 0.0 {
                    if let Some(wp) = deflect_out_of_water(state, idx, mid, h.axis_pt, h.tangent, h.width_m, p0, m_per_deg, false) {
                        if !seg_has_any_water(idx, dry_idx, lake_idx, p0, wp, r)
                            && !seg_has_any_water(idx, dry_idx, lake_idx, wp, p1, r)
                        {
                            rep = Some((s0, e1, vec![p0, wp, p1]));
                            break;
                        }
                    }
                }
            }
        }
        let Some((s_idx, e_idx, patch)) = rep else { break };
        let mut next_pts = Vec::with_capacity(pts.len());
        let mut next_tun = Vec::with_capacity(seg_tun.len());
        for i in 0..=s_idx {
            push_pt_tun(&mut next_pts, &mut next_tun, pts[i], if i > 0 { seg_tun[i - 1] } else { false });
        }
        for &p in patch.iter().skip(1) {
            push_pt_tun(&mut next_pts, &mut next_tun, p, false);
        }
        for i in (e_idx + 1)..pts.len() {
            push_pt_tun(&mut next_pts, &mut next_tun, pts[i], seg_tun[i - 1]);
        }
        pts = next_pts;
        seg_tun = next_tun;
    }
    (pts, seg_tun)
}
