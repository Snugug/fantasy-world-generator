//! A road's crossing of a river: the bridge, and the road's way onto and off it. The bridge is
//! square to its river, or within the slight slant a masonry arch stands, and the road makes for
//! it from well back, as roads did for the bridges of the Roman, medieval and Renaissance worlds.

use super::terminal_wet_bridge::BridgeLimits;
use super::bridge_approach_curve::{
    approach_curve, back_off_to_approach_start, push_all, rejoin_after_bridge, LocalMetres,
};
use super::river_bridge_probes::{emit_smooth_dry_approach, push_pt_dedup, BridgeApproach};
use super::river_crossing_index::RiverCrossingIndex;
use crate::core::WorldState;
use crate::gen::polities::rendered_dry_land_index::{get_rendered_dry_land_index, RenderedDryLandIndex};
use crate::gen::spline::Point2D;

/// What a square crossing is laid with.
pub(super) struct CrossingCtx<'a> {
    pub state: &'a WorldState,
    pub idx: &'a RiverCrossingIndex,
    pub dense: &'a [Point2D],
    pub wet_hits: &'a [Option<super::river_crossing_index::RiverWaterHit>],
    pub min_bridge_w: f64,
    pub r: f64,
    pub m_per_deg: f64,
    pub m_lon: f64,
    pub max_w: f64,
}

/// Lays the bridge over the wet run `run` (`b0 -> b1` is the square crossing there), with the road
/// easing onto it from its own line and back to it afterwards where the two differ. Returns the index in `dense` the road goes on from.
pub(super) fn emit_crossing(
    cx: &CrossingCtx,
    clean: &mut Vec<Point2D>,
    floor: usize,
    run: (usize, usize),
    (b0, b1): (Point2D, Point2D),
) -> usize {
    let lm = LocalMetres { m_lon: cx.m_lon, m_lat: cx.m_per_deg };
    let dry_idx = get_rendered_dry_land_index(cx.state);
    let (b0, b1) = bridge_on_road_line(cx, &dry_idx, run, (b0, b1)).unwrap_or((b0, b1));
    let bdx = (b1[0] - b0[0]) * cx.m_lon;
    let bdy = (b1[1] - b0[1]) * cx.m_per_deg;
    let bl = crate::math::len2(bdx, bdy).max(1e-6);
    let along = [bdx / bl, bdy / bl];
    let (entry_dry, exit_i) = (cx.dense[run.0 - 1], run.1 + 1);
    push_pt_dedup(clean, entry_dry);
    let kept = clean.clone();
    let curved_in = back_off_to_approach_start(lm, clean, floor, b0).and_then(|(start, heading)| {
        approach_curve(lm, cx.idx, &dry_idx, (start, b0), (heading, along), cx.min_bridge_w)
    });
    match curved_in {
        Some(pts) => {
            clean.pop();
            push_all(clean, &pts);
            push_pt_dedup(clean, b0);
        }
        None => {
            *clean = kept;
            let out_in = [-along[0], -along[1]];
            emit_smooth_dry_approach(
                cx.state, cx.idx, clean,
                BridgeApproach { from_pt: entry_dry, to_pt: b0, abut_is_to: true, abut_out_dir: out_in },
                BridgeLimits { max_w: cx.max_w, min_bridge_w: cx.min_bridge_w, m_per_deg: cx.m_per_deg }, cx.r, true,
            );
        }
    }
    push_pt_dedup(clean, b1);
    // The way off the bridge is the way onto it from the far side, walked backwards.
    let dry_after = |k: usize| cx.wet_hits[k].is_none();
    let back = [-along[0], -along[1]];
    let curved_out = rejoin_after_bridge(lm, cx.dense, exit_i, dry_after, b1).and_then(|(j, heading)| {
        let ends = (cx.dense[j], b1);
        approach_curve(lm, cx.idx, &dry_idx, ends, ([-heading[0], -heading[1]], back), cx.min_bridge_w).map(|pts| (j, pts))
    });
    match curved_out {
        Some((j, mut pts)) => {
            pts.reverse();
            push_all(clean, &pts);
            j + 1
        }
        None => {
            emit_smooth_dry_approach(
                cx.state, cx.idx, clean,
                BridgeApproach { from_pt: b1, to_pt: cx.dense[exit_i], abut_is_to: false, abut_out_dir: along },
                BridgeLimits { max_w: cx.max_w, min_bridge_w: cx.min_bridge_w, m_per_deg: cx.m_per_deg }, cx.r, false,
            );
            exit_i
        }
    }
}

/// The most a bridge is turned from square to its river, in degrees. Masonry arches were built
/// square; laid in ordinary courses they stand only a slight slant, up to about 15 degrees.
const MAX_SKEW_DEG: f64 = 15.0;

/// The bridge through the middle of the square crossing `b0 -> b1` that lies along the road's line
/// (the dry point before the wet run to the dry point after it), turned from square by no more
/// than `MAX_SKEW_DEG`: its two bank ends, or `None` if a bank is not found.
fn bridge_on_road_line(
    cx: &CrossingCtx,
    dry_idx: &RenderedDryLandIndex,
    run: (usize, usize),
    (b0, b1): (Point2D, Point2D),
) -> Option<(Point2D, Point2D)> {
    let metres = |a: Point2D, b: Point2D| [(b[0] - a[0]) * cx.m_lon, (b[1] - a[1]) * cx.m_per_deg];
    let unit = |v: [f64; 2]| {
        let l = crate::math::len2(v[0], v[1]);
        (l > 1e-6).then(|| ([v[0] / l, v[1] / l], l))
    };
    let (square, span) = unit(metres(b0, b1))?;
    let (road, _) = unit(metres(cx.dense[run.0 - 1], cx.dense[run.1 + 1]))?;
    let cross = square[0] * road[1] - square[1] * road[0];
    let skew = (square[0] * road[0] + square[1] * road[1]).clamp(-1.0, 1.0).acos().min(MAX_SKEW_DEG.to_radians()) * cross.signum();
    let (sin, cos) = skew.sin_cos();
    let along = [square[0] * cos - square[1] * sin, square[0] * sin + square[1] * cos];
    let mid = [(b0[0] + b1[0]) * 0.5, (b0[1] + b1[1]) * 0.5];
    let bank = |sign: f64| {
        (1..=(span * 3.0 / 4.0) as usize).find_map(|k| {
            let d = k as f64 * 4.0 * sign;
            let p = [(mid[0] + along[0] * d / cx.m_lon) as f32 as f64, (mid[1] + along[1] * d / cx.m_per_deg) as f32 as f64];
            (dry_idx.is_dry_land(p[0], p[1]) && cx.idx.query_river_water(p[0], p[1], 2.0, cx.min_bridge_w).is_none()).then_some(p)
        })
    };
    Some((bank(-1.0)?, bank(1.0)?))
}
