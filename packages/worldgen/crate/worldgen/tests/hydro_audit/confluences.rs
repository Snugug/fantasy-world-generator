//! 7. Confluence mass/width conservation, orphan/gap check & acute angle.

use super::{dist_m, World, WorldAuditReport};
use fmg_worldgen::core::{river_vertex_width_meters, River};
use fmg_worldgen::gen::spline::Point2D;

pub(super) fn audit_confluence(w: &World<'_>, ri: usize, rep: &mut WorldAuditReport) {
    let (state, r, pts) = (w.state, &w.state.rivers[ri], &w.stem_pts_all[ri]);
    let vc = pts.len();
    if r.mouth_waterbody_id == -1 {
        if let (Some(pid), Some(cvi)) = (r.parent_river_id, r.confluence_vertex_index) {
            if let Some(&pi) = w.river_by_id.get(&pid) {
                let p_pts = &w.stem_pts_all[pi];
                let vc_p = (cvi as usize).min(p_pts.len().saturating_sub(1));
                let gap = dist_m(state, pts[vc - 1], p_pts[vc_p]);
                if gap > 1.5 {
                    rep.confluence_endpoint_gap_count += 1;
                }
            } else {
                rep.orphan_confluence_count += 1;
            }
        } else {
            rep.orphan_confluence_count += 1;
        }
    }
    if let (Some(pid), Some(cvi)) = (r.parent_river_id, r.confluence_vertex_index) {
        if let Some(&pi) = w.river_by_id.get(&pid) {
            audit_join(w, (r, pts), (&state.rivers[pi], &w.stem_pts_all[pi]), cvi as usize, rep);
        }
    }
}

/// Discharge flare, width inversion and parent pinch at the join of tributary `r` into `parent`
/// at its vertex `cvi`, and the entry angle.
fn audit_join(w: &World<'_>, (r, pts): (&River, &[Point2D]), (parent, p_pts): (&River, &[Point2D]), cvi: usize, rep: &mut WorldAuditReport) {
    let (map_w_km, vc) = (w.map_w_km, pts.len());
    let vc_p = cvi.min(p_pts.len().saturating_sub(1));
    let ref_i = vc.saturating_sub(26);
    let q_last = r.discharge_at_vertex[vc - 1] as f64;
    let q_ref = r.discharge_at_vertex[ref_i] as f64;
    if q_last > q_ref * 1.18 + 0.2 {
        rep.confluence_flare_violations += 1;
    }
    let w_last = river_vertex_width_meters(r, vc - 1, map_w_km);
    let w_ref = river_vertex_width_meters(r, ref_i, map_w_km);
    let w_p_down = river_vertex_width_meters(parent, (vc_p + 2).min(p_pts.len() - 1), map_w_km);
    let w_p_up = river_vertex_width_meters(parent, vc_p.saturating_sub(3), map_w_km);
    if w_p_down > 1.0 {
        rep.max_conf_width_ratio = rep.max_conf_width_ratio.max(w_last / w_p_down);
    }
    if w_last > w_p_down * 1.05 || w_last > w_ref * 1.24 {
        rep.confluence_inversion_violations += 1;
    }
    if w_p_down < w_p_up * 0.96 {
        rep.confluence_parent_pinch_violations += 1;
    }
    // Downstream entry angle over final ~600-800 m of tributary vs parent tangent at `vc_p`.
    if vc >= 3 && p_pts.len() >= 3 && entry_angle_deg(w, pts, p_pts, vc_p) > 80.0 {
        rep.confluence_angle_violations += 1;
    }
}

fn entry_angle_deg(w: &World<'_>, pts: &[Point2D], p_pts: &[Point2D], vc_p: usize) -> f64 {
    let (state, m_lat, vc) = (w.state, w.m_lat, pts.len());
    let mut back = vc - 2;
    while back > 0 && dist_m(state, pts[back], pts[vc - 1]) < 650.0 {
        back -= 1;
    }
    let m_lon = m_lat * (pts[vc - 1][1] * std::f64::consts::PI / 180.0).cos().max(0.15);
    let tx = (pts[vc - 1][0] - pts[back][0]) * m_lon;
    let ty = (pts[vc - 1][1] - pts[back][1]) * m_lat;
    let p0 = p_pts[vc_p.saturating_sub(2)];
    let p1 = p_pts[(vc_p + 2).min(p_pts.len() - 1)];
    let px = (p1[0] - p0[0]) * m_lon;
    let py = (p1[1] - p0[1]) * m_lat;
    let tl = fmg_worldgen::math::len2(tx, ty).max(1.0);
    let pl = fmg_worldgen::math::len2(px, py).max(1.0);
    ((tx * px + ty * py) / (tl * pl)).clamp(-1.0, 1.0).acos().to_degrees()
}
