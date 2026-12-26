//! A river's mouth (blend contract, shoreline entry, re-entry), its inland width calibration,
//! and its mouth form: rias, deltas (width steps, mouths, fan, tail shape), coastline grazing,
//! braids and estuary proportions.

use super::geometry::{count_heading_reversals, fan_spread_deg_from};
use super::{dist_m, polyline_len_m, unpack_pts, World, WorldAuditReport};
use fmg_worldgen::core::{compute_river_width_meters, river_vertex_width_meters, River, RiverMouthKind};
use fmg_worldgen::gen::spline::Point2D;

pub(super) fn audit_mouth_and_widths(w: &World<'_>, ri: usize, rep: &mut WorldAuditReport, river_median_widths: &mut Vec<f64>) {
    let (state, r, pts) = (w.state, &w.state.rivers[ri], &w.stem_pts_all[ri]);
    let vc = pts.len();
    // 3. mouthBlendAtVertex contract.
    if r.mouth_waterbody_id >= 0 {
        audit_mouth_entry(w, r, pts, rep);
    }

    // 4. Inland fluvial width calibration & estuary ratio.
    let mut dist_back = vec![0.0_f64; vc];
    for k in (0..vc - 1).rev() {
        dist_back[k] = dist_back[k + 1] + dist_m(state, pts[k], pts[k + 1]);
    }
    check_inland_widths(w, r, &dist_back, rep);
    if vc > 2 {
        river_median_widths.push(river_vertex_width_meters(r, vc / 2, w.map_w_km));
    }
    if r.mouth_kind == Some(RiverMouthKind::Ria) {
        rep.ria_count += 1;
    }
    if r.mouth_kind == Some(RiverMouthKind::Delta) {
        audit_delta(w, r, pts, &dist_back, rep);
    }
    audit_mouth_form(w, r, pts, &dist_back, rep);
}

fn audit_mouth_entry(w: &World<'_>, r: &River, pts: &[Point2D], rep: &mut WorldAuditReport) {
    let (state, vc) = (w.state, pts.len());
    match &r.mouth_blend_at_vertex {
        Some(b) if b.len() == vc && b.last().copied().unwrap_or(0.0) >= 0.95 => {}
        _ => rep.missing_blend_end += 1,
    }
    // Rendered shoreline entry & zero ocean-to-land re-entry.
    let tip = pts[vc - 1];
    if !w.wb_index.is_inside_target_water(state, tip, r.mouth_waterbody_id) {
        rep.dry_mouth_stubs += 1;
    }
    let mut entered_mouth = false;
    let start_i = if r.source_lake_waterbody_id.is_some() { 3.min(vc - 1) } else { 0 };
    for &p in pts.iter().take(vc).skip(start_i) {
        let in_w = w.wb_index.is_inside_target_water(state, p, r.mouth_waterbody_id);
        if in_w {
            entered_mouth = true;
        } else if entered_mouth {
            rep.mouth_reentry_violations += 1;
            break;
        }
    }
}

fn check_inland_widths(world: &World<'_>, r: &River, dist_back: &[f64], rep: &mut WorldAuditReport) {
    let (map_w_km, area_factor) = (world.map_w_km, world.area_factor);
    for k in 0..dist_back.len() {
        let w = river_vertex_width_meters(r, k, map_w_km);
        let q = r.discharge_at_vertex[k] as f64;
        if r.mouth_waterbody_id < 0 || dist_back[k] > 70_000.0 {
            if w > rep.max_inland_width_m {
                rep.max_inland_width_m = w;
            }
            let bound = (14.5 * (q.max(0.05) * area_factor).sqrt()).max(12.0);
            assert!(
                w <= bound.min(425.0) + 1.0,
                "Inland width violation on river {} v{}: w={:.1} > bound={:.1} (q={:.1})",
                r.id, k, w, bound, q
            );
        }
    }
}

/// The delta's coastal mouths and its apex vertex on the stem.
fn delta_mouths_and_apex(w: &World<'_>, r: &River, pts: &[Point2D]) -> (Vec<Point2D>, usize) {
    let (state, vc) = (w.state, pts.len());
    let mut coastal_mouths: Vec<Point2D> = Vec::new();
    if vc >= 2 {
        coastal_mouths.push(pts[vc - 2]);
    }
    let mut apex_v = vc.saturating_sub(1);
    if let Some(ref chs) = r.channels {
        for ch in chs {
            if ch.kind != fmg_worldgen::core::RiverChannelKind::Delta {
                continue;
            }
            let cpts = unpack_pts(&ch.coordinates);
            if cpts.len() >= 2 {
                if let Some((best_k, _)) = pts
                    .iter()
                    .enumerate()
                    .min_by(|(_, a), (_, b)| dist_m(state, **a, cpts[0]).total_cmp(&dist_m(state, **b, cpts[0])))
                {
                    apex_v = apex_v.min(best_k);
                }
                if ch.mouth_waterbody_id >= 0 {
                    coastal_mouths.push(cpts[cpts.len() - 2]);
                }
            }
        }
    }
    (coastal_mouths, apex_v)
}

fn audit_delta(w: &World<'_>, r: &River, pts: &[Point2D], dist_back: &[f64], rep: &mut WorldAuditReport) {
    rep.delta_count += 1;
    if let Some(ref wv) = r.width_meters_at_vertex {
        // Check apex & delta-tail per-vertex width steps (must be <= 12% per vertex!).
        for k in 1..wv.len() {
            if dist_back[k] > 65_000.0 {
                continue;
            }
            let prev = wv[k - 1] as f64;
            let cur = wv[k] as f64;
            if prev > 20.0 && (cur - prev).abs() / prev > 0.12 {
                rep.delta_width_step_violations += 1;
            }
        }
    }
    // Audit delta fan spread, coastal mouth count, and primary tail sinuosity / corrugation!
    let (coastal_mouths, apex_v) = delta_mouths_and_apex(w, r, pts);
    if coastal_mouths.len() < 2 {
        rep.delta_low_mouth_count += 1;
    }
    rep.delta_mouths_per_delta.push(coastal_mouths.len());
    if apex_v < pts.len() {
        rep.delta_fan_spreads_deg.push(fan_spread_deg_from(w.state, pts[apex_v], &coastal_mouths));
        delta_arm_shape(w, &pts[apex_v..], rep);
    }
}

/// Delta arm (or stem tail) sinuosity (>= 1.035 for arms >= 4.5 km) and anti-corrugation (avg
/// half-wavelength between >= 10° heading reversals >= 2600 m for arms >= 5 km).
pub(super) fn delta_arm_shape(w: &World<'_>, tail: &[Point2D], rep: &mut WorldAuditReport) {
    let state = w.state;
    let tlen = polyline_len_m(state, tail);
    if tail.len() >= 4 && tlen >= 4500.0 {
        let tstr = dist_m(state, tail[0], *tail.last().unwrap()).max(1.0);
        let sinu = tlen / tstr;
        rep.delta_min_sinu = rep.delta_min_sinu.min(sinu);
        rep.delta_max_sinu = rep.delta_max_sinu.max(sinu);
        if sinu < 1.035 {
            rep.delta_straight_arm_count += 1;
        }
    }
    delta_corrugation(w, tail, tlen, rep);
}

/// Anti-corrugation for an arm `cpts` of length `len`.
pub(super) fn delta_corrugation(w: &World<'_>, cpts: &[Point2D], len: f64, rep: &mut WorldAuditReport) {
    if len >= 5000.0 {
        let (revs, len_m) = count_heading_reversals(w.state, cpts, 10.0);
        let rev_per_10k = (revs as f64) * 10_000.0 / len_m.max(1.0);
        rep.delta_max_rev_per_10km = rep.delta_max_rev_per_10km.max(rev_per_10k);
        if revs >= 1 && (len_m / (revs as f64)) < 2600.0 {
            rep.delta_corrugation_violations += 1;
        }
    }
}

/// Near-mouth coastline grazing, braid zones and estuary proportions.
fn audit_mouth_form(w: &World<'_>, r: &River, pts: &[Point2D], dist_back: &[f64], rep: &mut WorldAuditReport) {
    let (map_w_km, vc) = (w.map_w_km, pts.len());
    // Check non-delta ocean mouths for near-mouth coastline grazing (`d <= half_w` upstream of final approach).
    if r.mouth_waterbody_id == 0 && r.mouth_kind != Some(RiverMouthKind::Delta) {
        for k in 0..vc.saturating_sub(3) {
            if dist_back[k] < 650.0 || dist_back[k] > 12_000.0 {
                continue;
            }
            let hw = river_vertex_width_meters(r, k, map_w_km) * 0.5;
            if w.wb_index.has_shoreline_within(pts[k], hw.max(20.0), 0) {
                rep.mouth_graze_count += 1;
                break;
            }
        }
    }
    if let Some(ref chs) = r.channels {
        if chs.iter().any(|c| c.kind == fmg_worldgen::core::RiverChannelKind::Braid) {
            rep.braid_zone_count += 1;
        }
    }
    if r.mouth_kind == Some(RiverMouthKind::Estuary) {
        let w_mouth = river_vertex_width_meters(r, vc.saturating_sub(2), map_w_km);
        let q_mouth = *r.discharge_at_vertex.last().unwrap_or(&50.0) as f64;
        let w_fluv = compute_river_width_meters(q_mouth, map_w_km);
        let ratio = w_mouth / w_fluv.max(1.0);
        if w_mouth > 2800.0 || ratio < 1.5 || ratio > 5.5 {
            rep.estuary_ratio_violations += 1;
        }
    }
}
