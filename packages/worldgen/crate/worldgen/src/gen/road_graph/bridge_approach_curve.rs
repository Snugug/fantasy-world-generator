//! The curve a road follows between its own line and a bridge head that stands aside of it: one
//! easing that starts far enough back to be a gentle swing, leaves the road's line without a
//! corner and runs straight onto the bridge.

use super::river_bridge_probes::push_pt_dedup;
use super::river_crossing_index::RiverCrossingIndex;
use crate::gen::polities::rendered_dry_land_index::RenderedDryLandIndex;
use crate::gen::spline::Point2D;

/// Metres of road given to each metre the bridge head stands aside of the road's line.
const RUN_PER_SIDE_M: f64 = 10.0;
/// The road's last straight metres onto a bridge.
const HEAD_STRAIGHT_M: f64 = 15.0;
/// The spacing of the points an approach is drawn with, in metres.
const EASE_STEP_M: f64 = 12.0;

/// Metres per degree of longitude and of latitude where an approach is drawn.
#[derive(Clone, Copy)]
pub(crate) struct LocalMetres {
    pub m_lon: f64,
    pub m_lat: f64,
}

impl LocalMetres {
    fn vec(self, a: Point2D, b: Point2D) -> [f64; 2] {
        [(b[0] - a[0]) * self.m_lon, (b[1] - a[1]) * self.m_lat]
    }
    fn dist(self, a: Point2D, b: Point2D) -> f64 {
        let v = self.vec(a, b);
        crate::math::len2(v[0], v[1])
    }
    /// The unit direction from `a` to `b`, if they are apart.
    fn dir(self, a: Point2D, b: Point2D) -> Option<[f64; 2]> {
        let v = self.vec(a, b);
        let l = crate::math::len2(v[0], v[1]);
        (l > 1e-6).then(|| [v[0] / l, v[1] / l])
    }
}

/// How far from the bridge head `abut` the road is left for its approach: `RUN_PER_SIDE_M` for
/// each metre `abut` stands aside of the road's line through `on_road` along `heading`.
fn reach_m(lm: LocalMetres, on_road: Point2D, heading: [f64; 2], abut: Point2D) -> f64 {
    let v = lm.vec(on_road, abut);
    RUN_PER_SIDE_M * (v[0] * heading[1] - v[1] * heading[0]).abs()
}

/// Takes the road already laid in `clean` back (never past `floor`) to where its approach to the
/// bridge head `abut` starts. Returns that point and the road's heading there.
pub(crate) fn back_off_to_approach_start(
    lm: LocalMetres,
    clean: &mut Vec<Point2D>,
    floor: usize,
    abut: Point2D,
) -> Option<(Point2D, [f64; 2])> {
    let n = clean.len();
    if n < floor + 2 {
        return None;
    }
    let reach = reach_m(lm, clean[n - 1], lm.dir(clean[n - 2], clean[n - 1])?, abut);
    while clean.len() > floor + 2 && lm.dist(clean[clean.len() - 1], abut) < reach {
        clean.pop();
    }
    let n = clean.len();
    Some((clean[n - 1], lm.dir(clean[n - 2], clean[n - 1])?))
}

/// The index in `dense` (from `first`, while `usable(index)` holds) where the road is rejoined
/// after the bridge head `abut`, and the road's heading there.
pub(crate) fn rejoin_after_bridge(
    lm: LocalMetres,
    dense: &[Point2D],
    first: usize,
    usable: impl Fn(usize) -> bool,
    abut: Point2D,
) -> Option<(usize, [f64; 2])> {
    if first + 1 >= dense.len() || !usable(first + 1) {
        return None;
    }
    let reach = reach_m(lm, dense[first], lm.dir(dense[first], dense[first + 1])?, abut);
    let mut j = first;
    while j + 2 < dense.len() && usable(j + 2) && lm.dist(dense[j], abut) < reach {
        j += 1;
    }
    Some((j, lm.dir(dense[j], dense[j + 1])?))
}

/// The road from `start` (where it heads `heading`) to the bridge head, in metres with the bridge
/// head at the origin and the bridge leaving it along `along`: one easing curve that leaves
/// `start` along the road and runs the last `HEAD_STRAIGHT_M` straight onto the bridge. `start` is
/// the first point; the bridge head is not included.
fn approach_in_metres(start: [f64; 2], heading: [f64; 2], along: [f64; 2]) -> Option<Vec<[f64; 2]>> {
    let to_head = crate::math::len2(start[0], start[1]);
    let lead = HEAD_STRAIGHT_M.min(to_head * 0.25);
    let end = [-along[0] * lead, -along[1] * lead];
    let span = crate::math::len2(end[0] - start[0], end[1] - start[1]);
    if span < 1.0 {
        return None;
    }
    let arm = span / 3.0;
    let c1 = [start[0] + heading[0] * arm, start[1] + heading[1] * arm];
    let c2 = [end[0] - along[0] * arm, end[1] - along[1] * arm];
    let steps = ((span / EASE_STEP_M).ceil() as usize).max(2);
    let mut out = vec![start];
    for s in 1..=steps {
        let t = s as f64 / steps as f64;
        let u = 1.0 - t;
        let w = [u * u * u, 3.0 * u * u * t, 3.0 * u * t * t, t * t * t];
        out.push([
            w[0] * start[0] + w[1] * c1[0] + w[2] * c2[0] + w[3] * end[0],
            w[0] * start[1] + w[1] * c1[1] + w[2] * c2[1] + w[3] * end[1],
        ]);
    }
    Some(out)
}

/// The road's points from `start` (heading `heading`) to the bridge head `abut`, which the bridge
/// leaves along `along`; `None` if any of them is not on dry land. See `approach_in_metres`.
pub(crate) fn approach_curve(
    lm: LocalMetres,
    idx: &RiverCrossingIndex,
    dry_idx: &RenderedDryLandIndex,
    (start, abut): (Point2D, Point2D),
    (heading, along): ([f64; 2], [f64; 2]),
    min_bridge_w: f64,
) -> Option<Vec<Point2D>> {
    let pts = approach_in_metres(lm.vec(abut, start), heading, along)?;
    pts.into_iter()
        .map(|m| {
            let p = [(abut[0] + m[0] / lm.m_lon) as f32 as f64, (abut[1] + m[1] / lm.m_lat) as f32 as f64];
            (dry_idx.is_dry_land(p[0], p[1]) && idx.query_river_water(p[0], p[1], 4.0, min_bridge_w).is_none()).then_some(p)
        })
        .collect()
}

/// Appends `pts` to `out`.
pub(crate) fn push_all(out: &mut Vec<Point2D>, pts: &[Point2D]) {
    for &p in pts {
        push_pt_dedup(out, p);
    }
}
