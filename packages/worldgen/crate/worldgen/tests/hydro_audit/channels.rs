//! 6. Channels: self-intersections, elevation monotonicity, cross-river delta collisions,
//!    overlapping mouth spans, and delta distributary shape and coastal incidence.

use super::elevation::check_elev_mono;
use super::mouths::delta_corrugation;
use super::{count_polyline_self_crossings, dist_m, polyline_len_m, unpack_pts, World, WorldAuditReport};
use fmg_worldgen::core::RiverChannel;
use fmg_worldgen::gen::hydrology::terrain_surface::segments_cross;
use fmg_worldgen::gen::spline::Point2D;

pub(super) fn audit_channels(w: &World<'_>, ri: usize, rep: &mut WorldAuditReport) {
    let (state, r) = (w.state, &w.state.rivers[ri]);
    let mut river_mouth_spans: Vec<([f64; 2], f64)> = Vec::new();
    if let Some([a, b]) = r.mouth_opening_span {
        let mid = [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5];
        river_mouth_spans.push((mid, dist_m(state, a, b) * 0.5));
    }
    if let Some(ref chs) = r.channels {
        for ch in chs {
            let cpts = unpack_pts(&ch.coordinates);
            rep.centerline_si_count += count_polyline_self_crossings(&cpts);
            check_elev_mono(w, r.id, &cpts, rep);
            if let Some([a, b]) = ch.mouth_opening_span {
                let mid = [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5];
                river_mouth_spans.push((mid, dist_m(state, a, b) * 0.5));
            }
            if ch.kind == fmg_worldgen::core::RiverChannelKind::Delta {
                audit_delta_channel(w, ri, ch, &cpts, rep);
            }
        }
    }
    for i in 0..river_mouth_spans.len() {
        for j in (i + 1)..river_mouth_spans.len() {
            let d = dist_m(state, river_mouth_spans[i].0, river_mouth_spans[j].0);
            if d <= 1.05 * (river_mouth_spans[i].1 + river_mouth_spans[j].1) {
                rep.overlapping_mouth_spans += 1;
            }
        }
    }
}

/// Check delta distributary sinuosity (>= 1.035 for arms >= 4.5 km), anti-corrugation
/// (avg half-wavelength between >= 10° heading reversals >= 2600 m for arms >= 5 km),
/// and coastal incidence (>= 35°).
fn audit_delta_channel(w: &World<'_>, ri: usize, ch: &RiverChannel, cpts: &[Point2D], rep: &mut WorldAuditReport) {
    let state = w.state;
    let clen = polyline_len_m(state, cpts);
    let straight = dist_m(state, cpts[0], *cpts.last().unwrap()).max(1.0);
    if clen >= 4500.0 {
        let sinu = clen / straight;
        rep.delta_min_sinu = rep.delta_min_sinu.min(sinu);
        rep.delta_max_sinu = rep.delta_max_sinu.max(sinu);
        if sinu < 1.035 {
            rep.delta_straight_arm_count += 1;
        }
    }
    delta_corrugation(w, cpts, clen, rep);
    if ch.mouth_waterbody_id == 0 && cpts.len() >= 3 {
        let sp = cpts[cpts.len() - 2];
        let pp = cpts[cpts.len() - 3];
        if let Some((_, _, _, wn, _)) = w.wb_index.nearest_ring_point_and_normal(state, sp, 500.0, 0) {
            let m_lat = w.m_lat;
            let m_lon = m_lat * (sp[1] * std::f64::consts::PI / 180.0).cos().max(0.15);
            let vx = (sp[0] - pp[0]) * m_lon;
            let vy = (sp[1] - pp[1]) * m_lat;
            let vl = fmg_worldgen::math::len2(vx, vy).max(1.0);
            let inc_deg = ((vx * wn[0] + vy * wn[1]) / vl).abs().clamp(0.0, 1.0).asin().to_degrees();
            if inc_deg < 35.0 {
                rep.delta_acute_mouth_count += 1;
            }
        }
    }
    for (other_ri, other_pts) in w.stem_pts_all.iter().enumerate() {
        if other_ri == ri {
            continue;
        }
        'cross: for w1 in cpts.windows(2) {
            for w2 in other_pts.windows(2) {
                if segments_cross(w1[0], w1[1], w2[0], w2[1]) {
                    rep.cross_river_delta_hits += 1;
                    break 'cross;
                }
            }
        }
    }
}
