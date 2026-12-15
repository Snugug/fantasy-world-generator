//! Post-lay macro rail hydrography sanitizer & `Route.bridge_spans` extractor:
//! orchestrates wet-neighborhood subdivision, coastal/lake graze deflection, longitudinal river
//! deflection, meander collapse, exact bank abutment insertion (`+6 m` dry overlap), and
//! `Route.bridge_spans` population for every non-tunnel `RouteMedium::Rail` crossing.

use super::rail_bridge_spans::{
    apply_sanitized_route_output, bridge_elbow_ok, collect_rail_junction_vertices, sanitize_route_by_shared_stretches,
    spans_to_seg_flags, StretchKey,
};
use super::rail_curve_fairing::fair_macro_rail_curves;
use super::rail_junction_fillet::fillet_rail_junction_turnouts;
use rustc_hash::FxHashMap;
use super::rail_hydro_deflect::{
    collapse_same_bank_meanders, deflect_ocean_and_lake_grazes, push_pt_tun, subdivide_wet_neighborhoods,
    DEG_TO_RAD, RAIL_MIN_BRIDGE_W_M,
};
use crate::core::{Route, RouteMedium, WorldState};
use crate::gen::det_geo::haversine_meters;
use crate::gen::det_math::det_cos;
use crate::gen::polities::rendered_dry_land_index::{get_rendered_dry_land_index, RenderedDryLandIndex};
use crate::gen::road_graph::lake_dry_index::{get_lake_polygon_index, LakePolygonIndex};
use crate::gen::road_graph::river_bridge_probes::{
    compute_wet_run_alignment, deflect_out_of_water, snap_perpendicular_crossing,
};
use crate::gen::road_graph::river_crossing_index::{get_river_crossing_index, RiverCrossingIndex};
use crate::gen::road_graph::route_bridge_cleanup::smooth_deflected_bank_run;
use crate::gen::spline::Point2D;

fn deflect_longitudinal_river_pass(
    state: &WorldState,
    idx: &RiverCrossingIndex,
    pts: &[Point2D],
    seg_tun: &[bool],
    r: f64,
    m_per_deg: f64,
) -> (Vec<Point2D>, Vec<bool>) {
    let wet_hits: Vec<_> = (0..pts.len())
        .map(|i| {
            let in_tun = (i > 0 && seg_tun[i - 1]) || (i < seg_tun.len() && seg_tun[i]);
            if in_tun || !idx.bbox_has_hydro(pts[i], pts[i], 0.0) {
                None
            } else {
                idx.query_river_water(pts[i][0], pts[i][1], 0.0, RAIL_MIN_BRIDGE_W_M)
            }
        })
        .collect();
    let mut out_pts: Vec<Point2D> = Vec::with_capacity(pts.len() + 16);
    let mut out_tun: Vec<bool> = Vec::with_capacity(seg_tun.len() + 16);
    let mut i = 0usize;
    while i < pts.len() {
        let seg_t = if i > 0 { seg_tun[i - 1] } else { false };
        if wet_hits[i].is_none() || i == 0 || i + 1 == pts.len() {
            push_pt_tun(&mut out_pts, &mut out_tun, pts[i], seg_t);
            i += 1;
            continue;
        }
        let rs = i;
        let mut re = i;
        let mut max_w = wet_hits[i].unwrap().width_m;
        let mut run_len = 0.0;
        while re + 1 < pts.len() - 1 && wet_hits[re + 1].is_some() {
            run_len += haversine_meters(pts[re][0], pts[re][1], pts[re + 1][0], pts[re + 1][1], r);
            re += 1;
            max_w = max_w.max(wet_hits[re].unwrap().width_m);
        }
        let entry_dry = pts[rs - 1];
        let exit_dry = pts[re + 1];
        let mid_hit = wet_hits[(rs + re) / 2].unwrap();
        let cos_lat = det_cos(mid_hit.axis_pt[1] * DEG_TO_RAD).max(0.15);
        let m_lon = m_per_deg * cos_lat;
        let (nx, ny) = (-mid_hit.tangent[1], mid_hit.tangent[0]);
        let s_entry = (entry_dry[0] - mid_hit.axis_pt[0]) * m_lon * nx + (entry_dry[1] - mid_hit.axis_pt[1]) * m_per_deg * ny;
        let s_exit = (exit_dry[0] - mid_hit.axis_pt[0]) * m_lon * nx + (exit_dry[1] - mid_hit.axis_pt[1]) * m_per_deg * ny;
        let same_bank = s_entry * s_exit > 0.0;
        let align = compute_wet_run_alignment(pts, &wet_hits, rs, re, m_per_deg);
        let is_long = same_bank
            || (run_len > (max_w * 1.8).max(135.0) && align > 0.60)
            || run_len > (max_w * 3.0).max(260.0);
        if is_long {
            let mut cur_ref = entry_dry;
            let mut deflected: Vec<Point2D> = Vec::new();
            for k in rs..=re {
                let h = wet_hits[k].unwrap();
                if let Some(m) = deflect_out_of_water(state, idx, pts[k], h.axis_pt, h.tangent, h.width_m, cur_ref, m_per_deg, false) {
                    deflected.push(m);
                    cur_ref = m;
                }
            }
            if deflected.is_empty() && !same_bank {
                let mut alt = exit_dry;
                for k in (rs..=re).rev() {
                    let h = wet_hits[k].unwrap();
                    if let Some(m) = deflect_out_of_water(state, idx, pts[k], h.axis_pt, h.tangent, h.width_m, alt, m_per_deg, false) {
                        deflected.push(m);
                        alt = m;
                    }
                }
                deflected.reverse();
            }
            smooth_deflected_bank_run(state, idx, &mut deflected, RAIL_MIN_BRIDGE_W_M);
            if !same_bank {
                let mut best_x: Option<(Point2D, Point2D, f64, usize)> = None;
                for pk in (rs..=re).rev() {
                    let ph = wet_hits[pk].unwrap();
                    let app = deflected.get(pk - rs).copied().or_else(|| deflected.last().copied()).unwrap_or(entry_dry);
                    if let Some((b0, b1, sp)) = snap_perpendicular_crossing(state, idx, app, pts[pk], exit_dry, ph.tangent, ph.width_m, m_per_deg) {
                        let app_prev = if pk > rs { deflected.get(pk - rs - 1).copied().unwrap_or(entry_dry) } else { entry_dry };
                        if !bridge_elbow_ok(app_prev, b0, b1, exit_dry) {
                            continue;
                        }
                        if best_x.is_none_or(|(_, _, bs, _)| sp < bs) {
                            best_x = Some((b0, b1, sp, pk - rs));
                        }
                        if sp <= ph.width_m * 1.4 + 40.0 {
                            break;
                        }
                    }
                }
                if let Some((b0, b1, _, cut_k)) = best_x {
                    for p in deflected.into_iter().take(cut_k + 1) {
                        push_pt_tun(&mut out_pts, &mut out_tun, p, false);
                    }
                    push_pt_tun(&mut out_pts, &mut out_tun, b0, false);
                    push_pt_tun(&mut out_pts, &mut out_tun, b1, false);
                } else {
                    for p in deflected {
                        push_pt_tun(&mut out_pts, &mut out_tun, p, false);
                    }
                }
            } else {
                for p in deflected {
                    push_pt_tun(&mut out_pts, &mut out_tun, p, false);
                }
            }
        } else {
            for k in rs..=re {
                push_pt_tun(&mut out_pts, &mut out_tun, pts[k], false);
            }
        }
        i = re + 1;
    }
    (out_pts, out_tun)
}

fn push_pt_tun_br(
    pts: &mut Vec<Point2D>,
    seg_tun: &mut Vec<bool>,
    seg_br: &mut Vec<bool>,
    pt: Point2D,
    tun: bool,
    br: bool,
) {
    let p = [fmg_js::fround(pt[0]), fmg_js::fround(pt[1])];
    if let Some(&last) = pts.last() {
        if (last[0] - p[0]).abs() < 1e-6 && (last[1] - p[1]).abs() < 1e-6 {
            return;
        }
        seg_tun.push(tun);
        seg_br.push(br);
    }
    pts.push(p);
}

fn subdivide_exact_bridge_abutments(
    pts: &[Point2D],
    seg_tun: &[bool],
    idx: &RiverCrossingIndex,
    dry_idx: &RenderedDryLandIndex,
    lake_idx: &LakePolygonIndex,
    r: f64,
) -> (Vec<Point2D>, Vec<bool>, Vec<bool>) {
    let mut out_pts = Vec::with_capacity(pts.len() + 24);
    let mut out_tun = Vec::with_capacity(seg_tun.len() + 24);
    let mut out_br = Vec::with_capacity(seg_tun.len() + 24);
    push_pt_tun_br(&mut out_pts, &mut out_tun, &mut out_br, pts[0], false, false);
    for k in 0..seg_tun.len() {
        let (a, b, tun) = (pts[k], pts[k + 1], seg_tun[k]);
        if tun {
            push_pt_tun_br(&mut out_pts, &mut out_tun, &mut out_br, b, true, false);
            continue;
        }
        let has_hydro = idx.seg_bbox_hits_hydro(a, b, 0.0, RAIL_MIN_BRIDGE_W_M);
        let may_water = dry_idx.bbox_may_have_water(a, b);
        if !has_hydro && !may_water {
            push_pt_tun_br(&mut out_pts, &mut out_tun, &mut out_br, b, false, false);
            continue;
        }
        let len_m = haversine_meters(a[0], a[1], b[0], b[1], r);
        let has_lake = may_water && lake_idx.bbox_hits_any_lake(a, b);
        let step_m = if has_hydro { 12.0 } else { 24.0 };
        let probes = ((len_m / step_m).ceil() as usize).clamp(3, if has_hydro { 256 } else { 128 });
        let mut wet = vec![false; probes + 1];
        let mut any_wet = false;
        for s in 1..probes {
            let t = s as f64 / probes as f64;
            let px = a[0] + (b[0] - a[0]) * t;
            let py = a[1] + (b[1] - a[1]) * t;
            let is_w = (has_hydro && idx.query_river_water(px, py, 0.0, RAIL_MIN_BRIDGE_W_M).is_some())
                || (may_water && !dry_idx.is_dry_land(px, py))
                || (has_lake && lake_idx.point_in_any_lake(px, py));
            if is_w {
                wet[s] = true;
                any_wet = true;
            }
        }
        if !any_wet {
            push_pt_tun_br(&mut out_pts, &mut out_tun, &mut out_br, b, false, false);
            continue;
        }
        if len_m <= 16.0 {
            push_pt_tun_br(&mut out_pts, &mut out_tun, &mut out_br, b, false, true);
            continue;
        }
        let overlap_t = 6.0 / len_m;
        let mut intervals: Vec<(f64, f64)> = Vec::new();
        let mut s = 1usize;
        while s < probes {
            if !wet[s] {
                s += 1;
                continue;
            }
            let fw = s;
            while s + 1 < probes && wet[s + 1] {
                s += 1;
            }
            let lw = s;
            let t0 = ((fw - 1) as f64 / probes as f64 - overlap_t).clamp(0.0, 1.0);
            let t1 = ((lw + 1) as f64 / probes as f64 + overlap_t).clamp(0.0, 1.0);
            if let Some(last) = intervals.last_mut() {
                if t0 <= last.1 + 0.01 {
                    last.1 = last.1.max(t1);
                    s += 1;
                    continue;
                }
            }
            intervals.push((t0, t1));
            s += 1;
        }
        let mut cur_t = 0.0;
        for (t0, t1) in intervals {
            if t0 > cur_t + 0.015 {
                push_pt_tun_br(
                    &mut out_pts,
                    &mut out_tun,
                    &mut out_br,
                    [a[0] + (b[0] - a[0]) * t0, a[1] + (b[1] - a[1]) * t0],
                    false,
                    false,
                );
            }
            if t1 < 0.985 {
                push_pt_tun_br(
                    &mut out_pts,
                    &mut out_tun,
                    &mut out_br,
                    [a[0] + (b[0] - a[0]) * t1, a[1] + (b[1] - a[1]) * t1],
                    false,
                    true,
                );
                cur_t = t1;
            } else {
                cur_t = 1.0;
                push_pt_tun_br(&mut out_pts, &mut out_tun, &mut out_br, b, false, true);
            }
        }
        if cur_t < 1.0 {
            push_pt_tun_br(&mut out_pts, &mut out_tun, &mut out_br, b, false, false);
        }
    }
    (out_pts, out_tun, out_br)
}

fn sanitize_run_core(
    state: &WorldState,
    idx: &RiverCrossingIndex,
    dry_idx: &RenderedDryLandIndex,
    lake_idx: &LakePolygonIndex,
    raw_pts: &[Point2D],
    init_tun: &[bool],
    r: f64,
    m_per_deg: f64,
) -> (Vec<Point2D>, Vec<bool>, Vec<bool>) {
    if raw_pts.len() < 2 {
        return (raw_pts.to_vec(), init_tun.to_vec(), vec![false; init_tun.len()]);
    }
    let (mut pts, mut seg_tun) = subdivide_wet_neighborhoods(raw_pts, init_tun, idx, dry_idx, lake_idx, r);
    let any_may_water = pts.windows(2).any(|w| dry_idx.bbox_may_have_water(w[0], w[1]));
    if any_may_water {
        (pts, seg_tun) = deflect_ocean_and_lake_grazes(idx, dry_idx, lake_idx, pts, seg_tun, r, m_per_deg);
    }
    let any_hydro = pts.windows(2).any(|w| idx.seg_bbox_hits_hydro(w[0], w[1], 0.0, RAIL_MIN_BRIDGE_W_M));
    let mut hydro_changed = false;
    if any_hydro {
        let before_n = pts.len();
        (pts, seg_tun) = deflect_longitudinal_river_pass(state, idx, &pts, &seg_tun, r, m_per_deg);
        (pts, seg_tun) = collapse_same_bank_meanders(state, idx, dry_idx, lake_idx, pts, seg_tun, r, m_per_deg);
        if pts.len() != before_n {
            hydro_changed = true;
            (pts, seg_tun) = subdivide_wet_neighborhoods(&pts, &seg_tun, idx, dry_idx, lake_idx, r);
            (pts, seg_tun) = deflect_longitudinal_river_pass(state, idx, &pts, &seg_tun, r, m_per_deg);
        }
    }
    if hydro_changed {
        (pts, seg_tun) = deflect_ocean_and_lake_grazes(idx, dry_idx, lake_idx, pts, seg_tun, r, m_per_deg);
    }
    (pts, seg_tun) = fair_macro_rail_curves(idx, dry_idx, lake_idx, pts, seg_tun, r);
    subdivide_exact_bridge_abutments(&pts, &seg_tun, idx, dry_idx, lake_idx, r)
}

/// Post-convergence hydrographic sanitization & `Route.bridge_spans` population for all finalized
/// `RouteMedium::Rail` routes (pinning only station endpoints while preserving `tunnel_spans` & `shared_spans`).
pub(crate) fn sanitize_and_bridge_rail_routes(state: &WorldState, routes: &mut [Route]) {
    let idx = get_river_crossing_index(state);
    let dry_idx = get_rendered_dry_land_index(state);
    let lake_idx = get_lake_polygon_index(state);
    let r = state.meta.planet_radius_meters;
    let m_per_deg = std::f64::consts::PI * r / 180.0;
    let junctions = collect_rail_junction_vertices(routes);
    let mut stretch_cache: FxHashMap<StretchKey, (Vec<Point2D>, Vec<bool>, Vec<bool>)> = FxHashMap::default();

    for route in routes.iter_mut() {
        if route.medium != RouteMedium::Rail || route.coordinates.len() < 4 {
            continue;
        }
        let n = route.coordinates.len() >> 1;
        let raw_pts: Vec<Point2D> = (0..n)
            .map(|i| [route.coordinates[i * 2] as f64, route.coordinates[i * 2 + 1] as f64])
            .collect();
        let tun_flags = spans_to_seg_flags(n, route.tunnel_spans.as_deref().unwrap_or(&[]));
        let (out_pts, out_tun, out_br) =
            sanitize_route_by_shared_stretches(&raw_pts, &tun_flags, &junctions, &mut stretch_cache, |sp, st| {
                sanitize_run_core(state, &idx, &dry_idx, &lake_idx, sp, st, r, m_per_deg)
            });
        apply_sanitized_route_output(route, &raw_pts, &out_pts, &out_tun, &out_br);
    }
    fillet_rail_junction_turnouts(routes, &idx, &dry_idx, &lake_idx, r);
}
