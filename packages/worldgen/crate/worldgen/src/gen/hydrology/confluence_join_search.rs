//! Search for where on its parent a tributary joins, and from which of its own vertices the
//! final approach starts, so that the straight chord between the two crosses no river.

use super::confluence_hydraulics::{parent_tangent, unit_vec};
use super::river_grid::RiverSpatialGrid;
use super::terrain_surface::HydroSurface;
use crate::gen::spline::Point2D;

/// The best `(tributary anchor vertex, parent join vertex)` whose chord crosses no river:
/// an acute downstream join near `raw_v_idx` if there is one, else the best join anywhere.
#[allow(clippy::too_many_arguments)]
pub(super) fn find_non_crossing_join(
    surf: &HydroSurface<'_>,
    grid: &RiverSpatialGrid,
    parent_pt: &impl Fn(usize) -> Point2D,
    pv_count: usize,
    pv_max: usize,
    parent_slot: usize,
    raw_v_idx: usize,
    pts: &[Point2D],
    target_angle_deg: f64,
) -> Option<(usize, usize)> {
    let search = JoinSearch { surf, grid, parent_pt, pv_count, pv_max, parent_slot, raw_v_idx, pts, target_angle_deg };
    if let Some(join) = search.acute_join_near_hint() {
        return Some(join);
    }
    search.any_non_crossing_join()
}

/// The tributary, its parent, and the join the search aims for.
struct JoinSearch<'a, F: Fn(usize) -> Point2D> {
    surf: &'a HydroSurface<'a>,
    grid: &'a RiverSpatialGrid,
    parent_pt: &'a F,
    pv_count: usize,
    pv_max: usize,
    parent_slot: usize,
    raw_v_idx: usize,
    pts: &'a [Point2D],
    target_angle_deg: f64,
}

impl<F: Fn(usize) -> Point2D> JoinSearch<'_, F> {
    /// The parent vertex `cand_v` and the angle in degrees between the chord from `p_anchor`
    /// to it and the parent's downstream direction there.
    fn join_angle_deg(&self, p_anchor: Point2D, cand_v: usize) -> (Point2D, f64) {
        let p_join = (self.parent_pt)(cand_v);
        let p_dir = parent_tangent(self.surf, self.parent_pt, self.pv_count, cand_v);
        let chord_dir = unit_vec(self.surf, p_anchor, p_join);
        let angle_deg = (chord_dir[0] * p_dir[0] + chord_dir[1] * p_dir[1]).clamp(-1.0, 1.0).acos().to_degrees();
        (p_join, angle_deg)
    }

    /// The best-scoring join at `8..=74` degrees, at or a little downstream of the hinted parent
    /// vertex, trying a few anchors back from the tributary's tip.
    fn acute_join_near_hint(&self) -> Option<(usize, usize)> {
        let (pts, pv_max, raw_v_idx) = (self.pts, self.pv_max, self.raw_v_idx);
        let n = pts.len();
        let base_back = ((n * 2) / 5).clamp(4, 34).min(n - 3);
        let max_back = ((n * 2) / 3).max(base_back).min(n - 3);
        let back_steps = [
            base_back,
            ((base_back + max_back) / 2).min(max_back),
            max_back,
            (base_back / 2).max(3).min(n - 3),
            2.min(n - 2),
            1.min(n - 2),
            0,
        ];

        let mut best: Option<(f64, usize, usize)> = None;
        for &ab in &back_steps {
            let anchor_idx = (n - 1).saturating_sub(ab).max(1);
            let p_anchor = pts[anchor_idx];
            let max_slide = pv_max.min(raw_v_idx + 85);
            for cand_v in raw_v_idx.max(1)..=max_slide {
                let (p_join, angle_deg) = self.join_angle_deg(p_anchor, cand_v);
                if !(8.0..=74.0).contains(&angle_deg) {
                    continue;
                }
                let score = (angle_deg - self.target_angle_deg).abs()
                    + (cand_v - raw_v_idx) as f64 * 0.45
                    + ab.abs_diff(base_back) as f64 * 0.35;
                // The crossing test is the costly one: only a join that would win is tested.
                if best.is_none_or(|(bs, _, _)| score < bs)
                    && !self.grid.crosses_any_river(p_anchor, p_join, Some(self.parent_slot), cand_v)
                {
                    best = Some((score, anchor_idx, cand_v));
                }
            }
            if best.is_some_and(|(bs, _, _)| bs < 28.0) {
                break;
            }
        }
        best.map(|(_, a, v)| (a, v))
    }

    /// Wider non-crossing search across full `[1..=pv_max]` and anchors from tip back to 1.
    fn any_non_crossing_join(&self) -> Option<(usize, usize)> {
        let (surf, pts) = (self.surf, self.pts);
        let n = pts.len();
        for &max_ang in &[79.0_f64, 180.0] {
            let mut fallback: Option<(f64, usize, usize)> = None;
            for anchor_idx in (1..n).rev() {
                let p_anchor = pts[anchor_idx];
                for cand_v in 1..=self.pv_max {
                    let (p_join, angle_deg) = self.join_angle_deg(p_anchor, cand_v);
                    if angle_deg > max_ang {
                        continue;
                    }
                    let dist_pen = surf.dist_m(p_anchor, p_join) / 600.0;
                    let score = (angle_deg - self.target_angle_deg).abs() + dist_pen + (cand_v.abs_diff(self.raw_v_idx) as f64) * 0.25;
                    if fallback.is_none_or(|(bs, _, _)| score < bs)
                        && !self.grid.crosses_any_river(p_anchor, p_join, Some(self.parent_slot), cand_v)
                    {
                        fallback = Some((score, anchor_idx, cand_v));
                    }
                }
                if fallback.is_some() && max_ang <= 79.0 && anchor_idx + 12 < n {
                    break;
                }
            }
            if let Some((_, a, v)) = fallback {
                return Some((a, v));
            }
        }
        None
    }
}
