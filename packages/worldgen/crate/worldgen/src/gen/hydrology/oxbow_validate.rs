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
    let setting = OxbowSetting { surf, live_pts, finalized_grid, ocean_mouths, confluences, lake_wids, own_ocean_mouth, mouth_excl_m };

    for ox in oxbows.iter().rev() {
        if polys.len() >= 4 {
            break;
        }
        let Some((poly, er)) = setting.crescent_polygon(ox, existing_polys) else { continue };
        existing_polys.push(er);
        polys.push(poly);
    }
    polys
}

/// The river an oxbow was cut from and everything its crescent must keep clear of.
struct OxbowSetting<'a> {
    surf: &'a HydroSurface<'a>,
    live_pts: &'a [Point2D],
    finalized_grid: &'a RiverSpatialGrid,
    ocean_mouths: &'a [Point2D],
    confluences: &'a [Point2D],
    lake_wids: Vec<i32>,
    own_ocean_mouth: Option<Point2D>,
    mouth_excl_m: f64,
}

impl OxbowSetting<'_> {
    /// The validated crescent water polygon for one excised loop, with its ring for later
    /// overlap checks; `None` if the loop fails any check.
    fn crescent_polygon(&self, ox: &ExcisedOxbow, existing_polys: &[ExistingPolyRing]) -> Option<(RiverWaterPolygon, ExistingPolyRing)> {
        if ox.width_m < 30.0 || ox.slope > 0.0032 {
            return None;
        }
        let min_clear = (ox.width_m * 0.95).max(90.0);
        let extract_clear = min_clear + 15.0;

        let best_run = self.longest_clear_inland_run(ox, extract_clear);
        if best_run.1 - best_run.0 < 6 {
            return None;
        }
        let pts = self.fit_open_crescent(ox, best_run)?;
        if !self.crescent_is_set_back(&pts, min_clear) {
            return None;
        }
        if !self.sits_beside_live_channel(ox, &pts) {
            return None;
        }
        self.sweep_disjoint_polygon(ox, &pts, existing_polys)
    }

    /// 1. Extract longest strictly-inland sub-arc separated by exact point-to-segment distance
    ///    from ALL finalized rivers & channels in `finalized_grid`.
    fn longest_clear_inland_run(&self, ox: &ExcisedOxbow, extract_clear: f64) -> (usize, usize) {
        let surf = self.surf;
        let mut best_run = (0usize, 0usize);
        let mut cur_start: Option<usize> = None;
        let mut hint = 0usize;
        for (idx, &p) in ox.pts.iter().enumerate() {
            hint = surf.nearest_cell(p[0], p[1], hint);
            let clear_ok = surf.is_strictly_inland(p, hint)
                && self.finalized_grid.min_dist_to_any_segment(surf, p, extract_clear) >= extract_clear;
            if clear_ok {
                let s = *cur_start.get_or_insert(idx);
                if idx + 1 - s > best_run.1 - best_run.0 {
                    best_run = (s, idx + 1);
                }
            } else {
                cur_start = None;
            }
        }
        best_run
    }

    /// 2. Alluvial clay-plug horn infilling + C∞ cubic Bezier crescent fit through the loop's
    ///    exact horns and bend apex (zero shrinkage, zero hairpin cusps, `max_t <= 16°`!).
    /// 3. Enforce open alluvial C-crescent geometry & smooth single-lobe curvature.
    fn fit_open_crescent(&self, ox: &ExcisedOxbow, best_run: (usize, usize)) -> Option<Vec<Point2D>> {
        let surf = self.surf;
        let mut raw_pts = uniform_centripetal_resample(surf, &ox.pts[best_run.0..best_run.1], 85.0);
        if raw_pts.len() < 8 {
            return None;
        }
        strip_inflection_tails(surf, &mut raw_pts, (ox.width_m * 4.5).max(650.0));
        let pts = fit_smooth_crescent_bezier(surf, &raw_pts)?;

        let arc_len: f64 = pts.windows(2).map(|w| surf.dist_m(w[0], w[1])).sum();
        let min_arc = (ox.width_m * 4.5).max(650.0);
        let max_arc = (ox.width_m * 48.0).max(4200.0);
        if arc_len < min_arc || arc_len > max_arc {
            return None;
        }
        let chord = surf.dist_m(pts[0], *pts.last().unwrap());
        let chord_ratio = chord / arc_len.max(1.0);
        if !(0.18..=0.58).contains(&chord_ratio) {
            return None;
        }
        if !validate_single_lobe_curvature(surf, &pts) || find_first_open_crossing(&pts).is_some() {
            return None;
        }
        Some(pts)
    }

    /// Whether `q` is inland, set back from mouths, confluences and shorelines, and at least
    /// `min_clear` metres from every finalized river.
    fn point_is_set_back(&self, q: Point2D, min_clear: f64) -> bool {
        let surf = self.surf;
        let c = surf.nearest_cell(q[0], q[1], 0);
        if !surf.is_strictly_inland(q, c) {
            return false;
        }
        if self.own_ocean_mouth.is_some_and(|mp| surf.dist_m(q, mp) < self.mouth_excl_m) {
            return false;
        }
        if self.ocean_mouths.iter().any(|&mp| surf.dist_m(q, mp) < 2000.0) {
            return false;
        }
        if self.confluences.iter().any(|&cp| surf.dist_m(q, cp) < 1500.0) {
            return false;
        }
        if surf.water_boundary.has_shoreline_within(q, 1500.0, 0) {
            return false;
        }
        if self.lake_wids.iter().any(|&lw| surf.water_boundary.has_shoreline_within(q, 1500.0, lw)) {
            return false;
        }
        self.finalized_grid.min_dist_to_any_segment(surf, q, min_clear) >= min_clear
    }

    /// 4. Verify coastal/mouth/lake/confluence setback AND exact point-to-segment clearance + 0 crossings.
    fn crescent_is_set_back(&self, pts: &[Point2D], min_clear: f64) -> bool {
        pts.iter().enumerate().all(|(k, &p)| {
            if !self.point_is_set_back(p, min_clear) {
                return false;
            }
            if k + 1 < pts.len() {
                let b = pts[k + 1];
                let mid = [(p[0] + b[0]) * 0.5, (p[1] + b[1]) * 0.5];
                if !self.point_is_set_back(mid, min_clear) || self.finalized_grid.crosses_any_river(p, b, None, 0) {
                    return false;
                }
            }
            true
        })
    }

    /// 5. Verify proximity to its own live channel & zero V-kink on the adjacent live reach.
    fn sits_beside_live_channel(&self, ox: &ExcisedOxbow, pts: &[Point2D]) -> bool {
        let (surf, live_pts) = (self.surf, self.live_pts);
        let max_near_horn_d = (ox.width_m * 24.0).max(1000.0);
        let max_far_horn_d = (ox.width_m * 46.0).max(1600.0);
        let max_mid_d = (ox.width_m * 88.0).max(4400.0);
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
            return false;
        }
        let ox_c = [
            pts.iter().map(|p| p[0]).sum::<f64>() / m as f64,
            pts.iter().map(|p| p[1]).sum::<f64>() / m as f64,
        ];
        (1..live_pts.len().saturating_sub(1)).all(|k| {
            surf.dist_m(live_pts[k], ox_c) > 3200.0
                || vertex_turn_deg(surf, live_pts[k - 1], live_pts[k], live_pts[k + 1]) <= 64.0
        })
    }

    /// 6. Sweep crescent water polygon & verify post-f32 simplicity + exact disjointness from ALL rivers & polygons.
    fn sweep_disjoint_polygon(&self, ox: &ExcisedOxbow, pts: &[Point2D], existing_polys: &[ExistingPolyRing]) -> Option<(RiverWaterPolygon, ExistingPolyRing)> {
        let (surf, finalized_grid) = (self.surf, self.finalized_grid);
        let m = pts.len();
        let mut lhw = Vec::with_capacity(m);
        for k in 0..m {
            let u = k as f64 / (m - 1) as f64;
            let taper = (u * std::f64::consts::PI).sin().max(0.0).powf(0.45);
            lhw.push((ox.width_m * 0.5 * taper).max(14.0));
        }
        let blends = vec![0.0_f64; m];
        let poly = sweep_river_ribbon(surf, pts, &lhw, &lhw, &blends, 1, Vec::new())?;
        let er = ExistingPolyRing::from_f32_ring(&poly.outer_ring)?;
        if count_ring_self_intersections_f32(&er.ring) > 0 {
            return None;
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
            return None;
        }
        Some((poly, er))
    }
}

fn dist_point_to_polyline_m(surf: &HydroSurface<'_>, p: Point2D, poly: &[Point2D]) -> f64 {
    let mut best = f64::INFINITY;
    for w in poly.windows(2) {
        let q = closest_point_on_segment(p, w[0], w[1]);
        best = best.min(surf.dist_m(p, q));
    }
    best
}
