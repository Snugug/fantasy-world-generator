//! How one bridgehead of an urban bridge joins the streets on its bank (part of the bridge
//! connectivity guarantee): already joined, by a connector, or not at all.

use super::bridge_connectivity::{bank_has_realized_network, is_connectable_street, segment_stays_dry};
use super::raw_street_line::RawStreetLine;
use crate::gen::city::geom_helpers::{polyline_length, Pt};
use crate::gen::city::site_context::CitySiteContext;
use crate::gen::city::station_layout::on_station_footprint;

/// How a bridgehead joins the streets on its bank.
pub(super) enum BridgeheadLink {
    /// Already tightly connected to a street.
    Joined,
    /// A connector to lay from the bridgehead.
    Connector(Vec<Pt>),
    /// Unreachable or empty bank: the bridge is pruned.
    Unreachable,
}

/// The best points on the bank's streets to join a bridgehead to: reached by a dry straight line, and any.
struct BridgeheadTargets {
    best_direct: Option<(f64, Pt)>,
    best_any: Option<(f64, Pt)>,
}

/// The distance from a bridgehead to the nearest vertex of an encodable (`>= 4.0 m`) non-bridge street on its bank.
fn nearest_street_vertex_dist(ctx: &CitySiteContext, raw_lines: &[RawStreetLine], end_pt: Pt, end_comp: u16) -> f64 {
    let mut min_v_dist = f64::INFINITY;
    for line in raw_lines {
        if !is_connectable_street(line.tier) || line.pts.len() < 2 || polyline_length(&line.pts) < 4.0 {
            continue;
        }
        for &v in &line.pts {
            if end_comp > 0 && ctx.bank_grid().is_some_and(|bg| bg.component_at(v[0], v[1]) != end_comp) {
                continue;
            }
            let d = crate::math::len2(v[0] - end_pt[0], v[1] - end_pt[1]);
            if d < min_v_dist {
                min_v_dist = d;
            }
        }
    }
    min_v_dist
}

/// Scores joining the bridgehead to the nearest point of street segment a–b, keeping the best.
fn consider_bridgehead_seg(ctx: &CitySiteContext, end_pt: Pt, end_comp: u16, a: Pt, b: Pt, best: &mut BridgeheadTargets) {
    let sdx = b[0] - a[0];
    let sdy = b[1] - a[1];
    let l2 = sdx * sdx + sdy * sdy;
    let u = if l2 > 1e-6 {
        (((end_pt[0] - a[0]) * sdx + (end_pt[1] - a[1]) * sdy) / l2).clamp(0.0, 1.0)
    } else {
        0.0
    };
    let proj = [a[0] + u * sdx, a[1] + u * sdy];
    if end_comp > 0 && ctx.bank_grid().is_some_and(|bg| bg.component_at(proj[0], proj[1]) != end_comp) {
        return;
    }
    if ctx.is_in_ocean_or_lake(proj[0], proj[1]) || ctx.is_in_river(proj[0], proj[1], 0.0) {
        return;
    }
    let d = crate::math::len2(proj[0] - end_pt[0], proj[1] - end_pt[1]);
    if d > 420.0 {
        return;
    }
    let station_pen = if on_station_footprint(ctx.station.as_ref(), proj[0], proj[1], 4.0, false) {
        400.0
    } else {
        0.0
    };
    let score = d + station_pen;
    if best.best_any.is_none_or(|(bs, _)| score < bs) {
        best.best_any = Some((score, proj));
    }
    if best.best_direct.is_none_or(|(bs, _)| score < bs) && segment_stays_dry(ctx, end_pt, proj) {
        best.best_direct = Some((score, proj));
    }
}

/// The closest dry same-bank point on any encodable (`>= 4.0 m`) non-bridge street segment (or incoming
/// regional road on `end_comp`).
fn bridgehead_targets(ctx: &CitySiteContext, raw_lines: &[RawStreetLine], end_pt: Pt, end_comp: u16) -> BridgeheadTargets {
    let mut best = BridgeheadTargets { best_direct: None, best_any: None };
    for line in raw_lines {
        if !is_connectable_street(line.tier) || line.pts.len() < 2 || polyline_length(&line.pts) < 4.0 {
            continue;
        }
        for w in line.pts.windows(2) {
            consider_bridgehead_seg(ctx, end_pt, end_comp, w[0], w[1], &mut best);
        }
    }
    for road in &ctx.incoming_roads {
        for w in road.pts.windows(2) {
            consider_bridgehead_seg(ctx, end_pt, end_comp, w[0], w[1], &mut best);
        }
    }
    best
}

/// A clean 2-segment dry elbow from the bridgehead round to the target, where the straight line grazes a curving riverbank.
fn dry_elbow(ctx: &CitySiteContext, end_pt: Pt, out_dir: Pt, target: Pt) -> Option<Vec<Pt>> {
    let base_ang = f64::atan2(out_dir[1], out_dir[0]);
    for &d_out in &[18.0, 36.0, 65.0, 105.0, 155.0] {
        for &da in &[0.0_f64, 0.4, -0.4, 0.85, -0.85, 1.35, -1.35, 2.0, -2.0] {
            let a = base_ang + da;
            let mid = [end_pt[0] + a.cos() * d_out, end_pt[1] + a.sin() * d_out];
            if !ctx.is_dry(mid[0], mid[1], 1.0) {
                continue;
            }
            if segment_stays_dry(ctx, end_pt, mid) && segment_stays_dry(ctx, mid, target) {
                return Some(vec![end_pt, mid, target]);
            }
        }
    }
    None
}

/// How the bridgehead `end_pt` (the bridge running on in `out_dir`) joins the streets on its bank.
pub(super) fn bridgehead_link(ctx: &CitySiteContext, raw_lines: &[RawStreetLine], end_pt: Pt, out_dir: Pt) -> BridgeheadLink {
    if !bank_has_realized_network(ctx, raw_lines, end_pt) {
        return BridgeheadLink::Unreachable;
    }
    let end_comp = ctx.bank_grid().map_or(0, |bg| bg.component_at(end_pt[0], end_pt[1]));
    // 1. Check if already tightly connected to an encodable (`>= 4.0 m`) non-bridge street vertex (`<= 10 m`).
    let min_v_dist = nearest_street_vertex_dist(ctx, raw_lines, end_pt, end_comp);
    if min_v_dist <= 10.0 {
        return BridgeheadLink::Joined;
    }

    // 2. Find closest dry same-bank point on any encodable (`>= 4.0 m`) non-bridge street
    //    segment (or incoming regional road on `end_comp`).
    let BridgeheadTargets { best_direct, best_any } = bridgehead_targets(ctx, raw_lines, end_pt, end_comp);

    if let Some((_, target)) = best_direct {
        let d = crate::math::len2(target[0] - end_pt[0], target[1] - end_pt[1]);
        if d >= 4.5 {
            return BridgeheadLink::Connector(vec![end_pt, target]);
        }
        let ext = [end_pt[0] + out_dir[0] * 6.0, end_pt[1] + out_dir[1] * 6.0];
        return BridgeheadLink::Connector(vec![end_pt, target, ext]);
    }

    // 3. Straight line grazed a curving riverbank: try a clean 2-segment dry elbow.
    if let Some((_, target)) = best_any {
        if let Some(path) = dry_elbow(ctx, end_pt, out_dir, target) {
            return BridgeheadLink::Connector(path);
        }
    }

    // 4. Unreachable or empty far bank: prune this bridge instead of fabricating a dead-end stub!
    BridgeheadLink::Unreachable
}
