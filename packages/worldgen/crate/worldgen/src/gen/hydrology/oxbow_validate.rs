//! Strict alluvial crescent oxbow validation & polygon sweeping (`oxbow_validate.rs`).
//! Guarantees genuine open C-crescents (`chord_ratio ∈ [0.18, 0.58]`, smooth single-lobe curvature,
//! `max_vertex_turn <= 26°`, `|ΣΔθ| ∈ [135°, 270°]`), coastal/mouth/confluence setback, and exact
//! post-sweep disjointness against EVERY river stem, channel, and water polygon in the world.

use super::bank_cleanup::count_ring_self_intersections_f32;
use super::bank_polygons::{point_in_ring, sweep_river_ribbon};
use super::oxbow_crescent::{fit_smooth_crescent_bezier, strip_inflection_tails, validate_single_lobe_curvature};
use super::oxbows_and_pruning::{uniform_centripetal_resample, vertex_turn_deg, ExcisedOxbow};
use super::river_grid::RiverSpatialGrid;
use super::sweep_intersect::{find_first_open_crossing, rings_edges_intersect_sweep};
use super::terrain_surface::{closest_point_on_segment, HydroSurface};
use crate::core::{River, RiverWaterPolygon};
use crate::gen::spline::Point2D;

/// Precomputed bounding box + unpacked ring for fast polygon-polygon disjointness checks.
pub struct ExistingPolyRing {
    bb: [f64; 4],
    ring: Vec<Point2D>,
}

impl ExistingPolyRing {
    pub fn from_f32_ring(coords: &[f32]) -> Option<Self> {
        let n = coords.len() / 2;
        if n < 3 {
            return None;
        }
        let mut ring = Vec::with_capacity(n);
        let (mut min_x, mut min_y, mut max_x, mut max_y) = (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
        for k in 0..n {
            let p = [coords[k * 2] as f64, coords[k * 2 + 1] as f64];
            min_x = min_x.min(p[0]);
            min_y = min_y.min(p[1]);
            max_x = max_x.max(p[0]);
            max_y = max_y.max(p[1]);
            ring.push(p);
        }
        Some(Self { bb: [min_x, min_y, max_x, max_y], ring })
    }

    fn overlaps(&self, other: &Self) -> bool {
        if self.bb[2] < other.bb[0]
            || other.bb[2] < self.bb[0]
            || self.bb[3] < other.bb[1]
            || other.bb[3] < self.bb[1]
        {
            return false;
        }
        if rings_edges_intersect_sweep(&self.ring, &other.ring) {
            return true;
        }
        point_in_ring(self.ring[0], &other.ring) || point_in_ring(other.ring[0], &self.ring)
    }
}

/// Collects all finalized river water polygon outer rings, ocean mouth points, and confluence points
/// across the world so oxbow validation is 100% globally disjoint regardless of river order.
pub fn build_world_oxbow_context(
    rivers: &[River],
) -> (Vec<ExistingPolyRing>, Vec<Point2D>, Vec<Point2D>) {
    let mut existing_polys = Vec::new();
    let mut ocean_mouths = Vec::new();
    let mut confluences = Vec::new();
    for rv in rivers {
        let vc = rv.coordinates.len() / 2;
        if vc >= 2 {
            let end_pt = [rv.coordinates[(vc - 1) * 2] as f64, rv.coordinates[(vc - 1) * 2 + 1] as f64];
            if rv.mouth_waterbody_id == 0 {
                ocean_mouths.push(end_pt);
            } else if rv.mouth_waterbody_id == -1 {
                confluences.push(end_pt);
            }
        }
        if let Some(ref wps) = rv.water_polygons {
            for wp in wps {
                if let Some(er) = ExistingPolyRing::from_f32_ring(&wp.outer_ring) {
                    existing_polys.push(er);
                }
            }
        }
    }
    (existing_polys, ocean_mouths, confluences)
}

/// Sweeps genuinely excised fine-scale alluvial horseshoe loops into validated crescent oxbow
/// polygons guaranteed disjoint from ALL rivers, channels, shorelines, and water polygons.
#[allow(clippy::too_many_arguments)]
pub fn sweep_excised_oxbow_polygons(
    surf: &HydroSurface<'_>,
    oxbows: &[ExcisedOxbow],
    live_pts: &[Point2D],
    finalized_grid: &RiverSpatialGrid,
    existing_polys: &mut Vec<ExistingPolyRing>,
    ocean_mouths: &[Point2D],
    confluences: &[Point2D],
    mouth_wid: i32,
    estuary_lb: f64,
) -> Vec<RiverWaterPolygon> {
    let mut polys = Vec::new();
    let lake_wids: Vec<i32> = surf
        .state
        .waterbodies
        .iter()
        .filter(|wb| wb.id >= 1 && !wb.polygon_rings.is_empty())
        .map(|wb| wb.id as i32)
        .collect();
    let own_ocean_mouth = if mouth_wid == 0 { live_pts.last().copied() } else { None };
    let mouth_excl_m = estuary_lb.max(6000.0);

    for ox in oxbows.iter().rev() {
        if polys.len() >= 4 {
            break;
        }
        if ox.width_m < 30.0 || ox.slope > 0.0032 {
            continue;
        }
        let min_clear = (ox.width_m * 0.95).max(90.0);
        let extract_clear = min_clear + 15.0;
        let max_near_horn_d = (ox.width_m * 24.0).clamp(1000.0, 2000.0);
        let max_far_horn_d = (ox.width_m * 46.0).clamp(1600.0, 3400.0);
        let max_mid_d = (ox.width_m * 88.0).clamp(4400.0, 6800.0);

        // 1. Extract longest strictly-inland sub-arc separated by exact point-to-segment distance
        //    from ALL finalized rivers & channels in `finalized_grid`.
        let mut best_run = (0usize, 0usize);
        let mut cur_start: Option<usize> = None;
        let mut hint = 0usize;
        for (idx, &p) in ox.pts.iter().enumerate() {
            hint = surf.nearest_cell(p[0], p[1], hint);
            let clear_ok = surf.is_strictly_inland(p, hint)
                && finalized_grid.min_dist_to_any_segment(surf, p, extract_clear) >= extract_clear;
            if clear_ok {
                let s = *cur_start.get_or_insert(idx);
                if idx + 1 - s > best_run.1 - best_run.0 {
                    best_run = (s, idx + 1);
                }
            } else {
                cur_start = None;
            }
        }
        if best_run.1 - best_run.0 < 6 {
            continue;
        }

        // 2. Alluvial clay-plug horn infilling + C∞ cubic Bezier crescent fit through the loop's
        //    exact horns and bend apex (zero shrinkage, zero hairpin cusps, `max_t <= 16°`!).
        let mut raw_pts = uniform_centripetal_resample(surf, &ox.pts[best_run.0..best_run.1], 85.0);
        if raw_pts.len() < 8 {
            continue;
        }
        strip_inflection_tails(surf, &mut raw_pts, (ox.width_m * 4.5).max(650.0));
        let Some(pts) = fit_smooth_crescent_bezier(surf, &raw_pts) else { continue };

        // 3. Enforce open alluvial C-crescent geometry & smooth single-lobe curvature.
        let arc_len: f64 = pts.windows(2).map(|w| surf.dist_m(w[0], w[1])).sum();
        let min_arc = (ox.width_m * 4.5).max(650.0);
        let max_arc = (ox.width_m * 36.0).clamp(3200.0, 4200.0);
        if arc_len < min_arc || arc_len > max_arc {
            continue;
        }
        let chord = surf.dist_m(pts[0], *pts.last().unwrap());
        let chord_ratio = chord / arc_len.max(1.0);
        if !(0.18..=0.58).contains(&chord_ratio) {
            continue;
        }
        if !validate_single_lobe_curvature(surf, &pts) || find_first_open_crossing(&pts).is_some() {
            continue;
        }

        // 4. Verify coastal/mouth/lake/confluence setback AND exact point-to-segment clearance + 0 crossings.
        let zone_and_clear_ok = pts.iter().enumerate().all(|(k, &p)| {
            let check_pt = |q: Point2D| -> bool {
                let c = surf.nearest_cell(q[0], q[1], 0);
                if !surf.is_strictly_inland(q, c) {
                    return false;
                }
                if own_ocean_mouth.is_some_and(|mp| surf.dist_m(q, mp) < mouth_excl_m) {
                    return false;
                }
                if ocean_mouths.iter().any(|&mp| surf.dist_m(q, mp) < 2000.0) {
                    return false;
                }
                if confluences.iter().any(|&cp| surf.dist_m(q, cp) < 1500.0) {
                    return false;
                }
                if surf.water_boundary.has_shoreline_within(q, 1500.0, 0) {
                    return false;
                }
                if lake_wids.iter().any(|&lw| surf.water_boundary.has_shoreline_within(q, 1500.0, lw)) {
                    return false;
                }
                finalized_grid.min_dist_to_any_segment(surf, q, min_clear) >= min_clear
            };
            if !check_pt(p) {
                return false;
            }
            if k + 1 < pts.len() {
                let b = pts[k + 1];
                let mid = [(p[0] + b[0]) * 0.5, (p[1] + b[1]) * 0.5];
                if !check_pt(mid) || finalized_grid.crosses_any_river(p, b, None, 0) {
                    return false;
                }
            }
            true
        });
        if !zone_and_clear_ok {
            continue;
        }

        // 5. Verify proximity to its own live channel & zero V-kink on the adjacent live reach.
        let m = pts.len();
        let d_start = dist_point_to_polyline_m(surf, pts[0], live_pts);
        let d_end = dist_point_to_polyline_m(surf, pts[m - 1], live_pts);
        let d_mid = dist_point_to_polyline_m(surf, pts[m / 2], live_pts);
        let near_horn = d_start.min(d_end);
        let far_horn = d_start.max(d_end);
        if near_horn > max_near_horn_d
            || far_horn > max_far_horn_d
            || d_mid < (ox.width_m * 1.2).max(140.0)
            || d_mid > max_mid_d
        {
            continue;
        }
        let ox_c = [
            pts.iter().map(|p| p[0]).sum::<f64>() / m as f64,
            pts.iter().map(|p| p[1]).sum::<f64>() / m as f64,
        ];
        let live_smooth_ok = (1..live_pts.len().saturating_sub(1)).all(|k| {
            surf.dist_m(live_pts[k], ox_c) > 3200.0
                || vertex_turn_deg(surf, live_pts[k - 1], live_pts[k], live_pts[k + 1]) <= 64.0
        });
        if !live_smooth_ok {
            continue;
        }

        // 6. Sweep crescent water polygon & verify post-f32 simplicity + exact disjointness from ALL rivers & polygons.
        let mut lhw = Vec::with_capacity(m);
        for k in 0..m {
            let u = k as f64 / (m - 1) as f64;
            let taper = (u * std::f64::consts::PI).sin().max(0.0).powf(0.45);
            lhw.push((ox.width_m * 0.5 * taper).max(14.0));
        }
        let blends = vec![0.0_f64; m];
        let Some(poly) = sweep_river_ribbon(surf, &pts, &lhw, &lhw, &blends, 1, Vec::new()) else { continue };
        let Some(er) = ExistingPolyRing::from_f32_ring(&poly.outer_ring) else { continue };
        if count_ring_self_intersections_f32(&er.ring) > 0 {
            continue;
        }
        let outer_clear = (ox.width_m * 0.35).max(30.0);
        let ring_n = er.ring.len();
        let ring_clear_ok = (0..ring_n).all(|i| {
            let a = er.ring[i];
            let b = er.ring[(i + 1) % ring_n];
            !finalized_grid.crosses_any_river(a, b, None, 0)
                && finalized_grid.min_dist_to_any_segment(surf, a, outer_clear) >= outer_clear
        });
        if !ring_clear_ok || existing_polys.iter().any(|other| er.overlaps(other)) {
            continue;
        }
        existing_polys.push(er);
        polys.push(poly);
    }
    polys
}

fn dist_point_to_polyline_m(surf: &HydroSurface<'_>, p: Point2D, poly: &[Point2D]) -> f64 {
    let mut best = f64::INFINITY;
    for w in poly.windows(2) {
        let q = closest_point_on_segment(p, w[0], w[1]);
        best = best.min(surf.dist_m(p, q));
    }
    best
}
