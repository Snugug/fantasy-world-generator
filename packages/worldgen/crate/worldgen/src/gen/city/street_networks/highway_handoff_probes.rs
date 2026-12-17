//! Geometry & route-collection helpers for post-`urban_pad` regional highway handoffs.

use crate::core::{
    lon_lat_to_local_meters, CityStreetTier, LandRouteSurface, RouteMedium,
};
use crate::gen::city::geom_helpers::{point_in_poly, ring_bbox, Pt};
use crate::gen::city::site_context::CitySiteContext;
use rustc_hash::FxHashSet;

#[inline]
pub(super) fn is_handoff_street(tier: CityStreetTier) -> bool {
    !matches!(tier, CityStreetTier::RailSpur | CityStreetTier::Subterranean)
}

pub(super) fn pt_ok_dry(ctx: &CitySiteContext, ponds: &[Vec<Pt>], p: Pt) -> bool {
    !ctx.is_in_ocean_or_lake(p[0], p[1])
        && !ctx.is_in_river(p[0], p[1], 0.0)
        && ctx.is_on_allowed_bank(p[0], p[1])
        && !ponds.iter().any(|pr| point_in_poly(p[0], p[1], pr))
}

pub(super) fn seg_ok_dry(ctx: &CitySiteContext, ponds: &[Vec<Pt>], a: Pt, b: Pt) -> bool {
    let d = crate::math::len2(b[0] - a[0], b[1] - a[1]);
    let steps = ((d / 10.0).ceil() as usize).clamp(2, 48);
    for s in 1..steps {
        let t = s as f64 / steps as f64;
        if !pt_ok_dry(ctx, ponds, [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]) {
            return false;
        }
    }
    true
}

/// Walks along `pts` from `(seg_idx, p_start)` in direction `forward` up to `max_dist_m`, staying
/// strictly dry on allowed land and outside ponds.
pub(super) fn walk_along_road_dry(
    ctx: &CitySiteContext,
    ponds: &[Vec<Pt>],
    pts: &[Pt],
    seg_idx: usize,
    p_start: Pt,
    forward: bool,
    max_dist_m: f64,
) -> Vec<Pt> {
    let mut out = vec![p_start];
    let mut rem = max_dist_m;
    let mut cur = p_start;
    let mut next_v: isize = if forward { seg_idx as isize + 1 } else { seg_idx as isize };
    while rem > 0.5 && next_v >= 0 && (next_v as usize) < pts.len() {
        let tgt = pts[next_v as usize];
        let seg_len = crate::math::len2(tgt[0] - cur[0], tgt[1] - cur[1]);
        if seg_len < 1e-4 {
            next_v += if forward { 1 } else { -1 };
            continue;
        }
        let take = seg_len.min(rem);
        let steps = ((take / 6.0).ceil() as usize).clamp(1, 32);
        let mut last_ok = cur;
        let mut hit_blocked = false;
        for s in 1..=steps {
            let frac = (take * (s as f64 / steps as f64)) / seg_len;
            let cand = [cur[0] + (tgt[0] - cur[0]) * frac, cur[1] + (tgt[1] - cur[1]) * frac];
            if pt_ok_dry(ctx, ponds, cand) {
                last_ok = cand;
            } else {
                hit_blocked = true;
                break;
            }
        }
        if crate::math::len2(last_ok[0] - cur[0], last_ok[1] - cur[1]) >= 0.5 {
            out.push(last_ok);
        }
        if hit_blocked || take < seg_len - 1e-4 {
            break;
        }
        rem -= take;
        cur = tgt;
        next_v += if forward { 1 } else { -1 };
    }
    out
}

pub(super) fn nearest_urban_street_snap(
    ctx: &CitySiteContext,
    ponds: &[Vec<Pt>],
    decoded_streets: &[(CityStreetTier, Vec<Pt>)],
    p: Pt,
    max_search_m: f64,
) -> (f64, Option<Pt>, Option<Pt>) {
    let comp = ctx.bank_grid().map_or(0, |bg| bg.component_at(p[0], p[1]));
    let mut min_any_d = f64::INFINITY;
    let mut best_direct: Option<(f64, Pt)> = None;
    let mut best_any: Option<(f64, Pt)> = None;
    for (tier, pts) in decoded_streets {
        if !is_handoff_street(*tier) || pts.len() < 2 {
            continue;
        }
        for w in pts.windows(2) {
            let (a, b) = (w[0], w[1]);
            let dx = b[0] - a[0];
            let dy = b[1] - a[1];
            let l2 = dx * dx + dy * dy;
            let u = if l2 > 1e-6 { (((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2).clamp(0.0, 1.0) } else { 0.0 };
            let proj = [a[0] + u * dx, a[1] + u * dy];
            let d = crate::math::len2(proj[0] - p[0], proj[1] - p[1]);
            if d < min_any_d {
                min_any_d = d;
            }
            if d > max_search_m || *tier == CityStreetTier::Bridge {
                continue;
            }
            if comp > 0 && ctx.bank_grid().is_some_and(|bg| bg.component_at(proj[0], proj[1]) != comp) {
                continue;
            }
            if !pt_ok_dry(ctx, ponds, proj) {
                continue;
            }
            if best_any.is_none_or(|(bd, _)| d < bd) {
                best_any = Some((d, proj));
            }
            if best_direct.is_none_or(|(bd, _)| d < bd) && seg_ok_dry(ctx, ponds, p, proj) {
                best_direct = Some((d, proj));
            }
        }
    }
    (min_any_d, best_direct.map(|(_, q)| q), best_any.map(|(_, q)| q))
}

pub(super) fn find_dry_elbow(ctx: &CitySiteContext, ponds: &[Vec<Pt>], a: Pt, b: Pt) -> Option<Pt> {
    let dx = b[0] - a[0];
    let dy = b[1] - a[1];
    let l = crate::math::len2(dx, dy).max(1.0);
    let (nx, ny) = (-dy / l, dx / l);
    let (mx, my) = ((a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5);
    for &off in &[18.0, 38.0, 72.0, 120.0, 180.0] {
        for sgn in [1.0, -1.0] {
            let wp = [mx + nx * off * sgn, my + ny * off * sgn];
            if pt_ok_dry(ctx, ponds, wp) && seg_ok_dry(ctx, ponds, a, wp) && seg_ok_dry(ctx, ponds, wp, b) {
                return Some(wp);
            }
        }
    }
    None
}

/// Collects every regional `Land` route polyline (from `ctx.incoming_roads` plus any passing route
/// whose bounding box overlaps `pad_poly`) in local city meters.
pub(super) fn collect_pad_crossing_roads(ctx: &CitySiteContext, pad_poly: &[Pt]) -> Vec<(Vec<Pt>, f64)> {
    let mut roads: Vec<(Vec<Pt>, f64)> = Vec::with_capacity(ctx.incoming_roads.len() + 4);
    let mut seen: FxHashSet<u32> = FxHashSet::default();
    for r in &ctx.incoming_roads {
        seen.insert(r.route_id);
        if r.pts.len() >= 2 {
            roads.push((r.pts.clone(), r.width_m));
        }
    }
    let [bx0, by0, bx1, by1] = ring_bbox(pad_poly);
    let pad_r = 60.0;
    let sett = ctx.settlement;
    let planet_r = ctx.state.meta.planet_radius_meters;
    let m_lat = std::f64::consts::PI * planet_r / 180.0;
    let m_lon = m_lat * (sett.lat * std::f64::consts::PI / 180.0).cos().max(0.1);
    let min_lon = sett.lon + (bx0 - pad_r) / m_lon;
    let max_lon = sett.lon + (bx1 + pad_r) / m_lon;
    let min_lat = sett.lat + (by0 - pad_r) / m_lat;
    let max_lat = sett.lat + (by1 + pad_r) / m_lat;

    let all_routes = ctx.state.routes.iter().chain(ctx.state.rural_routes.iter().flatten());
    for rt in all_routes {
        if rt.medium != RouteMedium::Land || seen.contains(&rt.id) || rt.coordinates.len() < 4 {
            continue;
        }
        let n = rt.coordinates.len() >> 1;
        let overlaps = (0..n - 1).any(|i| {
            let x0 = rt.coordinates[i * 2] as f64;
            let y0 = rt.coordinates[i * 2 + 1] as f64;
            let x1 = rt.coordinates[(i + 1) * 2] as f64;
            let y1 = rt.coordinates[(i + 1) * 2 + 1] as f64;
            x0.max(x1) >= min_lon && x0.min(x1) <= max_lon && y0.max(y1) >= min_lat && y0.min(y1) <= max_lat
        });
        if !overlaps {
            continue;
        }
        let local: Vec<Pt> = (0..n)
            .map(|i| {
                lon_lat_to_local_meters(
                    sett.lon,
                    sett.lat,
                    rt.coordinates[i * 2] as f64,
                    rt.coordinates[i * 2 + 1] as f64,
                    planet_r,
                )
            })
            .collect();
        let w = match rt.surface.unwrap_or(LandRouteSurface::PavedRoad) {
            LandRouteSurface::PavedRoad => 12.0,
            LandRouteSurface::UnpavedRoad => 7.5,
            LandRouteSurface::Trail => 4.5,
        };
        roads.push((local, w));
    }
    roads
}
