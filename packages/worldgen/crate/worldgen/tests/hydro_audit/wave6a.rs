//! 10. Wave 6A systemic invariants across rivers: global river-river X-crossings and detached
//!     oxbow geometry/disjointness; the per-river checks live in `wave6a_rivers`.

use super::geometry::extract_oxbow_medial_axis;
use super::wave6a_rivers::audit_wave6a_river;
use super::{dist_m, max_turn_angle_deg, polyline_len_m, unpack_pts, World, WorldAuditReport};
use fmg_worldgen::core::River;
use fmg_worldgen::gen::hydrology::bank_polygons::point_in_ring;
use fmg_worldgen::gen::hydrology::sweep_intersect::rings_edges_intersect_sweep;
use fmg_worldgen::gen::hydrology::terrain_surface::segments_cross;
use fmg_worldgen::gen::spline::Point2D;
use rustc_hash::FxHashMap;

struct PolyEntry {
    ri: usize,
    pts: Vec<Point2D>,
    bb: [f64; 4],
}

type Ring = (usize, [f64; 4], Vec<Point2D>);

/// All river polylines (stems + channels) with bounding boxes for fast global X-crossing & oxbow
/// checks, the water polygons split into oxbows and the rest, ocean mouths, and each river's
/// last tributary confluence vertex.
#[derive(Default)]
struct Gathered {
    all_lines: Vec<PolyEntry>,
    all_non_oxbow_polys: Vec<Ring>,
    oxbow_rings: Vec<Ring>,
    ocean_mouths: Vec<Point2D>,
    last_conf_by_river: FxHashMap<usize, usize>,
}

fn bbox_of(pts: &[Point2D]) -> [f64; 4] {
    let (mut x0, mut y0, mut x1, mut y1) = (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
    for &p in pts {
        x0 = x0.min(p[0]);
        y0 = y0.min(p[1]);
        x1 = x1.max(p[0]);
        y1 = y1.max(p[1]);
    }
    [x0, y0, x1, y1]
}

fn bbs_overlap(a: [f64; 4], b: [f64; 4]) -> bool {
    a[2] >= b[0] && b[2] >= a[0] && a[3] >= b[1] && b[3] >= a[1]
}

fn gather(w: &World<'_>) -> Gathered {
    let mut g = Gathered::default();
    for (ri, r) in w.state.rivers.iter().enumerate() {
        let pts = &w.stem_pts_all[ri];
        if pts.len() >= 2 {
            g.all_lines.push(PolyEntry { ri, pts: pts.clone(), bb: bbox_of(pts) });
            if r.mouth_waterbody_id == 0 {
                g.ocean_mouths.push(*pts.last().unwrap());
            }
        }
        if let (Some(pid), Some(cvi)) = (r.parent_river_id, r.confluence_vertex_index) {
            if let Some(&pi) = w.river_by_id.get(&pid) {
                let e = g.last_conf_by_river.entry(pi).or_insert(0);
                *e = (*e).max(cvi as usize);
            }
        }
        if let Some(ref chs) = r.channels {
            for ch in chs {
                let cpts = unpack_pts(&ch.coordinates);
                if cpts.len() >= 2 {
                    g.all_lines.push(PolyEntry { ri, pts: cpts.clone(), bb: bbox_of(&cpts) });
                }
            }
        }
        gather_polygons(w, ri, r, &mut g);
    }
    g
}

fn gather_polygons(w: &World<'_>, ri: usize, r: &River, g: &mut Gathered) {
    let (state, pts) = (w.state, &w.stem_pts_all[ri]);
    if let Some(ref wps) = r.water_polygons {
        for wp in wps {
            let outer = unpack_pts(&wp.outer_ring);
            if outer.len() < 3 {
                continue;
            }
            let bb = bbox_of(&outer);
            let is_ox = wp.mouth_target == 1
                && wp.islands.is_empty()
                && wp.outer_mouth_blend.iter().all(|&b| b == 0.0)
                && outer.first().is_some_and(|&p0| {
                    pts.iter().map(|&lp| dist_m(state, p0, lp)).fold(f64::INFINITY, f64::min) >= 40.0
                });
            if is_ox {
                g.oxbow_rings.push((ri, bb, outer));
            } else {
                g.all_non_oxbow_polys.push((ri, bb, outer));
            }
        }
    }
}

pub(super) fn audit_wave6a_hydro_invariants(w: &World<'_>, rep: &mut WorldAuditReport) {
    let g = gather(w);
    // 1. Global river-river interior X-crossings across ALL pairs of distinct rivers!
    for a_i in 0..g.all_lines.len() {
        for b_i in (a_i + 1)..g.all_lines.len() {
            let la = &g.all_lines[a_i];
            let lb = &g.all_lines[b_i];
            if la.ri == lb.ri || !bbs_overlap(la.bb, lb.bb) {
                continue;
            }
            if lines_cross(w, la, lb) {
                rep.river_river_x_crossings += 1;
            }
        }
    }
    // 2. Detached oxbows: 0 intersections with ANY river/channel/polygon, >= 1.5 km from any ocean mouth,
    //    chord_ratio in [0.16, 0.62], max_vertex_turn_deg <= 30°.
    for oi in 0..g.oxbow_rings.len() {
        audit_oxbow(w, &g, oi, rep);
    }
    // 3. Braid containment, coastal lassos, and delta arm finite-width clearance per river.
    for ri in 0..w.state.rivers.len() {
        audit_wave6a_river(w, ri, &g.last_conf_by_river, rep);
    }
}

/// Whether lines `la` and `lb` of distinct rivers cross away from their shared confluence.
fn lines_cross(w: &World<'_>, la: &PolyEntry, lb: &PolyEntry) -> bool {
    let state = w.state;
    let ra = &state.rivers[la.ri];
    let rb = &state.rivers[lb.ri];
    // Identify legitimate shared confluence point if one is parent of the other.
    let shared_conf = if ra.parent_river_id == Some(rb.id) {
        w.stem_pts_all[la.ri].last().copied()
    } else if rb.parent_river_id == Some(ra.id) {
        w.stem_pts_all[lb.ri].last().copied()
    } else {
        None
    };
    for wa in la.pts.windows(2) {
        if shared_conf.is_some_and(|sc| dist_m(state, wa[0], sc) < 25.0 || dist_m(state, wa[1], sc) < 25.0) {
            continue;
        }
        for wb in lb.pts.windows(2) {
            if shared_conf.is_some_and(|sc| dist_m(state, wb[0], sc) < 25.0 || dist_m(state, wb[1], sc) < 25.0) {
                continue;
            }
            if segments_cross(wa[0], wa[1], wb[0], wb[1]) {
                return true;
            }
        }
    }
    false
}

/// Whether oxbow `oi` touches any river line, any other water polygon, or a later oxbow.
fn oxbow_hits_any(g: &Gathered, oi: usize) -> bool {
    let (_, obb, oring) = &g.oxbow_rings[oi];
    let on = oring.len();
    for line in &g.all_lines {
        if !bbs_overlap(*obb, line.bb) {
            continue;
        }
        for k in 0..on {
            let a = oring[k];
            let b = oring[(k + 1) % on];
            if line.pts.windows(2).any(|w| segments_cross(a, b, w[0], w[1])) {
                return true;
            }
        }
        if line.pts.iter().any(|&p| point_in_ring(p, oring)) {
            return true;
        }
    }
    let rings_touch = |bb: [f64; 4], ring: &[Point2D]| {
        bbs_overlap(*obb, bb) && (rings_edges_intersect_sweep(oring, ring) || point_in_ring(oring[0], ring) || point_in_ring(ring[0], oring))
    };
    g.all_non_oxbow_polys.iter().any(|(_, pbb, pring)| rings_touch(*pbb, pring))
        || g.oxbow_rings.iter().enumerate().any(|(oj, (_, obb2, oring2))| oj > oi && rings_touch(*obb2, oring2))
}

fn audit_oxbow(w: &World<'_>, g: &Gathered, oi: usize, rep: &mut WorldAuditReport) {
    let state = w.state;
    let oring = &g.oxbow_rings[oi].2;
    if oxbow_hits_any(g, oi) {
        rep.oxbow_river_intersections += 1;
    }
    if oring.iter().any(|&p| g.ocean_mouths.iter().any(|&mp| dist_m(state, p, mp) < 1500.0)) {
        rep.oxbow_near_mouth_violations += 1;
    }
    if let Some(medial) = extract_oxbow_medial_axis(state, oring) {
        let arc_len = polyline_len_m(state, &medial).max(1.0);
        let chord = dist_m(state, medial[0], *medial.last().unwrap());
        let cr = chord / arc_len;
        let max_t = max_turn_angle_deg(state, &medial);
        if !(0.16..=0.62).contains(&cr) || max_t > 30.0 {
            rep.oxbow_shape_violations += 1;
        }
    } else {
        rep.oxbow_shape_violations += 1;
    }
}
