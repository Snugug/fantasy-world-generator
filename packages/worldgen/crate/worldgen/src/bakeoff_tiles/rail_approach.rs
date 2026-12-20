//! Splices Rust's authoritative solved `CityRailApproach` curve onto a macro rail polyline inside
//! an active city's station approach zone so macro tracks meet the station throat seamlessly.

use super::macro_lines::ActiveCityFootprint;
use crate::core::city_geometry::CityRailApproach;
use crate::math::len2;

fn push_unique(out: &mut Vec<[f64; 2]>, pt: [f64; 2]) {
    if let Some(&last) = out.last() {
        if (last[0] - pt[0]).abs() + (last[1] - pt[1]).abs() < 1e-6 {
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
        let d2 = (q[0] - px) * (q[0] - px) + (q[1] - py) * (q[1] - py);
        if d2 < best_d2 {
            best_seg = i;
            best_pt = q;
            best_d2 = d2;
        }
    }
    (best_seg, best_pt, best_d2)
}

fn min_dist_sq_poly(run: &[[f64; 2]], px: f64, py: f64) -> f64 {
    if run.len() < 2 {
        return f64::INFINITY;
    }
    closest_on_polyline(run, px, py).2
}

fn build_spliced(
    start_is_station: bool,
    prefix: &[[f64; 2]],
    suffix: &[[f64; 2]],
    app_tile: &[[f64; 2]],
    hub_tile: [f64; 2],
    reaches_throat: bool,
    cut_between: bool,
    fade_between: bool,
    through: &mut Vec<Vec<[f64; 2]>>,
) -> Vec<[f64; 2]> {
    let mut out = Vec::with_capacity(prefix.len() + app_tile.len() + suffix.len());
    let keep_hub = reaches_throat && !cut_between && !fade_between;
    if start_is_station {
        if keep_hub {
            push_unique(&mut out, hub_tile);
        } else if reaches_throat && fade_between {
            through.push(vec![hub_tile, *app_tile.last().unwrap()]);
        }
        for &p in app_tile.iter().rev() {
            push_unique(&mut out, p);
        }
        for &p in suffix.iter().skip(1) {
            push_unique(&mut out, p);
        }
    } else {
        for &p in prefix.iter().take(prefix.len().saturating_sub(1)) {
            push_unique(&mut out, p);
        }
        for &p in app_tile {
            push_unique(&mut out, p);
        }
        if keep_hub {
            push_unique(&mut out, hub_tile);
        } else if reaches_throat && fade_between {
            through.push(vec![*app_tile.last().unwrap(), hub_tile]);
        }
    }
    out
}

/// Finds the valid solved `CityRailApproach` for `route_id` on `city`, if present.
pub fn find_solved_approach(city: &ActiveCityFootprint, route_id: u32) -> Option<&CityRailApproach> {
    let hubs = city.geom.transit_hubs.as_ref()?;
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
    city: &ActiveCityFootprint,
    through: &mut Vec<Vec<[f64; 2]>>,
) -> Option<Vec<[f64; 2]>> {
    if run.len() < 2 || approach.pts.len() < 2 {
        return None;
    }
    let to_tile = |m: [f64; 2]| [city.origin_x + m[0] * city.tu_per_m, city.origin_y - m[1] * city.tu_per_m];
    let splice_tile = to_tile(approach.splice_meters);
    let end_tile = to_tile(approach.station_end_meters);
    let (hub_tile, cut_between, fade_between) = match &city.rail_throat {
        Some(th) => ([th.hub_x, th.hub_y], th.cut_between, th.fade_between),
        None => ([city.origin_x, city.origin_y], false, false),
    };
    let tol = (24.0 * city.tu_per_m).max(10.0);
    let tol_sq = tol * tol;
    let is_branch = approach.junction_idx.is_some();
    let app_end = approach
        .junction_idx
        .map(|j| (j as usize + 1).min(approach.pts.len()))
        .unwrap_or(approach.pts.len());
    if app_end < 2 {
        return None;
    }
    let mut app_tile: Vec<[f64; 2]> = approach.pts[..app_end].iter().map(|&m| to_tile(m)).collect();
    let (sp_seg, sp_pt, sp_d2) = closest_on_polyline(run, splice_tile[0], splice_tile[1]);
    if sp_d2 > tol_sq {
        let sp_dist = len2(splice_tile[0] - city.origin_x, splice_tile[1] - city.origin_y);
        let d0 = len2(run[0][0] - city.origin_x, run[0][1] - city.origin_y);
        let d1 = len2(run[run.len() - 1][0] - city.origin_x, run[run.len() - 1][1] - city.origin_y);
        return if d0.max(d1) < sp_dist + tol && d0.min(d1) < sp_dist - tol * 0.5 { Some(Vec::new()) } else { None };
    }
    let mut prefix = Vec::with_capacity(sp_seg + 2);
    for &p in &run[..=sp_seg] {
        push_unique(&mut prefix, p);
    }
    push_unique(&mut prefix, sp_pt);
    let mut suffix = Vec::with_capacity(run.len() - sp_seg);
    push_unique(&mut suffix, sp_pt);
    for &p in &run[sp_seg + 1..] {
        push_unique(&mut suffix, p);
    }
    app_tile[0] = sp_pt;
    let pref_d2 = min_dist_sq_poly(&prefix, end_tile[0], end_tile[1]);
    let suff_d2 = min_dist_sq_poly(&suffix, end_tile[0], end_tile[1]);
    let start_is_station = if pref_d2.min(suff_d2) <= tol_sq * 4.0 {
        pref_d2 <= suff_d2
    } else {
        let (a, b) = (run[sp_seg], run[sp_seg + 1]);
        (b[0] - a[0]) * (app_tile[1][0] - app_tile[0][0]) + (b[1] - a[1]) * (app_tile[1][1] - app_tile[0][1]) < 0.0
    };
    Some(build_spliced(
        start_is_station, &prefix, &suffix, &app_tile, hub_tile, !is_branch, cut_between, fade_between, through,
    ))
}
