//! Smoothing and densifying of a sea lane's anchor points, kept in drawn ocean throughout.

use super::build_safe_sea_coordinates::SeaLane;
use super::sea_hairpins::eliminate_offshore_hairpins;
use super::sea_loop_prune::{prune_sea_self_crossings, shortcut_ocean_anchors};
use super::sea_smooth::relax_sharp_sea_corners;
use super::segment_stays_ocean::segment_stays_ocean;
use crate::core::WorldState;
use crate::gen::spline::Point2D;

/// One pass of per-corner localized Chaikin smoothing: a single headland clip never aborts
/// smoothing on the rest of the sea lane. Returns the smoothed lane, or `None` when no corner
/// could be cut.
fn chaikin_smooth_pass(state: &WorldState, lane: &SeaLane) -> Option<SeaLane> {
    let mut next_pts: Vec<Point2D> = vec![lane.pts[0]];
    let mut next_hints: Vec<usize> = vec![lane.hints[0]];
    let mut changed = false;
    for i in 0..lane.pts.len() - 1 {
        let a = lane.pts[i];
        let b = lane.pts[i + 1];
        let h_a = lane.hints[i];
        let h_b = lane.hints[i + 1];
        let q: Point2D = [((a[0] * 0.75 + b[0] * 0.25) as f32 as f64), ((a[1] * 0.75 + b[1] * 0.25) as f32 as f64)];
        let r: Point2D = [((a[0] * 0.25 + b[0] * 0.75) as f32 as f64), ((a[1] * 0.25 + b[1] * 0.75) as f32 as f64)];
        let prev_acc = *next_pts.last().unwrap();
        if i == 0 {
            if segment_stays_ocean(state, a, r, h_a) && segment_stays_ocean(state, r, b, h_b) {
                next_pts.push(r);
                next_hints.push(h_b);
                changed = true;
            }
        } else if i == lane.pts.len() - 2 {
            if segment_stays_ocean(state, prev_acc, q, h_a) && segment_stays_ocean(state, q, b, h_b) {
                next_pts.push(q);
                next_hints.push(h_a);
                changed = true;
            } else if segment_stays_ocean(state, prev_acc, a, h_a) {
                next_pts.push(a);
                next_hints.push(h_a);
            }
        } else if segment_stays_ocean(state, prev_acc, q, h_a)
            && segment_stays_ocean(state, q, r, h_a)
            && segment_stays_ocean(state, r, b, h_b)
        {
            next_pts.push(q);
            next_pts.push(r);
            next_hints.push(h_a);
            next_hints.push(h_b);
            changed = true;
        } else if segment_stays_ocean(state, prev_acc, a, h_a) {
            next_pts.push(a);
            next_hints.push(h_a);
        }
    }
    close_smoothed_lane(state, lane, &mut next_pts, &mut next_hints);
    if !changed {
        return None;
    }
    Some(SeaLane { pts: next_pts, hints: next_hints })
}

/// Ends a smoothed lane on the original last anchor, going back through the original
/// second-to-last one when the direct way there would leave the ocean.
fn close_smoothed_lane(state: &WorldState, lane: &SeaLane, next_pts: &mut Vec<Point2D>, next_hints: &mut Vec<usize>) {
    let last_pt = *lane.pts.last().unwrap();
    let last_hint = *lane.hints.last().unwrap();
    let fallback_prev = lane.pts[lane.pts.len() - 2];
    let tail_pt = *next_pts.last().unwrap();
    if (tail_pt[0] != fallback_prev[0] || tail_pt[1] != fallback_prev[1])
        && !segment_stays_ocean(state, tail_pt, last_pt, last_hint)
    {
        next_pts.push(fallback_prev);
        next_hints.push(lane.hints[lane.hints.len() - 2]);
    }
    next_pts.push(last_pt);
    next_hints.push(last_hint);
}

/// Inserts the midpoint of every segment whose two halves stay in ocean.
fn subdivide_at_midpoints(state: &WorldState, lane: &SeaLane) -> SeaLane {
    let mut exp: Vec<Point2D> = vec![lane.pts[0]];
    let mut exp_hints: Vec<usize> = vec![lane.hints[0]];
    for i in 0..lane.pts.len() - 1 {
        let a = lane.pts[i];
        let b = lane.pts[i + 1];
        let h_a = lane.hints[i];
        let h_b = lane.hints[i + 1];
        let mid: Point2D = [(((a[0] + b[0]) * 0.5) as f32 as f64), (((a[1] + b[1]) * 0.5) as f32 as f64)];
        if segment_stays_ocean(state, a, mid, h_a) && segment_stays_ocean(state, mid, b, h_b) {
            exp.push(mid);
            exp.push(b);
            exp_hints.push(h_a);
            exp_hints.push(h_b);
        } else {
            exp.push(b);
            exp_hints.push(h_b);
        }
    }
    SeaLane { pts: exp, hints: exp_hints }
}

/// Shortcuts, smooths and densifies the anchors of a sea lane over `ocean_path_len` ocean cells,
/// removing self-crossings and offshore hairpins.
pub(super) fn refine_sea_lane(state: &WorldState, lane: &mut SeaLane, ocean_path_len: usize) {
    shortcut_ocean_anchors(state, &mut lane.pts, &mut lane.hints);
    prune_sea_self_crossings(state, &mut lane.pts, &mut lane.hints);
    for _pass in 0..3 {
        if lane.pts.len() < 3 {
            break;
        }
        let Some(smoothed) = chaikin_smooth_pass(state, lane) else { break };
        *lane = smoothed;
    }

    prune_sea_self_crossings(state, &mut lane.pts, &mut lane.hints);
    eliminate_offshore_hairpins(state, &mut lane.pts, &mut lane.hints, 85.0);
    relax_sharp_sea_corners(state, &mut lane.pts, &mut lane.hints);

    let min_ocean_pts = (ocean_path_len + 1) * 3 + 2;
    let mut sub_guard = 0;
    while lane.pts.len() < min_ocean_pts && lane.pts.len() >= 2 && {
        let g = sub_guard;
        sub_guard += 1;
        g < 5
    } {
        let exp = subdivide_at_midpoints(state, lane);
        if exp.pts.len() == lane.pts.len() {
            break;
        }
        *lane = exp;
    }

    // Midpoint subdivision preserves collinearity; re-run hairpin/corner cleanup ONLY if any
    // crossing or hairpin actually exists after subdivision.
    if prune_sea_self_crossings(state, &mut lane.pts, &mut lane.hints)
        || eliminate_offshore_hairpins(state, &mut lane.pts, &mut lane.hints, 85.0)
    {
        relax_sharp_sea_corners(state, &mut lane.pts, &mut lane.hints);
        prune_sea_self_crossings(state, &mut lane.pts, &mut lane.hints);
    }
}
