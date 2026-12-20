//! The last clean-up of laid rail routes: track moved off sea, lakes and river beds, curves faired,
//! bridges given exact abutments, and each route's tunnel and bridge spans written.

use super::rail_bridge_spans::{
    apply_sanitized_route_output, assemble_sanitized_route, collect_rail_junction_vertices, collect_route_stretches,
    flag_runs, route_points, spans_to_seg_flags, BridgedLine,
};
use super::lay_draw::MIN_STEP_M;
use super::rail_curve_fairing::fair_macro_rail_curves;
use super::rail_hydro_deflect::{collapse_same_bank_meanders, deflect_ocean_and_lake_grazes, subdivide_wet_neighborhoods};
use super::rail_junction_fillet::fillet_rail_junction_turnouts;
use super::rail_river_runs::deflect_longitudinal_river_pass;
use super::rail_water::{lerp, probe_points, TrackLine, Waters};
use crate::core::{Route, RouteMedium, WorldState};
use crate::gen::polities::rendered_dry_land_index::get_rendered_dry_land_index;
use crate::gen::road_graph::lake_dry_index::get_lake_polygon_index;
use crate::gen::road_graph::river_crossing_index::get_river_crossing_index;
use crate::gen::spline::Point2D;
use rayon::prelude::*;
use rustc_hash::FxHashMap;

/// Cleans every rail route against the water and writes its bridge spans, keeping its station
/// ends, tunnels and shared spans; then fairs the turnouts at junctions.
pub(crate) fn sanitize_and_bridge_rail_routes(state: &WorldState, routes: &mut [Route]) {
    let rivers = get_river_crossing_index(state);
    let dry = get_rendered_dry_land_index(state);
    let lakes = get_lake_polygon_index(state);
    let r = state.meta.planet_radius_meters;
    let w = Waters { state, rivers: &rivers, dry: &dry, lakes: &lakes, r, m_per_deg: std::f64::consts::PI * r / 180.0 };
    let junctions = collect_rail_junction_vertices(routes);
    let mut index_by_key = FxHashMap::default();
    let mut unique_stretches = Vec::new();
    let mut per_route: Vec<(usize, Vec<Point2D>, Vec<(usize, bool)>)> = Vec::new();
    for (ri, route) in routes.iter().enumerate() {
        if route.medium != RouteMedium::Rail || route.coordinates.len() < 4 {
            continue;
        }
        let raw_pts = route_points(route);
        let tun_flags = spans_to_seg_flags(raw_pts.len(), route.tunnel_spans.as_deref().unwrap_or(&[]));
        let refs = collect_route_stretches(&raw_pts, &tun_flags, &junctions, &mut index_by_key, &mut unique_stretches);
        per_route.push((ri, raw_pts, refs));
    }
    let cleaned: Vec<BridgedLine> = unique_stretches.par_iter().map(|s| sanitize_stretch(&w, s)).collect();
    for (ri, raw_pts, refs) in per_route {
        let out = assemble_sanitized_route(raw_pts.len(), &refs, &cleaned);
        apply_sanitized_route_output(&mut routes[ri], &raw_pts, &out);
    }
    fillet_rail_junction_turnouts(routes, &w);
}

/// One stretch of track between junctions, cleaned against the water and with its bridges flagged.
fn sanitize_stretch(w: &Waters, raw: &TrackLine) -> BridgedLine {
    if raw.pts.len() < 2 {
        return BridgedLine { line: raw.clone(), br: vec![false; raw.tun.len()] };
    }
    let mut line = subdivide_wet_neighborhoods(w, raw);
    if line.pts.windows(2).any(|s| w.dry.bbox_may_have_water(s[0], s[1])) {
        line = deflect_ocean_and_lake_grazes(w, line);
    }
    let mut rivers_moved = false;
    if line.pts.windows(2).any(|s| w.river_near(s[0], s[1], 0.0)) {
        let before_n = line.pts.len();
        line = deflect_longitudinal_river_pass(w, &line);
        line = collapse_same_bank_meanders(w, line);
        if line.pts.len() != before_n {
            rivers_moved = true;
            line = subdivide_wet_neighborhoods(w, &line);
            line = deflect_longitudinal_river_pass(w, &line);
        }
    }
    if rivers_moved {
        line = deflect_ocean_and_lake_grazes(w, line);
    }
    line = fair_macro_rail_curves(w, line);
    subdivide_exact_bridge_abutments(w, &line)
}

/// `line` with a point at each bank where an open-air segment meets water (6 m back on dry
/// ground), and the segments between them flagged as bridges.
fn subdivide_exact_bridge_abutments(w: &Waters, line: &TrackLine) -> BridgedLine {
    let mut out = BridgedLine::with_capacity(line.pts.len() + 24);
    let mut wet_scratch = Vec::new();
    out.push(line.pts[0], false, false);
    for (k, &tun) in line.tun.iter().enumerate() {
        if tun {
            out.push(line.pts[k + 1], true, false);
        } else {
            push_bridged_segment(w, line.pts[k], line.pts[k + 1], &mut wet_scratch, &mut out);
        }
    }
    out
}

/// Pushes open-air segment `a -> b`, split at the banks of the water it crosses (6 m back on dry
/// ground).
fn push_bridged_segment(w: &Waters, a: Point2D, b: Point2D, wet: &mut Vec<bool>, out: &mut BridgedLine) {
    let mut near = w.water_near(a, b);
    if !near.rivers && !near.sea {
        out.push(b, false, false);
        return;
    }
    let len_m = w.meters(a, b);
    near.lakes = near.sea && w.lakes.bbox_hits_any_lake(a, b);
    let probes = near.probes(len_m, 3);
    wet.clear();
    wet.resize(probes + 1, false);
    for (s, p) in probe_points(a, b, probes) {
        wet[s] = w.water_at(p, near);
    }
    if !wet.contains(&true) {
        out.push(b, false, false);
        return;
    }
    if len_m <= 16.0 {
        out.push(b, false, true);
        return;
    }
    // A bank nearer than a drawn step to the point before it (or to `b`) is not a point of its own:
    // the bridge runs on to that point, so no stub shorter than a drawn step is left.
    let step_t = MIN_STEP_M / len_m;
    let mut cur_t = 0.0;
    for (t0, t1) in wet_intervals(&wet[..probes], 6.0 / len_m) {
        if t0 > cur_t + step_t {
            out.push(lerp(a, b, t0), false, false);
        }
        if t1 < 1.0 - step_t {
            out.push(lerp(a, b, t1), false, true);
            cur_t = t1;
        } else {
            cur_t = 1.0;
            out.push(b, false, true);
        }
    }
    if cur_t < 1.0 {
        out.push(b, false, false);
    }
}

/// The stretches (as fractions of the segment) over water, `overlap_t` wider each side, with
/// stretches less than 1% apart merged.
fn wet_intervals(wet: &[bool], overlap_t: f64) -> Vec<(f64, f64)> {
    let probes = wet.len() as f64;
    let mut intervals: Vec<(f64, f64)> = Vec::new();
    for (first, end) in flag_runs(wet) {
        let t0 = ((first - 1) as f64 / probes - overlap_t).clamp(0.0, 1.0);
        let t1 = (end as f64 / probes + overlap_t).clamp(0.0, 1.0);
        match intervals.last_mut() {
            Some(last) if t0 <= last.1 + 0.01 => last.1 = last.1.max(t1),
            _ => intervals.push((t0, t1)),
        }
    }
    intervals
}
