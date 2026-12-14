//! Span conversion, remapping, wet-segment probing, and `Route.bridge_spans` extraction helpers.

use super::rail_hydro_deflect::RAIL_MIN_BRIDGE_W_M;
use crate::gen::det_geo::haversine_meters;
use crate::gen::polities::rendered_dry_land_index::RenderedDryLandIndex;
use crate::gen::road_graph::lake_dry_index::LakePolygonIndex;
use crate::gen::road_graph::river_crossing_index::RiverCrossingIndex;
use crate::gen::spline::Point2D;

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
