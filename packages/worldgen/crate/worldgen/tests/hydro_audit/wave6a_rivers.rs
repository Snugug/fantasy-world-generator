//! Wave 6A per-river invariants: braid containment, coastal lassos, and delta arm finite-width
//! clearance.

use super::{dist_m, polyline_len_m, unpack_pts, World, WorldAuditReport};
use fmg_worldgen::core::{river_vertex_width_meters, River, RiverChannel, RiverMouthKind};
use fmg_worldgen::gen::hydrology::bank_polygons::point_in_ring;
use fmg_worldgen::gen::hydrology::terrain_surface::{closest_point_on_segment, segments_cross};
use fmg_worldgen::gen::spline::Point2D;
use rustc_hash::FxHashMap;

type Arm = (Vec<Point2D>, Vec<f64>);

pub(super) fn audit_wave6a_river(w: &World<'_>, ri: usize, last_conf_by_river: &FxHashMap<usize, usize>, rep: &mut WorldAuditReport) {
    let (r, pts) = (&w.state.rivers[ri], &w.stem_pts_all[ri]);
    let vc = pts.len();
    // 3a. 100% of RiverChannelKind::Braid vertices & segment midpoints strictly inside river's water_polygons!
    if let Some(ref chs) = r.channels {
        audit_braids(r, chs, rep);
    }
    // 3b. Coastal lassos: non-delta ocean rivers over final 8 km (downstream of last_conf).
    if r.mouth_waterbody_id == 0 && r.mouth_kind != Some(RiverMouthKind::Delta) && vc >= 6 {
        let last_conf = last_conf_by_river.get(&ri).copied().map(|c| c + 2).unwrap_or(1);
        audit_coastal_lasso(w, pts, last_conf, rep);
    }
    // 3c. Delta arm finite-width clearance: 0 non-collar sibling delta arm re-touches!
    if r.mouth_kind == Some(RiverMouthKind::Delta) {
        if let Some(ref chs) = r.channels {
            let arms = delta_arms(w, r, pts, chs);
            for ai in 0..arms.len() {
                for bi in (ai + 1)..arms.len() {
                    if arms_retouch(w, &arms[ai], &arms[bi]) {
                        rep.delta_arm_retouch_violations += 1;
                    }
                }
            }
        }
    }
}

fn audit_braids(r: &River, chs: &[RiverChannel], rep: &mut WorldAuditReport) {
    let river_rings: Vec<Vec<Point2D>> = r
        .water_polygons
        .as_deref()
        .unwrap_or(&[])
        .iter()
        .map(|wp| unpack_pts(&wp.outer_ring))
        .filter(|ring| ring.len() >= 3)
        .collect();
    for ch in chs {
        if ch.kind != fmg_worldgen::core::RiverChannelKind::Braid {
            continue;
        }
        let cpts = unpack_pts(&ch.coordinates);
        let mut bad = false;
        for (k, &p) in cpts.iter().enumerate() {
            if !river_rings.iter().any(|ring| point_in_ring(p, ring)) {
                bad = true;
                break;
            }
            if k + 1 < cpts.len() {
                let mid = [(p[0] + cpts[k + 1][0]) * 0.5, (p[1] + cpts[k + 1][1]) * 0.5];
                if !river_rings.iter().any(|ring| point_in_ring(mid, ring)) {
                    bad = true;
                    break;
                }
            }
        }
        if bad {
            rep.braid_outside_poly_violations += 1;
        }
    }
}

fn audit_coastal_lasso(w: &World<'_>, pts: &[Point2D], last_conf: usize, rep: &mut WorldAuditReport) {
    let (state, vc) = (w.state, pts.len());
    let mut db = vec![0.0_f64; vc];
    for k in (0..vc - 1).rev() {
        db[k] = db[k + 1] + dist_m(state, pts[k], pts[k + 1]);
    }
    let anc = db.iter().position(|&d| d <= 8_000.0).unwrap_or(vc - 1).max(last_conf);
    if anc + 2 >= vc {
        return;
    }
    let slice = &pts[anc..];
    let m_lat = state.meta.planet_radius_meters * std::f64::consts::PI / 180.0;
    let mut cum_turn = 0.0_f64;
    for i in 1..slice.len() - 1 {
        let a = slice[i - 1];
        let b = slice[i];
        let c = slice[i + 1];
        let m_lon = m_lat * (b[1] * std::f64::consts::PI / 180.0).cos().max(0.15);
        let ax = (b[0] - a[0]) * m_lon;
        let ay = (b[1] - a[1]) * m_lat;
        let bx = (c[0] - b[0]) * m_lon;
        let by = (c[1] - b[1]) * m_lat;
        let la = fmg_worldgen::math::len2(ax, ay);
        let lb = fmg_worldgen::math::len2(bx, by);
        if la >= 2.0 && lb >= 2.0 {
            cum_turn += ((ax * bx + ay * by) / (la * lb)).clamp(-1.0, 1.0).acos().to_degrees();
        }
    }
    let plen = polyline_len_m(state, slice);
    let chord = dist_m(state, slice[0], *slice.last().unwrap()).max(1.0);
    if cum_turn > 155.0 || plen / chord > 1.65 {
        rep.coastal_lasso_violations += 1;
    }
}

/// The delta's arms with their widths: the stem tail from the apex first (when it has 3+ points),
/// then every delta channel.
fn delta_arms(w: &World<'_>, r: &River, pts: &[Point2D], chs: &[RiverChannel]) -> Vec<Arm> {
    let (state, vc) = (w.state, pts.len());
    let mut arms: Vec<Arm> = Vec::new();
    let mut apex_v = vc.saturating_sub(1);
    for ch in chs {
        if ch.kind != fmg_worldgen::core::RiverChannelKind::Delta {
            continue;
        }
        let cpts = unpack_pts(&ch.coordinates);
        if cpts.len() >= 2 {
            if let Some((bk, _)) = pts
                .iter()
                .enumerate()
                .min_by(|(_, a), (_, b)| dist_m(state, **a, cpts[0]).total_cmp(&dist_m(state, **b, cpts[0])))
            {
                apex_v = apex_v.min(bk);
            }
            let ws: Vec<f64> = ch.width_meters_at_vertex.iter().map(|&w| w as f64).collect();
            arms.push((cpts, ws));
        }
    }
    if apex_v + 2 < vc {
        let tail_pts = pts[apex_v..].to_vec();
        let tail_ws: Vec<f64> = (apex_v..vc).map(|k| river_vertex_width_meters(r, k, w.map_w_km)).collect();
        arms.insert(0, (tail_pts, tail_ws));
    }
    arms
}

/// Collect all candidate shared fork points between arm A and arm B.
fn shared_forks(w: &World<'_>, pa: &[Point2D], pb: &[Point2D]) -> Vec<Point2D> {
    let state = w.state;
    let mut forks: Vec<Point2D> = Vec::new();
    for &ep in &[pa[0], *pa.last().unwrap()] {
        if pb.iter().any(|&q| dist_m(state, ep, q) < 120.0) {
            forks.push(ep);
        }
    }
    for &ep in &[pb[0], *pb.last().unwrap()] {
        if pa.iter().any(|&q| dist_m(state, ep, q) < 120.0) {
            forks.push(ep);
        }
    }
    forks
}

/// Whether arms A and B cross or come closer than their half-widths outside the fork collars.
fn arms_retouch(w: &World<'_>, (pa, wa): &Arm, (pb, wb): &Arm) -> bool {
    let state = w.state;
    let forks = shared_forks(w, pa, pb);
    for i in 0..pa.len().saturating_sub(1) {
        let a0 = pa[i];
        let a1 = pa[i + 1];
        let w_a = 0.5 * (wa.get(i).copied().unwrap_or(60.0) + wa.get(i + 1).copied().unwrap_or(60.0));
        let mid_a = [(a0[0] + a1[0]) * 0.5, (a0[1] + a1[1]) * 0.5];
        for j in 0..pb.len().saturating_sub(1) {
            let b0 = pb[j];
            let b1 = pb[j + 1];
            let w_b = 0.5 * (wb.get(j).copied().unwrap_or(60.0) + wb.get(j + 1).copied().unwrap_or(60.0));
            let collar_r = (w_a.max(w_b) * 3.0).max(650.0);
            let in_collar = forks.iter().any(|&fp| {
                dist_m(state, mid_a, fp) <= collar_r
                    || dist_m(state, a1, fp) <= collar_r
                    || dist_m(state, b0, fp) <= collar_r
                    || dist_m(state, b1, fp) <= collar_r
            });
            if in_collar {
                continue;
            }
            let q = closest_point_on_segment(mid_a, b0, b1);
            let d = dist_m(state, mid_a, q);
            if segments_cross(a0, a1, b0, b1) || d < (w_a + w_b) * 0.5 {
                return true;
            }
        }
    }
    false
}
