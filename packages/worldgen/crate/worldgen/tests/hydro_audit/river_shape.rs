//! A river's centerline (discharge order, self-crossings, sharp bends) and water polygons
//! (self-intersections, island holes, detached oxbows and the V-kinks beside them).

use super::{count_polyline_self_crossings, dist_m, max_turn_angle_deg, unpack_pts, World, WorldAuditReport};
use fmg_worldgen::core::RiverWaterPolygon;
use fmg_worldgen::gen::hydrology::bank_cleanup::count_ring_self_intersections_f32;
use fmg_worldgen::gen::spline::Point2D;

pub(super) fn audit_river_shape(w: &World<'_>, ri: usize, rep: &mut WorldAuditReport) {
    let (state, r, pts) = (w.state, &w.state.rivers[ri], &w.stem_pts_all[ri]);
    // 1. Centerline self-intersections, sharp bends & monotonic discharge.
    for k in 1..r.discharge_at_vertex.len() {
        if (r.discharge_at_vertex[k] as f64) < (r.discharge_at_vertex[k - 1] as f64) - 1e-4 {
            rep.non_monotonic_discharge += 1;
        }
    }
    rep.centerline_si_count += count_polyline_self_crossings(pts);
    let max_t = max_turn_angle_deg(state, pts);
    if max_t > rep.max_sharp_deg {
        rep.max_sharp_deg = max_t;
    }
    if max_t > 76.0 {
        rep.sharp_bend_violations += 1;
    }

    // 2. Water polygon self-intersections & oxbow counting.
    if let Some(ref wps) = r.water_polygons {
        for wp in wps {
            audit_water_polygon(w, pts, wp, rep);
        }
    }
}

fn audit_water_polygon(w: &World<'_>, pts: &[Point2D], wp: &RiverWaterPolygon, rep: &mut WorldAuditReport) {
    let state = w.state;
    let outer = unpack_pts(&wp.outer_ring);
    if count_ring_self_intersections_f32(&outer) > 0 {
        rep.poly_si_count += 1;
    }
    rep.island_hole_count += wp.islands.len();
    for isl in &wp.islands {
        let ir = unpack_pts(isl);
        if count_ring_self_intersections_f32(&ir) > 0 {
            rep.island_si_count += 1;
        }
    }
    // Count detached oxbows (mouth_target == 1, all blend == 0, non-lake river or far from river mouth/head)
    // and verify ZERO V-kink cutoffs (`interior angle < 115°`, i.e., `turn > 65°`) along the adjacent live channel.
    if wp.mouth_target == 1 && wp.islands.is_empty() && wp.outer_mouth_blend.iter().all(|&b| b == 0.0) {
        if let Some(&p0) = outer.first() {
            let d_live = pts.iter().map(|&lp| dist_m(state, p0, lp)).fold(f64::INFINITY, f64::min);
            if d_live >= 40.0 {
                rep.oxbow_count += 1;
                let ox_c = [
                    outer.iter().map(|p| p[0]).sum::<f64>() / outer.len().max(1) as f64,
                    outer.iter().map(|p| p[1]).sum::<f64>() / outer.len().max(1) as f64,
                ];
                for k in 1..pts.len().saturating_sub(1) {
                    if dist_m(state, pts[k], ox_c) <= 3200.0 {
                        let turn = max_turn_angle_deg(state, &pts[k - 1..=k + 1]);
                        if 180.0 - turn < 115.0 {
                            rep.oxbow_vkink_violations += 1;
                            break;
                        }
                    }
                }
            }
        }
    }
}
