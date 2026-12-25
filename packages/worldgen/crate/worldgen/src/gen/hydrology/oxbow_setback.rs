//! Where an oxbow's crescent may lie: set back from coasts, mouths, lakes, confluences and
//! every finalized river, and beside the live channel it was cut from.

use super::oxbow_validate::OxbowSetting;
use super::oxbows_and_pruning::{vertex_turn_deg, ExcisedOxbow};
use super::terrain_surface::{closest_point_on_segment, HydroSurface};
use crate::gen::spline::Point2D;

impl OxbowSetting<'_> {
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
    pub(super) fn crescent_is_set_back(&self, pts: &[Point2D], min_clear: f64) -> bool {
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
    pub(super) fn sits_beside_live_channel(&self, ox: &ExcisedOxbow, pts: &[Point2D]) -> bool {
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
}

fn dist_point_to_polyline_m(surf: &HydroSurface<'_>, p: Point2D, poly: &[Point2D]) -> f64 {
    let mut best = f64::INFINITY;
    for w in poly.windows(2) {
        let q = closest_point_on_segment(p, w[0], w[1]);
        best = best.min(surf.dist_m(p, q));
    }
    best
}
