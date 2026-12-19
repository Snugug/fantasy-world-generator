//! The final approach of a tributary into its parent: which way it leaves its own course and
//! arrives at the join, the curve between the two, and the smoothing across where they meet.

use super::confluence_hydraulics::{norm2, unit_vec};
use super::river_grid::RiverSpatialGrid;
use super::terrain_surface::HydroSurface;
use crate::gen::spline::{eval_barry_goldman, Point2D};

/// The directions the approach leaves `p_anchor` and arrives at `p_join`: the tributary's own
/// heading there (from `p_before`), and the parent's downstream direction `parent_dir` turned
/// toward the tributary's side, each pulled toward the chord when it strays too far from it.
pub(super) fn approach_end_directions(
    surf: &HydroSurface<'_>,
    p_before: Point2D,
    p_anchor: Point2D,
    p_join: Point2D,
    parent_dir: [f64; 2],
    chord_dir: [f64; 2],
) -> ([f64; 2], [f64; 2]) {
    let raw_dir0 = unit_vec(surf, p_before, p_anchor);
    let dot0 = raw_dir0[0] * chord_dir[0] + raw_dir0[1] * chord_dir[1];
    let dir0 = if dot0 < 0.45 {
        norm2([raw_dir0[0] * 0.25 + chord_dir[0] * 0.75, raw_dir0[1] * 0.25 + chord_dir[1] * 0.75])
    } else {
        raw_dir0
    };

    let m_lon = surf.m_per_deg_lon(p_join[1]);
    let rel_x = (p_anchor[0] - p_join[0]) * m_lon;
    let rel_y = (p_anchor[1] - p_join[1]) * surf.m_per_deg_lat;
    let side_sign = if parent_dir[0] * rel_y - parent_dir[1] * rel_x >= 0.0 { 1.0 } else { -1.0 };
    let chord_ang = (chord_dir[0] * parent_dir[0] + chord_dir[1] * parent_dir[1]).clamp(-1.0, 1.0).acos();
    let phi_mag = (chord_ang * 0.65).clamp(20.0_f64.to_radians(), 44.0_f64.to_radians());
    let phi = -side_sign * phi_mag;
    let mut dir1 = [
        parent_dir[0] * phi.cos() - parent_dir[1] * phi.sin(),
        parent_dir[0] * phi.sin() + parent_dir[1] * phi.cos(),
    ];
    if dir1[0] * chord_dir[0] + dir1[1] * chord_dir[1] < 0.25 {
        dir1 = norm2([dir1[0] * 0.45 + chord_dir[0] * 0.55, dir1[1] * 0.45 + chord_dir[1] * 0.55]);
    }
    (dir0, dir1)
}

/// An approach from the tributary vertex `p_anchor` to the parent vertex `p_join` (vertex
/// `chosen_v` of river `parent_slot`), leaving along `dir0` and arriving along `dir1`.
pub(super) struct ConfluenceApproach<'a> {
    pub(super) surf: &'a HydroSurface<'a>,
    pub(super) grid: &'a RiverSpatialGrid,
    pub(super) p_anchor: Point2D,
    pub(super) p_join: Point2D,
    pub(super) chord_dir: [f64; 2],
    pub(super) chord_m: f64,
    pub(super) dir0: [f64; 2],
    pub(super) dir1: [f64; 2],
    pub(super) steps: usize,
    pub(super) cell: usize,
    pub(super) parent_slot: usize,
    pub(super) chosen_v: usize,
}

impl ConfluenceApproach<'_> {
    /// The points after `p_anchor` of the most curved approach that is valid, ending at
    /// `p_join`; failing all curves, the direct chord if it crosses no river.
    pub(super) fn route(&self) -> Option<Vec<Point2D>> {
        let mut best_curve: Option<Vec<Point2D>> = None;
        for &bend in &[0.28_f64, 0.18, 0.10, 0.0] {
            if let Some(curve_pts) = self.curve_with_bend(bend) {
                best_curve = Some(curve_pts);
                break;
            }
        }

        // Verified non-crossing direct chord fallback (guaranteed non-crossing by `find_non_crossing_join`).
        match best_curve {
            Some(c) => Some(c),
            None if !self.grid.crosses_any_river(self.p_anchor, self.p_join, Some(self.parent_slot), self.chosen_v) => Some(vec![self.p_join]),
            None => None,
        }
    }

    /// The approach curved by `bend` (0 = straight), or `None` if it doubles back along the
    /// chord, crosses a river, or leaves dry inland ground.
    fn curve_with_bend(&self, bend: f64) -> Option<Vec<Point2D>> {
        let (surf, p_anchor, p_join, steps) = (self.surf, self.p_anchor, self.p_join, self.steps);
        let (chord_dir, chord_m, dir0, dir1) = (self.chord_dir, self.chord_m, self.dir0, self.dir1);
        let m_lon = surf.m_per_deg_lon(p_join[1]);
        let p_m1 = surf.offset_m(
            [p_anchor[0] * 0.66 + p_join[0] * 0.34, p_anchor[1] * 0.66 + p_join[1] * 0.34],
            (dir0[0] - chord_dir[0]) * chord_m * bend,
            (dir0[1] - chord_dir[1]) * chord_m * bend,
        );
        let p_m2 = surf.offset_m(
            [p_anchor[0] * 0.30 + p_join[0] * 0.70, p_anchor[1] * 0.30 + p_join[1] * 0.70],
            (chord_dir[0] - dir1[0]) * chord_m * bend,
            (chord_dir[1] - dir1[1]) * chord_m * bend,
        );
        let ctrl = [p_anchor, p_m1, p_m2, p_join];
        let p_pre = surf.offset_m(p_anchor, -dir0[0] * chord_m * 0.3, -dir0[1] * chord_m * 0.3);
        let p_post = surf.offset_m(p_join, dir1[0] * chord_m * 0.3, dir1[1] * chord_m * 0.3);

        let mut curve_pts = Vec::with_capacity(steps);
        let mut prev_pt = p_anchor;
        let mut prev_proj = 0.0_f64;
        for s in 1..=steps {
            let cand = if s == steps {
                p_join
            } else if bend > 0.0 {
                spline_point(&ctrl, p_pre, p_post, (s as f64 / steps as f64) * 3.0)
            } else {
                let t = s as f64 / steps as f64;
                [p_anchor[0] + (p_join[0] - p_anchor[0]) * t, p_anchor[1] + (p_join[1] - p_anchor[1]) * t]
            };
            let proj = ((cand[0] - p_anchor[0]) * m_lon) * chord_dir[0]
                + ((cand[1] - p_anchor[1]) * surf.m_per_deg_lat) * chord_dir[1];
            if proj < prev_proj - 5.0 {
                return None;
            }
            prev_proj = proj;
            let seg_ignore = if s == steps { Some(self.parent_slot) } else { None };
            if self.grid.crosses_any_river(prev_pt, cand, seg_ignore, self.chosen_v) {
                return None;
            }
            if bend > 0.0 && s < steps {
                let hint = surf.nearest_cell(cand[0], cand[1], self.cell);
                if !surf.is_strictly_inland(cand, hint) {
                    return None;
                }
            }
            curve_pts.push(cand);
            prev_pt = cand;
        }
        Some(curve_pts)
    }

    /// Elevation-guarded, non-crossing smoothing across the approach junction.
    pub(super) fn smooth_junction(&self, pts: &mut Vec<Point2D>, chosen_anchor: usize) {
        let (surf, grid) = (self.surf, self.grid);
        let sm_lo = chosen_anchor.saturating_sub(10).max(1);
        let sm_hi = pts.len().saturating_sub(1);
        if sm_hi > sm_lo + 1 {
            for _ in 0..6 {
                let prev = pts.clone();
                for k in sm_lo..sm_hi {
                    let c = [
                        0.25 * prev[k - 1][0] + 0.50 * prev[k][0] + 0.25 * prev[k + 1][0],
                        0.25 * prev[k - 1][1] + 0.50 * prev[k][1] + 0.25 * prev[k + 1][1],
                    ];
                    let hint = surf.nearest_cell(c[0], c[1], self.cell);
                    let h_prev = surf.sample_elev(prev[k][0], prev[k][1]);
                    let next_ignore = if k + 1 == sm_hi { Some(self.parent_slot) } else { None };
                    if surf.is_strictly_inland(c, hint)
                        && surf.sample_elev(c[0], c[1]) <= h_prev + 0.6
                        && !grid.crosses_any_river(pts[k - 1], c, None, 0)
                        && !grid.crosses_any_river(c, prev[k + 1], next_ignore, self.chosen_v)
                    {
                        pts[k] = c;
                    }
                }
            }
        }
    }
}

/// The point at `u_total` in `[0, 3)` along the three-span centripetal Catmull-Rom spline
/// through `ctrl`, with `p_pre` and `p_post` as its outer control points.
fn spline_point(ctrl: &[Point2D; 4], p_pre: Point2D, p_post: Point2D, u_total: f64) -> Point2D {
    let seg = (u_total.floor() as usize).min(2);
    let local_t = (u_total - seg as f64).clamp(0.0, 1.0);
    let c0 = if seg == 0 { p_pre } else { ctrl[seg - 1] };
    let c1 = ctrl[seg];
    let c2 = ctrl[seg + 1];
    let c3 = if seg == 2 { p_post } else { ctrl[seg + 2] };
    eval_barry_goldman(c0, c1, c2, c3, local_t)
}
