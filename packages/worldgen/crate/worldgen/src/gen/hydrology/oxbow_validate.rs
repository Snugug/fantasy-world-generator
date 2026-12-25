//! Strict alluvial crescent oxbow validation & polygon sweeping (`oxbow_validate.rs`).
//! Guarantees genuine open C-crescents (`chord_ratio ∈ [0.18, 0.58]`, smooth single-lobe curvature,
//! `max_vertex_turn <= 26°`, `|ΣΔθ| ∈ [135°, 270°]`), coastal/mouth/confluence setback, and exact
//! post-sweep disjointness against EVERY river stem, channel, and water polygon in the world.

use super::bank_cleanup::count_ring_self_intersections_f32;
use super::bank_polygons::{point_in_ring, sweep_river_ribbon};
use super::oxbow_crescent::{fit_smooth_crescent_bezier, strip_inflection_tails, validate_single_lobe_curvature};
use super::oxbows_and_pruning::{uniform_centripetal_resample, ExcisedOxbow};
use super::river_grid::RiverSpatialGrid;
use super::sweep_intersect::{find_first_open_crossing, rings_edges_intersect_sweep};
use super::terrain_surface::HydroSurface;
use crate::core::{River, RiverWaterPolygon};
use crate::gen::spline::Point2D;
use rayon::prelude::*;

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

/// A crescent water polygon that passed every check of its own, with its ring for overlap checks.
pub(super) type Crescent = (RiverWaterPolygon, ExistingPolyRing);

/// How many excised loops of a river are worked into crescents at once, and the most crescents a
/// river keeps: a river's newest loops are always all tried up to this many.
const OXBOWS_PER_RIVER: usize = 4;

/// The river an oxbow was cut from and everything its crescent must keep clear of.
pub(super) struct OxbowSetting<'a> {
    pub(super) surf: &'a HydroSurface<'a>,
    pub(super) live_pts: &'a [Point2D],
    pub(super) finalized_grid: &'a RiverSpatialGrid,
    pub(super) ocean_mouths: &'a [Point2D],
    pub(super) confluences: &'a [Point2D],
    pub(super) lake_wids: Vec<i32>,
    pub(super) own_ocean_mouth: Option<Point2D>,
    pub(super) mouth_excl_m: f64,
}

impl<'a> OxbowSetting<'a> {
    /// The setting of the river whose finalized course is `live_pts`, among the world's
    /// `(ocean mouths, confluences)`.
    pub(super) fn new(
        surf: &'a HydroSurface<'a>,
        live_pts: &'a [Point2D],
        finalized_grid: &'a RiverSpatialGrid,
        (ocean_mouths, confluences): (&'a [Point2D], &'a [Point2D]),
        mouth_wid: i32,
        estuary_lb: f64,
    ) -> Self {
        let lake_wids: Vec<i32> = surf
            .state
            .waterbodies
            .iter()
            .filter(|wb| wb.id >= 1 && !wb.polygon_rings.is_empty())
            .map(|wb| wb.id as i32)
            .collect();
        let own_ocean_mouth = if mouth_wid == 0 { live_pts.last().copied() } else { None };
        let mouth_excl_m = estuary_lb.max(6000.0);
        OxbowSetting { surf, live_pts, finalized_grid, ocean_mouths, confluences, lake_wids, own_ocean_mouth, mouth_excl_m }
    }

    /// The crescents of the river's newest loops (the last of `oxbows`), newest first: the ones
    /// `keep_disjoint` starts from. They depend on nothing another river's oxbows decide.
    pub(super) fn newest_crescents(&self, oxbows: &[ExcisedOxbow]) -> Vec<Option<Crescent>> {
        oxbows.rchunks(OXBOWS_PER_RIVER).next().map(|newest| self.crescents(newest)).unwrap_or_default()
    }

    /// The crescent of each loop of `oxbows`, last first.
    fn crescents(&self, oxbows: &[ExcisedOxbow]) -> Vec<Option<Crescent>> {
        oxbows.par_iter().rev().map(|ox| self.crescent_polygon(ox)).collect()
    }

    /// Sweeps genuinely excised fine-scale alluvial horseshoe loops into validated crescent oxbow
    /// polygons guaranteed disjoint from ALL rivers, channels, shorelines, and water polygons:
    /// the river's loops newest first (`newest` being `newest_crescents(oxbows)`), keeping each
    /// crescent that overlaps none of `existing_polys` and adding it to them, up to
    /// `OXBOWS_PER_RIVER`.
    pub(super) fn keep_disjoint(
        &self,
        oxbows: &[ExcisedOxbow],
        newest: Vec<Option<Crescent>>,
        existing_polys: &mut Vec<ExistingPolyRing>,
    ) -> Vec<RiverWaterPolygon> {
        let mut polys = Vec::new();
        let mut newest = Some(newest);
        for older in oxbows.rchunks(OXBOWS_PER_RIVER) {
            let crescents = newest.take().unwrap_or_else(|| self.crescents(older));
            for (poly, er) in crescents.into_iter().flatten() {
                if polys.len() >= OXBOWS_PER_RIVER {
                    return polys;
                }
                if !existing_polys.iter().any(|other| er.overlaps(other)) {
                    existing_polys.push(er);
                    polys.push(poly);
                }
            }
            if polys.len() >= OXBOWS_PER_RIVER {
                break;
            }
        }
        polys
    }
}

impl OxbowSetting<'_> {
    /// The validated crescent water polygon for one excised loop, with its ring for later
    /// overlap checks; `None` if the loop fails any check of its own.
    fn crescent_polygon(&self, ox: &ExcisedOxbow) -> Option<Crescent> {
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
        self.sweep_clear_polygon(ox, &pts)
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

    /// 6. Sweep crescent water polygon & verify post-f32 simplicity + exact disjointness from ALL rivers.
    fn sweep_clear_polygon(&self, ox: &ExcisedOxbow, pts: &[Point2D]) -> Option<Crescent> {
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
        ring_clear_ok.then_some((poly, er))
    }
}
