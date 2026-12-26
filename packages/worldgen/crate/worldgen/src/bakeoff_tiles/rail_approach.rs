//! Splices Rust's authoritative solved `CityRailApproach` curve onto a macro `rails` or
//! `rail-services` polyline inside an active city's approach zone, matching `apply-rail-approach.ts`.

use super::macro_adjust::{CityHubAdjustCtx, ThroatBetween};
use super::macro_clip::min_dist_sq_polyline_to_point;
use crate::core::city_geometry::{CityRailApproach, RealizedSettlementGeometry};
use crate::math::len2;

fn push_unique(out: &mut Vec<[f64; 2]>, pt: [f64; 2]) {
    if let Some(&last) = out.last() {
        if (last[0] - pt[0]).abs() + (last[1] - pt[1]).abs() < 1e-5 {
            return;
        }
    }
    out.push(pt);
}

fn closest_on_polyline(run: &[[f64; 2]], px: f64, py: f64) -> (usize, [f64; 2], f64) {
    let (mut best_seg, mut best_pt, mut best_d2) = (0usize, run[0], f64::INFINITY);
    for (i, w) in run.windows(2).enumerate() {
        let (ax, ay) = (w[0][0], w[0][1]);
        let (dx, dy) = (w[1][0] - ax, w[1][1] - ay);
        let len_sq = dx * dx + dy * dy;
        let t = if len_sq > 1e-12 { (((px - ax) * dx + (py - ay) * dy) / len_sq).clamp(0.0, 1.0) } else { 0.0 };
        let q = [ax + dx * t, ay + dy * t];
        let d2 = (q[0] - px).powi(2) + (q[1] - py).powi(2);
        if d2 < best_d2 {
            best_seg = i; best_pt = q; best_d2 = d2;
        }
    }
    (best_seg, best_pt, best_d2)
}

/// A solved approach in the city's space: its points, the hub point beyond it, whether it reaches
/// the throat, and what is drawn between throat and hub.
#[derive(Clone, Copy)]
struct ApproachIntoHub<'p> {
    app_pts: &'p [[f64; 2]],
    hub_pt: [f64; 2],
    reaches_throat: bool,
    between: ThroatBetween,
}

fn build_spliced(
    start_is_station: bool,
    prefix: &[[f64; 2]],
    suffix: &[[f64; 2]],
    into_hub: ApproachIntoHub<'_>,
    through: &mut Vec<Vec<[f64; 2]>>,
) -> Vec<[f64; 2]> {
    let ApproachIntoHub { app_pts, hub_pt, reaches_throat, between } = into_hub;
    let mut out = Vec::with_capacity(prefix.len() + app_pts.len() + suffix.len());
    if start_is_station {
        if reaches_throat && between == ThroatBetween::Keep {
            push_unique(&mut out, hub_pt);
        } else if reaches_throat && between == ThroatBetween::Fade {
            through.push(vec![hub_pt, *app_pts.last().unwrap()]);
        }
        for &p in app_pts.iter().rev() { push_unique(&mut out, p); }
        for &p in suffix.iter().skip(1) { push_unique(&mut out, p); }
    } else {
        for &p in prefix.iter().take(prefix.len().saturating_sub(1)) { push_unique(&mut out, p); }
        for &p in app_pts { push_unique(&mut out, p); }
        if reaches_throat && between == ThroatBetween::Keep {
            push_unique(&mut out, hub_pt);
        } else if reaches_throat && between == ThroatBetween::Fade {
            through.push(vec![*app_pts.last().unwrap(), hub_pt]);
        }
    }
    out
}

/// Where an approach leaves the open line and where it ends at the station, with the tolerance a run
/// must come within.
#[derive(Clone, Copy)]
struct SpliceTarget {
    splice_pt: [f64; 2],
    end_pt: [f64; 2],
    tol: f64,
}

fn approach_for_run_short_of_splice(
    run: &[[f64; 2]],
    approach: &CityRailApproach,
    city: &CityHubAdjustCtx,
    target: SpliceTarget,
    into_hub: ApproachIntoHub<'_>,
    is_service: bool,
    through: &mut Vec<Vec<[f64; 2]>>,
) -> Option<Vec<[f64; 2]>> {
    let SpliceTarget { splice_pt, end_pt, tol } = target;
    let ApproachIntoHub { app_pts, hub_pt, reaches_throat, between } = into_hub;
    if !is_service {
        let sp_dist = len2(splice_pt[0] - city.origin_x, splice_pt[1] - city.origin_y);
        let d0 = len2(run[0][0] - city.origin_x, run[0][1] - city.origin_y);
        let d1 = len2(run[run.len() - 1][0] - city.origin_x, run[run.len() - 1][1] - city.origin_y);
        return if d0.max(d1) < sp_dist + tol && d0.min(d1) < sp_dist - tol * 0.5 { Some(Vec::new()) } else { None };
    }
    let anchor = if approach.junction_idx.is_some() {
        city.throat.as_ref().map(|t| [t.cx, t.cy]).unwrap_or(end_pt)
    } else {
        end_pt
    };
    let d_start = (run[0][0] - anchor[0]).powi(2) + (run[0][1] - anchor[1]).powi(2);
    let d_end = (run[run.len() - 1][0] - anchor[0]).powi(2) + (run[run.len() - 1][1] - anchor[1]).powi(2);
    if d_start.min(d_end) > tol * tol { return None; }
    let start_is_station = d_start <= d_end;
    let outer_pt = if start_is_station { run[run.len() - 1] } else { run[0] };
    let (hit_seg, hit_pt, _) = closest_on_polyline(app_pts, outer_pt[0], outer_pt[1]);
    let mut sub = vec![hit_pt];
    for &p in &app_pts[hit_seg + 1..] { push_unique(&mut sub, p); }
    if reaches_throat && between == ThroatBetween::Keep {
        push_unique(&mut sub, hub_pt);
    } else if reaches_throat && between == ThroatBetween::Fade {
        let th = [*app_pts.last().unwrap(), hub_pt];
        through.push(if start_is_station { vec![th[1], th[0]] } else { vec![th[0], th[1]] });
    }
    if start_is_station { sub.reverse(); }
    (sub.len() >= 2).then_some(sub)
}

/// Finds the valid solved `CityRailApproach` for `route_id` on `geom`, if present.
pub fn find_solved_approach_geom(geom: &RealizedSettlementGeometry, route_id: u32) -> Option<&CityRailApproach> {
    let hubs = geom.transit_hubs.as_ref()?;
    let apps = hubs.rail_approaches.as_ref().and_then(|o| o.as_ref())?;
    if (apps.throat_ends_m.a - hubs.rail_throat_ends_m.a.max(0.0)).abs() > 1e-6
        || (apps.throat_ends_m.b - hubs.rail_throat_ends_m.b.max(0.0)).abs() > 1e-6
    {
        return None;
    }
    apps.approaches.iter().find(|a| a.route_id == route_id)
}

/// Replaces the inner approach portion of `run` with `approach`. Returns `None` if `run` doesn't
/// reach this city's splice zone, or `Some(vec![])` if `run` is a redundant inner fragment.
pub fn apply_solved_approach(
    run: &[[f64; 2]],
    approach: &CityRailApproach,
    city: &CityHubAdjustCtx,
    between: ThroatBetween,
    is_service: bool,
    through: &mut Vec<Vec<[f64; 2]>>,
) -> Option<Vec<[f64; 2]>> {
    if run.len() < 2 || approach.pts.len() < 2 { return None; }
    let to_space = |m: [f64; 2]| [city.origin_x + m[0] * city.scale, city.origin_y - m[1] * city.scale];
    let splice_pt = to_space(approach.splice_meters);
    let end_pt = to_space(approach.station_end_meters);
    let hub_pt = city
        .throat
        .as_ref()
        .map(|th| [th.hx, th.hy])
        .unwrap_or([city.origin_x + city.hub_shift[0], city.origin_y + city.hub_shift[1]]);
    let tol = (24.0 * city.scale).max(10.0);
    let tol_sq = tol * tol;
    let is_branch = !is_service && approach.junction_idx.is_some();
    let app_end = if is_branch {
        approach.junction_idx.map(|j| (j as usize + 1).min(approach.pts.len())).unwrap_or(approach.pts.len())
    } else {
        approach.pts.len()
    };
    if app_end < 2 { return None; }
    let mut app_pts: Vec<[f64; 2]> = approach.pts[..app_end].iter().map(|&m| to_space(m)).collect();
    let (sp_seg, sp_pt, sp_d2) = closest_on_polyline(run, splice_pt[0], splice_pt[1]);
    if sp_d2 > tol_sq {
        return approach_for_run_short_of_splice(
            run, approach, city, SpliceTarget { splice_pt, end_pt, tol },
            ApproachIntoHub { app_pts: &app_pts, hub_pt, reaches_throat: !is_branch, between }, is_service, through,
        );
    }
    let mut prefix = Vec::with_capacity(sp_seg + 2);
    for &p in &run[..=sp_seg] { push_unique(&mut prefix, p); }
    push_unique(&mut prefix, sp_pt);
    let mut suffix = Vec::with_capacity(run.len() - sp_seg);
    push_unique(&mut suffix, sp_pt);
    for &p in &run[sp_seg + 1..] { push_unique(&mut suffix, p); }
    app_pts[0] = sp_pt;
    let pref_d2 = if prefix.len() >= 2 { min_dist_sq_polyline_to_point(&prefix, end_pt[0], end_pt[1]) } else { f64::INFINITY };
    let suff_d2 = if suffix.len() >= 2 { min_dist_sq_polyline_to_point(&suffix, end_pt[0], end_pt[1]) } else { f64::INFINITY };
    let start_is_station = if pref_d2.min(suff_d2) <= tol_sq * 4.0 {
        pref_d2 <= suff_d2
    } else {
        let (a, b) = (run[sp_seg], run[sp_seg + 1]);
        (b[0] - a[0]) * (app_pts[1][0] - app_pts[0][0]) + (b[1] - a[1]) * (app_pts[1][1] - app_pts[0][1]) < 0.0
    };
    Some(build_spliced(
        start_is_station, &prefix, &suffix,
        ApproachIntoHub { app_pts: &app_pts, hub_pt, reaches_throat: !is_branch, between }, through,
    ))
}
