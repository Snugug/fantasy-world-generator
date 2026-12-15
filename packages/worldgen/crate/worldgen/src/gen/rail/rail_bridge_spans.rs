//! Span conversion, remapping, wet-segment probing, and `Route.bridge_spans` extraction helpers.

use super::rail_hydro_deflect::{DEG_TO_RAD, RAIL_MIN_BRIDGE_W_M};
use crate::core::{Route, RouteMedium};
use crate::gen::det_geo::haversine_meters;
use crate::gen::det_math::det_cos;
use crate::gen::polities::rendered_dry_land_index::RenderedDryLandIndex;
use crate::gen::road_graph::lake_dry_index::LakePolygonIndex;
use crate::gen::road_graph::river_crossing_index::RiverCrossingIndex;
use crate::gen::spline::Point2D;
use fmg_js::jsb::Float32Array;
use rustc_hash::{FxHashMap, FxHashSet};

/// Writes sanitized coordinates, remapped `shared_spans`, and recomputed `tunnel_spans`/`bridge_spans`
/// back onto `route`.
pub(super) fn apply_sanitized_route_output(
    route: &mut Route,
    raw_pts: &[Point2D],
    out_pts: &[Point2D],
    out_tun: &[bool],
    out_br: &[bool],
) {
    let mut flat = Vec::with_capacity(out_pts.len() * 2);
    for p in out_pts {
        flat.push(p[0] as f32);
        flat.push(p[1] as f32);
    }
    let old_shared = route.shared_spans.as_deref().unwrap_or(&[]);
    route.shared_spans = map_spans_to_sanitized(raw_pts, out_pts, old_shared);
    route.coordinates = Float32Array::from(flat);
    let t_sp = seg_flags_to_spans(out_tun);
    route.tunnel_spans = if t_sp.is_empty() { None } else { Some(t_sp) };
    let b_sp = seg_flags_to_spans(out_br);
    route.bridge_spans = if b_sp.is_empty() { None } else { Some(b_sp) };
}

pub(super) type QuantPt = (u32, u32);
pub(super) type StretchKey = (Vec<QuantPt>, Vec<bool>);

#[inline]
pub(super) fn quant_pt_bits(p: Point2D) -> QuantPt {
    ((p[0] as f32).to_bits(), (p[1] as f32).to_bits())
}

/// Finds every macro Y-junction vertex (`degree >= 3` across all `RouteMedium::Rail` routes) so
/// shared stems between routes can be sanitized once in canonical order and stay bit-for-bit
/// identical across every route that traverses them.
pub(super) fn collect_rail_junction_vertices(routes: &[Route]) -> FxHashSet<QuantPt> {
    let mut adj: FxHashMap<QuantPt, Vec<QuantPt>> = FxHashMap::default();
    for route in routes {
        if route.medium != RouteMedium::Rail || route.coordinates.len() < 4 {
            continue;
        }
        let n = route.coordinates.len() >> 1;
        for i in 0..n - 1 {
            let a = (route.coordinates[i * 2].to_bits(), route.coordinates[i * 2 + 1].to_bits());
            let b = (route.coordinates[(i + 1) * 2].to_bits(), route.coordinates[(i + 1) * 2 + 1].to_bits());
            if a == b {
                continue;
            }
            let va = adj.entry(a).or_default();
            if !va.contains(&b) {
                va.push(b);
            }
            let vb = adj.entry(b).or_default();
            if !vb.contains(&a) {
                vb.push(a);
            }
        }
    }
    adj.into_iter().filter_map(|(k, nbrs)| (nbrs.len() >= 3).then_some(k)).collect()
}

/// Sanitizes `raw_pts` by splitting at macro Y-junction vertices and memoizing each canonically
/// oriented stretch so shared stems remain bit-for-bit identical across all sharing routes.
pub(super) fn sanitize_route_by_shared_stretches(
    raw_pts: &[Point2D],
    tun_flags: &[bool],
    junctions: &FxHashSet<QuantPt>,
    cache: &mut FxHashMap<StretchKey, (Vec<Point2D>, Vec<bool>, Vec<bool>)>,
    sanitize_stretch: impl Fn(&[Point2D], &[bool]) -> (Vec<Point2D>, Vec<bool>, Vec<bool>),
) -> (Vec<Point2D>, Vec<bool>, Vec<bool>) {
    let n = raw_pts.len();
    let mut splits: Vec<usize> = vec![0];
    for i in 1..n - 1 {
        if junctions.contains(&quant_pt_bits(raw_pts[i])) {
            splits.push(i);
        }
    }
    splits.push(n - 1);

    let mut out_pts: Vec<Point2D> = Vec::with_capacity(n * 2);
    let mut out_tun: Vec<bool> = Vec::with_capacity(n * 2);
    let mut out_br: Vec<bool> = Vec::with_capacity(n * 2);
    for w in splits.windows(2) {
        let s = w[0];
        let e = w[1];
        if e <= s {
            continue;
        }
        let mut sub_pts: Vec<Point2D> = raw_pts[s..=e].to_vec();
        let mut sub_tun: Vec<bool> = tun_flags[s..e].to_vec();
        let qa = quant_pt_bits(sub_pts[0]);
        let qb = quant_pt_bits(*sub_pts.last().unwrap());
        let flip = if qa != qb {
            qa > qb
        } else if sub_pts.len() >= 3 {
            quant_pt_bits(sub_pts[1]) > quant_pt_bits(sub_pts[sub_pts.len() - 2])
        } else {
            false
        };
        if flip {
            sub_pts.reverse();
            sub_tun.reverse();
        }
        let key: StretchKey = (sub_pts.iter().map(|&p| quant_pt_bits(p)).collect(), sub_tun.clone());
        let (c_pts, c_tun, c_br) = cache.entry(key).or_insert_with(|| sanitize_stretch(&sub_pts, &sub_tun));
        if flip {
            for (k, &p) in c_pts.iter().rev().enumerate() {
                if k == 0 && !out_pts.is_empty() {
                    continue;
                }
                out_pts.push(p);
            }
            out_tun.extend(c_tun.iter().rev().copied());
            out_br.extend(c_br.iter().rev().copied());
        } else {
            for (k, &p) in c_pts.iter().enumerate() {
                if k == 0 && !out_pts.is_empty() {
                    continue;
                }
                out_pts.push(p);
            }
            out_tun.extend(c_tun.iter().copied());
            out_br.extend(c_br.iter().copied());
        }
    }
    (out_pts, out_tun, out_br)
}

/// Returns true if a snapped perpendicular river bridge `app_prev -> b0 -> b1 -> exit_dry`
/// enters and exits without folding backwards or forming a `> 60°` railway elbow.
pub(super) fn bridge_elbow_ok(app_prev: Point2D, b0: Point2D, b1: Point2D, exit_dry: Point2D) -> bool {
    let cos_lat = det_cos(b0[1] * DEG_TO_RAD).max(0.15);
    let v0 = ((b0[0] - app_prev[0]) * cos_lat, b0[1] - app_prev[1]);
    let v1 = ((b1[0] - b0[0]) * cos_lat, b1[1] - b0[1]);
    let v2 = ((exit_dry[0] - b1[0]) * cos_lat, exit_dry[1] - b1[1]);
    let l0 = v0.0.hypot(v0.1);
    let l1 = v1.0.hypot(v1.1);
    let l2 = v2.0.hypot(v2.1);
    let d01 = if l0 > 1e-9 && l1 > 1e-9 { (v0.0 * v1.0 + v0.1 * v1.1) / (l0 * l1) } else { 1.0 };
    let d12 = if l1 > 1e-9 && l2 > 1e-9 { (v1.0 * v2.0 + v1.1 * v2.1) / (l1 * l2) } else { 1.0 };
    d01 >= 0.5 && d12 >= 0.5
}

pub(super) fn seg_has_any_water(
    idx: &RiverCrossingIndex,
    dry_idx: &RenderedDryLandIndex,
    lake_idx: &LakePolygonIndex,
    a: Point2D,
    b: Point2D,
    r: f64,
) -> bool {
    let has_hydro = idx.seg_bbox_hits_hydro(a, b, 0.0, RAIL_MIN_BRIDGE_W_M);
    let may_water = dry_idx.bbox_may_have_water(a, b);
    if !has_hydro && !may_water {
        return false;
    }
    if may_water && lake_idx.segment_crosses_any_lake(a, b) {
        return true;
    }
    let len_m = haversine_meters(a[0], a[1], b[0], b[1], r);
    let probes = ((len_m / 12.0).ceil() as usize).clamp(3, 256);
    for s in 1..probes {
        let t = s as f64 / probes as f64;
        let px = a[0] + (b[0] - a[0]) * t;
        let py = a[1] + (b[1] - a[1]) * t;
        if (has_hydro && idx.query_river_water(px, py, 0.0, RAIL_MIN_BRIDGE_W_M).is_some())
            || (may_water && !dry_idx.is_dry_land(px, py))
        {
            return true;
        }
    }
    false
}

pub(super) fn spans_to_seg_flags(n_pts: usize, spans: &[[u32; 2]]) -> Vec<bool> {
    let n_seg = n_pts.saturating_sub(1);
    let mut flags = vec![false; n_seg];
    for &[s, e] in spans {
        for k in (s as usize)..(e as usize).min(n_seg) {
            flags[k] = true;
        }
    }
    flags
}

pub(super) fn seg_flags_to_spans(flags: &[bool]) -> Vec<[u32; 2]> {
    let mut out = Vec::new();
    let mut k = 0usize;
    while k < flags.len() {
        if !flags[k] {
            k += 1;
            continue;
        }
        let s = k;
        while k + 1 < flags.len() && flags[k + 1] {
            k += 1;
        }
        out.push([s as u32, (k + 1) as u32]);
        k += 1;
    }
    out
}

pub(super) fn map_spans_to_sanitized(raw_pts: &[Point2D], out_pts: &[Point2D], spans: &[[u32; 2]]) -> Option<Vec<[u32; 2]>> {
    if spans.is_empty() || out_pts.len() < 2 {
        return None;
    }
    let nearest = |target: Point2D, lo: usize| -> usize {
        let mut best_i = lo;
        let mut best_d2 = f64::INFINITY;
        for (i, p) in out_pts.iter().enumerate().skip(lo) {
            let d2 = (p[0] - target[0]).powi(2) + (p[1] - target[1]).powi(2);
            if d2 < best_d2 {
                best_d2 = d2;
                best_i = i;
            }
        }
        best_i
    };
    let mut mapped = Vec::with_capacity(spans.len());
    let mut cursor = 0usize;
    for &[s, e] in spans {
        let ps = raw_pts[(s as usize).min(raw_pts.len() - 1)];
        let pe = raw_pts[(e as usize).min(raw_pts.len() - 1)];
        let ns = nearest(ps, cursor);
        let ne = nearest(pe, ns);
        if ne > ns {
            mapped.push([ns as u32, ne as u32]);
            cursor = ne;
        }
    }
    if mapped.is_empty() { None } else { Some(mapped) }
}
