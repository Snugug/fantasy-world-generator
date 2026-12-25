//! Exact city-footprint road handoff clipping, rail hub deflection, station throat axis mapping,
//! and river/water/plaza rail guard integration matching `c71a779d`.

pub use super::macro_clip::poly_bbox;
pub use super::station_throat::{
    map_onto_station_axis, split_at_throat, subdivide_about_station, throat_end_radius, StationThroat,
    ThroatBetween, THROAT_BEND_MIN_M, THROAT_LEAD_M, THROAT_SWITCH_HEEL_M,
};

use super::macro_clip::{
    clip_polyline_outside_circle, clip_polyline_outside_convex, clip_polyline_outside_polygon,
    deflect_polyline_to_hub, fenced_station_outline, min_dist_sq_polyline_to_point,
};
use super::macro_lines::ActiveCityFootprint;
use super::rail_approach::{apply_solved_approach, find_solved_approach_geom};
use super::rail_river_guard::{guard_same_bank_rail_point, map_and_guard_throat_point, RailDeflectionBell};
use super::rail_river_guard_index::CityLocalRiverGuard;
use crate::core::city_geometry::{RailThroatEnd, RealizedSettlementGeometry};
use crate::math::len2;
use rustc_hash::{FxHashMap, FxHashSet};
use std::sync::Arc;

/// Complete active-city adjustment context (works in city-local meters OR tile units via `scale`).
#[derive(Clone)]
pub struct CityHubAdjustCtx {
    pub settlement_id: u32,
    pub origin_x: f64,
    pub origin_y: f64,
    pub scale: f64,
    pub road_handoff_r: f64,
    pub urban_hull: Option<Vec<[f64; 2]>>,
    pub urban_box: [f64; 4],
    pub realized_center: [f64; 2],
    pub realized_core_r: f64,
    pub station_quad: Option<Vec<[f64; 2]>>,
    pub station_box: Option<[f64; 4]>,
    pub hub_shift: [f64; 2],
    pub deflect_r: f64,
    pub max_influence: f64,
    pub has_hub: bool,
    pub throat: Option<StationThroat>,
    pub route_ends: FxHashMap<u32, RailThroatEnd>,
    pub services_on_tracks: FxHashSet<u32>,
    pub river_guard: Option<Arc<CityLocalRiverGuard>>,
    pub geom: Arc<RealizedSettlementGeometry>,
}

fn cut_runs_outside_disk(runs: Vec<Vec<[f64; 2]>>, cx: f64, cy: f64, r: f64) -> Vec<Vec<[f64; 2]>> {
    let r2 = r * r;
    let mut kept = Vec::with_capacity(runs.len());
    for run in runs {
        if min_dist_sq_polyline_to_point(&run, cx, cy) < r2 {
            kept.extend(clip_polyline_outside_circle(&run, cx, cy, r));
        } else {
            kept.push(run);
        }
    }
    kept
}

/// Exact city road handoff clipping (`urban_hull` polygon or `road_handoff_r` + `realized_core_r`
/// disks) and station quad Cyrus-Beck clipping matching `cut-roads-at-cities.ts`.
pub fn adjust_road_runs_ctx(
    mut runs: Vec<Vec<[f64; 2]>>,
    cities: &[CityHubAdjustCtx],
    skip_handoff: bool,
) -> Vec<Vec<[f64; 2]>> {
    if !skip_handoff {
        for city in cities {
            if let Some(ref hull) = city.urban_hull {
                let mut next = Vec::with_capacity(runs.len());
                for run in runs { next.extend(clip_polyline_outside_polygon(&run, hull, city.urban_box)); }
                runs = next;
            } else {
                runs = cut_runs_outside_disk(runs, city.origin_x, city.origin_y, city.road_handoff_r);
                if city.realized_core_r > 0.0 && !runs.is_empty() {
                    runs = cut_runs_outside_disk(runs, city.realized_center[0], city.realized_center[1], city.realized_core_r);
                }
            }
            if runs.is_empty() { return runs; }
        }
    }
    for city in cities {
        let (Some(ref quad), Some(b)) = (&city.station_quad, city.station_box) else { continue };
        let mut next = Vec::with_capacity(runs.len());
        for run in runs {
            let near = run.windows(2).any(|w| {
                w[0][0].max(w[1][0]) >= b[0] && w[0][0].min(w[1][0]) <= b[2]
                    && w[0][1].max(w[1][1]) >= b[1] && w[0][1].min(w[1][1]) <= b[3]
            });
            if near { next.extend(clip_polyline_outside_convex(&run, quad)); } else { next.push(run); }
        }
        runs = next;
    }
    runs
}

/// Which run this is: its route, the service it carries if it is a service line, whether it calls at
/// this station, and whether it is in tunnel.
#[derive(Clone, Copy)]
struct RunIdentity {
    route_id: u32,
    service_id: Option<u32>,
    for_this_station: bool,
    is_tunnel: bool,
}

/// How a run is walked into a throat: the squared distance within which it visits the station, and
/// the longest step it is resampled to.
#[derive(Clone, Copy)]
struct ThroatSteps {
    visit_thresh_sq: f64,
    max_step: f64,
}

fn bring_run_into_throat(
    run: Vec<[f64; 2]>,
    city: &CityHubAdjustCtx,
    th: &StationThroat,
    id: RunIdentity,
    steps: ThroatSteps,
    next_runs: &mut Vec<Vec<[f64; 2]>>,
    through_runs: &mut Vec<Vec<[f64; 2]>>,
) {
    let ThroatSteps { visit_thresh_sq, max_step } = steps;
    let RunIdentity { route_id, service_id, for_this_station, is_tunnel } = id;
    let is_service = service_id.is_some();
    let between = if let Some(sid) = service_id {
        if !city.services_on_tracks.contains(&sid) { ThroatBetween::Keep } else { th.between }
    } else {
        th.between
    };
    let eff_between = if between == ThroatBetween::Fade && is_tunnel { ThroatBetween::Keep } else { between };
    if let Some(approach) = find_solved_approach_geom(&city.geom, route_id) {
        match apply_solved_approach(&run, approach, city, eff_between, is_service, through_runs) {
            Some(spliced) => { if spliced.len() >= 2 { next_runs.push(spliced); } }
            None => next_runs.push(run),
        }
        return;
    }
    if !for_this_station && min_dist_sq_polyline_to_point(&run, th.cx, th.cy) > visit_thresh_sq {
        next_runs.push(run);
        return;
    }
    let bell = RailDeflectionBell { cx: th.cx, cy: th.cy, sx: th.sx, sy: th.sy, bell_r: th.bell_r, hx: th.hx, hy: th.hy };
    let guard = city.river_guard.as_deref().filter(|g| !g.is_empty);
    let bent = deflect_polyline_to_hub(&run, th.cx, th.cy, th.sx, th.sy, th.bell_r, max_step);
    if min_dist_sq_polyline_to_point(&bent, th.hx, th.hy) >= th.reach * th.reach {
        let guarded = if let Some(g) = guard {
            bent.into_iter().map(|p| guard_same_bank_rail_point(p, p, &bell, city.origin_x, city.origin_y, city.scale, g)).collect()
        } else { bent };
        next_runs.push(guarded);
        return;
    }
    let forced_side: i8 = match city.route_ends.get(&route_id) {
        Some(RailThroatEnd::A) if for_this_station => 1,
        Some(RailThroatEnd::B) if for_this_station => -1,
        _ => 0,
    };
    let fine = subdivide_about_station(&bent, th, (12.0 * city.scale).min(max_step).max(6.0));
    let swing = |piece: Vec<[f64; 2]>, use_guard: bool| -> Vec<[f64; 2]> {
        let g = if use_guard { guard } else { None };
        piece.into_iter().map(|p| map_and_guard_throat_point(p, th, forced_side, &bell, [city.origin_x, city.origin_y], city.scale, g)).collect()
    };
    if eff_between == ThroatBetween::Keep {
        next_runs.push(swing(fine, true));
    } else {
        let (mut outside, mut inside) = (Vec::new(), Vec::new());
        let inside_opt = if eff_between == ThroatBetween::Fade { Some(&mut inside) } else { None };
        split_at_throat(&fine, th, &mut outside, inside_opt, forced_side);
        for piece in outside { next_runs.push(swing(piece, true)); }
        for piece in inside { through_runs.push(swing(piece, false)); }
    }
}

/// Full `#68` rail & rail-services deflection across all active cities.
pub fn adjust_rail_runs_full(
    mut runs: Vec<Vec<[f64; 2]>>,
    route_id: u32,
    service_id: Option<u32>,
    drawn_for_settlements: &[u32],
    is_tunnel: bool,
    cities: &[CityHubAdjustCtx],
    through_runs: &mut Vec<Vec<[f64; 2]>>,
) -> Vec<Vec<[f64; 2]>> {
    for city in cities {
        if !city.has_hub { continue; }
        let visit_thresh = (260.0 * city.scale).min(city.deflect_r * 0.28);
        let visit_thresh_sq = visit_thresh * visit_thresh;
        let max_step = (45.0 * city.scale).min(city.deflect_r / 24.0).max(18.0);
        let for_this = drawn_for_settlements.contains(&city.settlement_id);
        let mut next = Vec::with_capacity(runs.len());
        if let Some(ref th) = city.throat {
            for run in runs {
                bring_run_into_throat(
                    run, city, th, RunIdentity { route_id, service_id, for_this_station: for_this, is_tunnel },
                    ThroatSteps { visit_thresh_sq, max_step }, &mut next, through_runs,
                );
            }
        } else {
            let bell = RailDeflectionBell {
                cx: city.origin_x, cy: city.origin_y, sx: city.hub_shift[0], sy: city.hub_shift[1],
                bell_r: city.deflect_r, hx: city.origin_x + city.hub_shift[0], hy: city.origin_y + city.hub_shift[1],
            };
            let guard = city.river_guard.as_deref().filter(|g| !g.is_empty);
            for run in runs {
                if for_this || min_dist_sq_polyline_to_point(&run, city.origin_x, city.origin_y) <= visit_thresh_sq {
                    let bent = deflect_polyline_to_hub(&run, city.origin_x, city.origin_y, city.hub_shift[0], city.hub_shift[1], city.deflect_r, max_step);
                    let guarded = if let Some(g) = guard {
                        bent.into_iter().map(|p| guard_same_bank_rail_point(p, p, &bell, city.origin_x, city.origin_y, city.scale, g)).collect()
                    } else { bent };
                    next.push(guarded);
                } else {
                    next.push(run);
                }
            }
        }
        runs = next;
        if runs.is_empty() { break; }
    }
    runs
}

/// Deflects `airships` or `teleportation` ley lines onto each city's skyport / teleport hub.
pub fn adjust_hub_runs(mut runs: Vec<Vec<[f64; 2]>>, cities: &[CityHubAdjustCtx]) -> Vec<Vec<[f64; 2]>> {
    for city in cities {
        if !city.has_hub || city.deflect_r <= 0.0 { continue; }
        let visit_thresh = (260.0 * city.scale).min(city.deflect_r * 0.28);
        let visit_sq = visit_thresh * visit_thresh;
        let max_step = (45.0 * city.scale).min(city.deflect_r / 24.0).max(18.0);
        for run in &mut runs {
            if min_dist_sq_polyline_to_point(run, city.origin_x, city.origin_y) <= visit_sq {
                *run = deflect_polyline_to_hub(
                    run, city.origin_x, city.origin_y, city.hub_shift[0], city.hub_shift[1], city.deflect_r, max_step,
                );
            }
        }
    }
    runs
}

fn footprint_to_ctx(f: &ActiveCityFootprint) -> CityHubAdjustCtx {
    let [bx0, by0, bx1, by1] = f.geom.bounds_meters;
    let (cx_m, cy_m) = ((bx0 + bx1) * 0.5, (by0 + by1) * 0.5);
    let realized_core_r = if len2(cx_m, cy_m) > 25.0 {
        f.road_handoff_r.min((bx1 - bx0).max(by1 - by0) * 0.46 * f.tu_per_m)
    } else { 0.0 };
    let station_quad = f.geom.transit_hubs.as_ref()
        .and_then(|h| h.rail_station_outline_m.as_ref().and_then(|o| o.as_ref()))
        .and_then(|pts| fenced_station_outline(pts, f.origin_x, f.origin_y, f.tu_per_m))
        .or_else(|| f.station_quad.clone());
    let station_box = station_quad.as_deref().map(poly_bbox);
    let (hub_shift, deflect_r, throat) = match &f.rail_throat {
        Some(th) => {
            let lead = THROAT_LEAD_M * f.tu_per_m;
            let bend = (THROAT_BEND_MIN_M * f.tu_per_m).max(1.5 * th.la.max(th.lb));
            let between = if th.cut_between { ThroatBetween::Cut } else if th.fade_between { ThroatBetween::Fade } else { ThroatBetween::Keep };
            let (sx, sy) = (th.hub_x - f.origin_x, th.hub_y - f.origin_y);
            ([sx, sy], th.deflect_r, Some(StationThroat {
                cx: f.origin_x, cy: f.origin_y, sx, sy, bell_r: th.deflect_r.max(2.5 * len2(sx, sy)),
                hx: th.hub_x, hy: th.hub_y, ux: th.ux, uy: th.uy, la: th.la, lb: th.lb,
                lead, bend, reach: th.la.max(th.lb) + lead + bend, between,
            }))
        }
        None => ([0.0, 0.0], 0.0, None),
    };
    CityHubAdjustCtx {
        settlement_id: 0, origin_x: f.origin_x, origin_y: f.origin_y, scale: f.tu_per_m,
        road_handoff_r: f.road_handoff_r, urban_hull: f.urban_hull.clone(), urban_box: f.urban_box,
        realized_center: [f.origin_x + cx_m * f.tu_per_m, f.origin_y - cy_m * f.tu_per_m], realized_core_r,
        station_quad, station_box, hub_shift, deflect_r, max_influence: deflect_r + 128.0,
        has_hub: throat.is_some(), throat, route_ends: FxHashMap::default(), services_on_tracks: FxHashSet::default(),
        river_guard: None, geom: Arc::clone(&f.geom),
    }
}

/// Legacy tile-compiler entry point used by `macro_lines.rs` (upgraded to exact clippers).
pub fn adjust_road_runs(runs: Vec<Vec<[f64; 2]>>, cities: &[ActiveCityFootprint], skip_handoff: bool) -> Vec<Vec<[f64; 2]>> {
    let ctxs: Vec<CityHubAdjustCtx> = cities.iter().map(footprint_to_ctx).collect();
    adjust_road_runs_ctx(runs, &ctxs, skip_handoff)
}

/// Legacy tile-compiler entry point used by `macro_lines.rs` (upgraded to full throat solver).
pub fn adjust_rail_runs(
    runs: Vec<Vec<[f64; 2]>>,
    route_id: u32,
    cities: &[ActiveCityFootprint],
    through_runs: &mut Vec<Vec<[f64; 2]>>,
) -> Vec<Vec<[f64; 2]>> {
    let ctxs: Vec<CityHubAdjustCtx> = cities.iter().map(footprint_to_ctx).collect();
    adjust_rail_runs_full(runs, route_id, None, &[], false, &ctxs, through_runs)
}
