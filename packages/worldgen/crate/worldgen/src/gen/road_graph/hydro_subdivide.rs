//! Dense subdivision of land-route segments near river water and waterfalls, so the crossing
//! passes see every vertex that enters the water.

use super::river_bridge_probes::push_pt_dedup;
use super::river_crossing_index::RiverCrossingIndex;
use crate::core::geo::haversine_meters;
use crate::gen::spline::Point2D;

/// Subdivides every segment that comes near river water or a waterfall into pieces of about
/// `step_target_m`, so no crossing can hide between two dry vertices.
pub(crate) fn subdivide_near_hydro(
    pts: &[Point2D],
    idx: &RiverCrossingIndex,
    r: f64,
    min_bridge_w: f64,
    step_target_m: f64,
) -> Vec<Point2D> {
    let mut dense: Vec<Point2D> = Vec::with_capacity(pts.len() * 2);
    push_pt_dedup(&mut dense, pts[0]);
    for w in pts.windows(2) {
        push_subdivided(&mut dense, w[0], w[1], idx, r, min_bridge_w, step_target_m);
    }
    dense
}

/// Most pieces one segment is cut into at a time. A longer segment is cut into this many pieces
/// and each piece is checked and cut again, so only the stretch near the water gets fine.
const MAX_PIECES: usize = 64;

/// Appends segment `[a, b]` (without `a`) to `dense`, subdivided where it nears hydrography.
fn push_subdivided(
    dense: &mut Vec<Point2D>,
    a: Point2D,
    b: Point2D,
    idx: &RiverCrossingIndex,
    r: f64,
    min_bridge_w: f64,
    step_target_m: f64,
) {
    let len_m = haversine_meters(a[0], a[1], b[0], b[1], r);
    let mid: Point2D = [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5];
    let needs_fine = len_m > step_target_m * 1.4
        && ((idx.seg_bbox_hits_hydro(a, b, 40.0, min_bridge_w)
            && idx.query_river_water(mid[0], mid[1], len_m * 0.55, min_bridge_w).is_some())
            || idx.segment_near_waterfall(a, b, 120.0));
    if !needs_fine {
        push_pt_dedup(dense, b);
        return;
    }
    let wanted = (len_m / step_target_m).ceil() as usize;
    let steps = wanted.clamp(2, MAX_PIECES);
    let at = |t: f64| [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    for s in 1..=steps {
        let p = at(s as f64 / steps as f64);
        if wanted > MAX_PIECES {
            push_subdivided(dense, at((s - 1) as f64 / steps as f64), p, idx, r, min_bridge_w, step_target_m);
        } else {
            push_pt_dedup(dense, p);
        }
    }
}
