//! Geometry probes for land-route river & waterfall sanitation: valley-flank dry deflection,
//! waterfall avoidance, and perpendicular bank-to-bank crossing snapping.

use super::river_crossing_index::{RiverCrossingIndex, RiverWaterHit};
use crate::core::WorldState;
use crate::core::geo::haversine_meters;
use crate::gen::polities::rendered_dry_land_index::{get_rendered_dry_land_index, RenderedDryLandIndex};
use crate::gen::spline::Point2D;
use fmg_js::jsb::Float32Array;

const DEG_TO_RAD: f64 = std::f64::consts::PI / 180.0;
pub const MAX_WORLD_BRIDGE_SPAN_M: f64 = 300.0;

pub struct BridgedLandRoute {
    pub coordinates: Float32Array,
    pub bridge_spans: Vec<[u32; 2]>,
    pub ferry_spans: Vec<[u32; 2]>,
}

/// Moves a river-immersed waypoint onto the dry valley flank on the same side as `ref_dry`
/// (strictly one-sided unless `allow_opposite_side` is true, preventing cross-river ping-pong!).
#[allow(clippy::too_many_arguments)]
pub(crate) fn deflect_out_of_water(
    state: &WorldState,
    idx: &RiverCrossingIndex,
    pt: Point2D,
    axis_pt: Point2D,
    tangent: [f64; 2],
    width_m: f64,
    ref_dry: Point2D,
    m_per_deg: f64,
    allow_opposite_side: bool,
) -> Option<Point2D> {
    let cos_lat = f64::cos(pt[1] * DEG_TO_RAD).max(0.15);
    let m_lon = m_per_deg * cos_lat;
    let nx = -tangent[1];
    let ny = tangent[0];
    let ref_dot = (ref_dry[0] - axis_pt[0]) * m_lon * nx + (ref_dry[1] - axis_pt[1]) * m_per_deg * ny;
    let prefer_side = if ref_dot >= 0.0 { 1.0 } else { -1.0 };

    let max_probe = (width_m * 1.85 + 220.0).clamp(180.0, 1400.0);
    let step = (width_m * 0.14).clamp(14.0, 40.0);
    let steps = (max_probe / step).ceil() as usize;

    let dry_idx = get_rendered_dry_land_index(state);
    let is_valid = |d: f64, margin: f64| -> Option<Point2D> {
        let cand = [((pt[0] + (nx * d) / m_lon) as f32 as f64), ((pt[1] + (ny * d) / m_per_deg) as f32 as f64)];
        if !dry_idx.is_dry_land(cand[0], cand[1]) || idx.near_waterfall(cand[0], cand[1], 25.0) {
            return None;
        }
        if idx.query_river_water(cand[0], cand[1], margin, 8.0).is_none() {
            Some(cand)
        } else {
            None
        }
    };
    let side_list: &[f64] = if allow_opposite_side { &[prefer_side, -prefer_side] } else { &[prefer_side] };
    for &sgn in side_list {
        for &margin in &[20.0, 8.0, 2.0] {
            for k in 1..=steps {
                let d_hi = k as f64 * step * sgn;
                if let Some(mut best_cand) = is_valid(d_hi, margin) {
                    // Binary-refine bank setback between `(k - 1) * step` and `k * step` to eliminate
                    // coarse 20-40 m sawtooth steps along curving riverbanks!
                    let mut lo = (k - 1) as f64 * step;
                    let mut hi = k as f64 * step;
                    for _ in 0..5 {
                        let mid = (lo + hi) * 0.5;
                        if let Some(c) = is_valid(mid * sgn, margin) {
                            best_cand = c;
                            hi = mid;
                        } else {
                            lo = mid;
                        }
                    }
                    return Some(best_cand);
                }
            }
        }
    }
    None
}

pub(crate) fn deflect_around_waterfall(
    state: &WorldState,
    idx: &RiverCrossingIndex,
    pt: Point2D,
    m_per_deg: f64,
) -> Point2D {
    if !idx.near_waterfall(pt[0], pt[1], 0.0) {
        return pt;
    }
    let cos_lat = f64::cos(pt[1] * DEG_TO_RAD).max(0.15);
    let m_lon = m_per_deg * cos_lat;
    let dry_idx = get_rendered_dry_land_index(state);
    for r_m in [420.0, 560.0, 750.0, 1050.0] {
        for k in 0..12 {
            let ang = (k as f64) * std::f64::consts::TAU / 12.0;
            let cand = [
                ((pt[0] + (ang.cos() * r_m) / m_lon) as f32 as f64),
                ((pt[1] + (ang.sin() * r_m) / m_per_deg) as f32 as f64),
            ];
            if dry_idx.is_dry_land(cand[0], cand[1])
                && !idx.near_waterfall(cand[0], cand[1], 20.0)
                && idx.query_river_water(cand[0], cand[1], 15.0, 14.0).is_none()
            {
                return cand;
            }
        }
    }
    pt
}

/// Casts perpendicular bank-to-bank rays from `mid` along the river normal to find exact dry
/// abutments `(b_entry, b_exit)` aligned with the incoming direction `(entry_pt -> exit_pt)`.
#[allow(clippy::too_many_arguments)]
pub(crate) fn snap_perpendicular_crossing(
    state: &WorldState,
    idx: &RiverCrossingIndex,
    entry_pt: Point2D,
    mid: Point2D,
    exit_pt: Point2D,
    tangent: [f64; 2],
    width_m: f64,
    m_per_deg: f64,
) -> Option<(Point2D, Point2D, f64)> {
    let cos_lat = f64::cos(mid[1] * DEG_TO_RAD).max(0.15);
    let m_lon = m_per_deg * cos_lat;
    let nx = -tangent[1];
    let ny = tangent[0];
    let dx = (exit_pt[0] - entry_pt[0]) * m_lon;
    let dy = (exit_pt[1] - entry_pt[1]) * m_per_deg;
    let dir_sgn = if dx * nx + dy * ny >= 0.0 { 1.0 } else { -1.0 };
    let ux = nx * dir_sgn;
    let uy = ny * dir_sgn;

    let max_half = (width_m * 2.5 + 320.0).clamp(120.0, 2200.0);
    let step = (width_m * 0.06).clamp(6.0, 24.0);
    let steps = (max_half / step).ceil() as usize;

    let dry_idx = get_rendered_dry_land_index(state);
    let find_bank = |sign: f64| -> Option<Point2D> {
        for &margin in &[8.0, 2.0, 0.0] {
            for k in 1..=steps {
                let d = k as f64 * step * sign;
                let p = [((mid[0] + (ux * d) / m_lon) as f32 as f64), ((mid[1] + (uy * d) / m_per_deg) as f32 as f64)];
                if dry_idx.is_dry_land(p[0], p[1]) && idx.query_river_water(p[0], p[1], margin, 8.0).is_none() {
                    return Some(p);
                }
            }
        }
        None
    };

    let b0 = find_bank(-1.0)?;
    let b1 = find_bank(1.0)?;
    let span = haversine_meters(b0[0], b0[1], b1[0], b1[1], state.meta.planet_radius_meters);
    if span > (width_m * 2.8 + 180.0).max(320.0) {
        return None;
    }
    Some((b0, b1, span))
}

/// For a long segment `[a, b]` that crosses river water, locates exact dry abutment vertices
/// immediately before entering water (`p_enter`) and immediately after exiting water (`p_exit`)
/// so dry approach land is never bundled into a bridge/ferry span.
pub(crate) fn trim_crossing_to_banks(
    idx: &RiverCrossingIndex,
    dry_idx: &RenderedDryLandIndex,
    a: Point2D,
    b: Point2D,
    len_m: f64,
    min_bridge_w: f64,
) -> Option<(Point2D, Point2D)> {
    let has_hydro = idx.segment_crosses_river(a, b, min_bridge_w);
    let may_water = dry_idx.bbox_may_have_water(a, b);
    if !has_hydro && !may_water {
        return None;
    }
    let step_m = if has_hydro { 12.0 } else { 36.0 };
    let steps = ((len_m / step_m).ceil() as usize).clamp(8, if has_hydro { 256 } else { 64 });
    let dry_stride = if has_hydro { 4 } else { 1 };
    let mut first_wet: Option<usize> = None;
    let mut last_wet: Option<usize> = None;
    for s in 1..steps {
        let t = s as f64 / steps as f64;
        let px = a[0] + (b[0] - a[0]) * t;
        let py = a[1] + (b[1] - a[1]) * t;
        let in_river = has_hydro && idx.query_river_water(px, py, 0.0, min_bridge_w).is_some();
        if in_river || (may_water && (s % dry_stride == 0 || s == 1 || s + 1 == steps) && !dry_idx.is_dry_land(px, py)) {
            if first_wet.is_none() {
                first_wet = Some(s);
            }
            last_wet = Some(s);
        }
    }
    let fw = first_wet?;
    let lw = last_wet?;
    let t0 = (fw.saturating_sub(1)) as f64 / steps as f64;
    let t1 = (lw + 1).min(steps) as f64 / steps as f64;
    if t0 <= 0.04 && t1 >= 0.96 {
        return None;
    }
    let p0 = [((a[0] + (b[0] - a[0]) * t0) as f32 as f64), ((a[1] + (b[1] - a[1]) * t0) as f32 as f64)];
    let p1 = [((a[0] + (b[0] - a[0]) * t1) as f32 as f64), ((a[1] + (b[1] - a[1]) * t1) as f32 as f64)];
    Some((p0, p1))
}

pub(crate) fn push_pt_dedup(out: &mut Vec<Point2D>, pt: Point2D) {
    let p = [(pt[0] as f32 as f64), (pt[1] as f32 as f64)];
    if let Some(&last) = out.last() {
        if (last[0] - p[0]).abs() < 1e-6 && (last[1] - p[1]).abs() < 1e-6 {
            return;
        }
    }
    out.push(p);
}

pub(crate) fn subdivide_near_hydro(
    pts: &[Point2D],
    idx: &RiverCrossingIndex,
    r: f64,
    min_bridge_w: f64,
    step_target_m: f64,
) -> Vec<Point2D> {
    let mut dense: Vec<Point2D> = Vec::with_capacity(pts.len() * 2);
    push_pt_dedup(&mut dense, pts[0]);
    for w in pts.windows(2) {
        let (a, b) = (w[0], w[1]);
        let len_m = haversine_meters(a[0], a[1], b[0], b[1], r);
        let mid: Point2D = [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5];
        let needs_fine = len_m > step_target_m * 1.4
            && ((idx.seg_bbox_hits_hydro(a, b, 40.0, min_bridge_w)
                && idx.query_river_water(mid[0], mid[1], len_m * 0.55, min_bridge_w).is_some())
                || idx.segment_near_waterfall(a, b, 120.0));
        if needs_fine {
            let steps = ((len_m / step_target_m).ceil() as usize).clamp(2, 64);
            for s in 1..=steps {
                let t = s as f64 / steps as f64;
                push_pt_dedup(&mut dense, [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
            }
        } else {
            push_pt_dedup(&mut dense, b);
        }
    }
    dense
}

/// Computes the segment-length-weighted mean alignment `|v · t_river|` across a wet vertex run
/// to distinguish true longitudinal valley immersion (`> 0.86`) from oblique transverse crossings.
pub(crate) fn compute_wet_run_alignment(
    dense: &[Point2D],
    wet_hits: &[Option<RiverWaterHit>],
    run_start: usize,
    run_end: usize,
    m_per_deg: f64,
) -> f64 {
    let mut align_sum = 0.0;
    let mut align_w = 0.0;
    for k in run_start..=run_end {
        let Some(h) = wet_hits[k] else { continue };
        let a = dense[k.saturating_sub(1)];
        let b = dense[(k + 1).min(dense.len() - 1)];
        let cl = f64::cos(h.axis_pt[1] * DEG_TO_RAD).max(0.15);
        let dx = (b[0] - a[0]) * m_per_deg * cl;
        let dy = (b[1] - a[1]) * m_per_deg;
        let dl = crate::math::len2(dx, dy);
        if dl > 1e-3 {
            let dot = ((dx / dl) * h.tangent[0] + (dy / dl) * h.tangent[1]).abs();
            align_sum += dot * dl;
            align_w += dl;
        }
    }
    if align_w > 1e-3 { align_sum / align_w } else { 0.0 }
}

/// Emits a short, smooth dry-land quadratic approach curve connecting an oblique highway bank
/// entry/exit (`from_pt` -> `to_pt`) into a perpendicular bridge abutment without sawtooth stairs
/// or long bank-parallel detours. If `push_end` is false, omits pushing `to_pt` (outer loop pushes).
#[allow(clippy::too_many_arguments)]
pub(crate) fn emit_smooth_dry_approach(
    state: &WorldState,
    idx: &RiverCrossingIndex,
    out: &mut Vec<Point2D>,
    from_pt: Point2D,
    to_pt: Point2D,
    abut_is_to: bool,
    abut_out_dir: [f64; 2],
    max_w: f64,
    min_bridge_w: f64,
    r: f64,
    m_per_deg: f64,
    push_end: bool,
) {
    let dist = haversine_meters(from_pt[0], from_pt[1], to_pt[0], to_pt[1], r);
    if dist <= 45.0 {
        if push_end {
            push_pt_dedup(out, to_pt);
        }
        return;
    }
    let abut = if abut_is_to { to_pt } else { from_pt };
    let cos_lat = f64::cos(abut[1] * DEG_TO_RAD).max(0.15);
    let m_lon = m_per_deg * cos_lat;
    let lead = (dist * 0.34).clamp(18.0, (max_w * 1.5).clamp(45.0, 160.0));
    let mut ctrl = [
        ((abut[0] + (abut_out_dir[0] * lead) / m_lon) as f32 as f64),
        ((abut[1] + (abut_out_dir[1] * lead) / m_per_deg) as f32 as f64),
    ];
    let dry_idx = get_rendered_dry_land_index(state);
    if !dry_idx.is_dry_land(ctrl[0], ctrl[1]) || idx.query_river_water(ctrl[0], ctrl[1], 6.0, min_bridge_w).is_some() {
        ctrl = [(from_pt[0] + to_pt[0]) * 0.5, (from_pt[1] + to_pt[1]) * 0.5];
    }
    let bank_ref = if abut_is_to { from_pt } else { to_pt };
    for s in 1..=3usize {
        let t = s as f64 / 4.0;
        let omt = 1.0 - t;
        let mut p = [
            ((omt * omt * from_pt[0] + 2.0 * omt * t * ctrl[0] + t * t * to_pt[0]) as f32 as f64),
            ((omt * omt * from_pt[1] + 2.0 * omt * t * ctrl[1] + t * t * to_pt[1]) as f32 as f64),
        ];
        if let Some(h) = idx.query_river_water(p[0], p[1], 4.0, min_bridge_w) {
            if let Some(moved) = deflect_out_of_water(state, idx, p, h.axis_pt, h.tangent, h.width_m, bank_ref, m_per_deg, false) {
                p = moved;
            } else {
                continue;
            }
        }
        if dry_idx.is_dry_land(p[0], p[1]) {
            push_pt_dedup(out, p);
        }
    }
    if push_end {
        push_pt_dedup(out, to_pt);
    }
}
