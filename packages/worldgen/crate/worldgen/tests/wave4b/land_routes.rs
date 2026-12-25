//! 1. Land routes & rural spurs: 0 lake crossings, 0 folded confluence loops / V-spikes, 0 unbridged >= 10 m crossings!

use super::Wave4bStats;
use crate::transport_common::{route_points, segs_cross_2d, turn_deg_lonlat};
use fmg_worldgen::core::geo::haversine_meters;
use fmg_worldgen::core::{Route, RouteMedium, WorldState};
use fmg_worldgen::gen::road_graph::lake_dry_index::LakePolygonIndex;
use fmg_worldgen::gen::road_graph::river_crossing_index::RiverCrossingIndex;
use std::f64::consts::PI;

pub fn audit_land_routes(state: &WorldState, lake_idx: &LakePolygonIndex, river_idx: &RiverCrossingIndex, st: &mut Wave4bStats) {
    let r = state.meta.planet_radius_meters;
    let all_land = state.routes.iter().chain(state.rural_routes.iter().flatten());
    for rt in all_land {
        if rt.medium != RouteMedium::Land {
            continue;
        }
        let n = rt.coordinates.len() >> 1;
        if n < 2 {
            continue;
        }
        let pts = route_points(&rt.coordinates);
        audit_crossings(rt, &pts, (lake_idx, river_idx), r, st);
        // Check local folded crossing triangles (self-intersecting short local window near a bridge/ferry)
        if rt.bridge_spans.is_some() || rt.ferry_spans.is_some() {
            if let Some(i) = first_fold(&pts, r) {
                st.folded_or_vspike_routes.push(format!("fold route#{} @ ({:.4},{:.4})", rt.id, pts[i][0], pts[i][1]));
            }
            if let Some(ref bridges) = rt.bridge_spans {
                for &[bs, be] in bridges {
                    audit_oblique_detour(rt, &pts, (bs as usize, be as usize), river_idx, r, st);
                }
            }
        }
    }
}

/// The first lake crossing, else the first unbridged river crossing, of a land route.
fn audit_crossings(rt: &Route, pts: &[[f64; 2]], (lake_idx, river_idx): (&LakePolygonIndex, &RiverCrossingIndex), r: f64, st: &mut Wave4bStats) {
    let n = pts.len();
    let bridges = rt.bridge_spans.as_deref().unwrap_or(&[]);
    let ferries = rt.ferry_spans.as_deref().unwrap_or(&[]);
    let seg_covered = |k: usize| -> bool {
        bridges.iter().any(|&[s, e]| k >= s as usize && k < e as usize) || ferries.iter().any(|&[s, e]| k >= s as usize && k < e as usize)
    };
    for (k, w) in pts.windows(2).enumerate() {
        if lake_idx.segment_crosses_any_lake(w[0], w[1]) {
            st.lake_crossing_land_routes.push(format!("route#{} ({:.4},{:.4})", rt.id, w[0][0], w[0][1]));
            break;
        }
        if !seg_covered(k) && river_idx.bbox_has_hydro(w[0], w[1], 0.0) {
            let len_m = haversine_meters(w[0][0], w[0][1], w[1][0], w[1][1], r);
            let probes = ((len_m / 12.0).ceil() as usize).clamp(3, 256);
            let mut hit_unbridged = false;
            for s in 1..probes {
                let t = s as f64 / probes as f64;
                let px = w[0][0] + (w[1][0] - w[0][0]) * t;
                let py = w[0][1] + (w[1][1] - w[0][1]) * t;
                if river_idx.query_river_water(px, py, 0.0, 10.0).is_some() {
                    hit_unbridged = true;
                    break;
                }
            }
            if hit_unbridged {
                st.unbridged_trail_crossings.push(format!(
                    "route#{} surf={:?} rural={:?} seg={k}/{} ({:.4},{:.4})",
                    rt.id, rt.surface, rt.to_rural_site_id, n - 1, w[0][0], w[0][1]
                ));
                break;
            }
        }
    }
}

/// The first vertex starting a short self-crossing fold (a segment crossing one up to five on,
/// closing within 800 m).
fn first_fold(pts: &[[f64; 2]], r: f64) -> Option<usize> {
    for i in 0..pts.len().saturating_sub(3) {
        let max_j = (i + 5).min(pts.len() - 2);
        for j in i + 2..=max_j {
            if segs_cross_2d(pts[i], pts[i + 1], pts[j], pts[j + 1]) && haversine_meters(pts[i][0], pts[i][1], pts[j + 1][0], pts[j + 1][1], r) < 800.0 {
                return Some(i);
            }
        }
    }
    None
}

/// The parallelism of segment `a`–`b` to the river tangent `tangent` (metres at `mid`).
fn river_parallelism(a: [f64; 2], b: [f64; 2], mid: [f64; 2], tangent: [f64; 2], m_lat_r: f64) -> f64 {
    let m_lon_r = m_lat_r * (mid[1] * PI / 180.0).cos().max(0.15);
    let dx = (b[0] - a[0]) * m_lon_r;
    let dy = (b[1] - a[1]) * m_lat_r;
    let dl = fmg_worldgen::math::len2(dx, dy).max(1e-6);
    ((dx / dl) * tangent[0] + (dy / dl) * tangent[1]).abs()
}

/// The bank-parallel run leading back from vertex `s_idx`: its length and the vertex it starts at.
fn bank_run_before(pts: &[[f64; 2]], s_idx: usize, river_idx: &RiverCrossingIndex, r: f64) -> (f64, usize) {
    let m_lat_r = r * PI / 180.0;
    let mut bank_run_m = 0.0;
    let mut k = s_idx;
    while k >= 1 {
        let a = pts[k - 1];
        let b = pts[k];
        let seg_m = haversine_meters(a[0], a[1], b[0], b[1], r);
        let mid = [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5];
        if let Some(h) = river_idx.query_river_water(mid[0], mid[1], 45.0, 12.0) {
            if river_parallelism(a, b, mid, h.tangent, m_lat_r) > 0.85 {
                bank_run_m += seg_m;
                k -= 1;
                continue;
            }
        }
        break;
    }
    (bank_run_m, k)
}

/// Wave 5A: check for oblique-crossing > 250 m bank-parallel detour legs leading into a sharp >= 70 deg bridge turn.
fn audit_oblique_detour(rt: &Route, pts: &[[f64; 2]], (s_idx, e_idx): (usize, usize), river_idx: &RiverCrossingIndex, r: f64, st: &mut Wave4bStats) {
    if !(s_idx >= 3 && s_idx < pts.len() && e_idx < pts.len()) {
        return;
    }
    let turn_in = turn_deg_lonlat(pts[s_idx - 1], pts[s_idx], pts[e_idx]);
    if turn_in < 70.0 || turn_in.is_nan() {
        return;
    }
    let (bank_run_m, k) = bank_run_before(pts, s_idx, river_idx, r);
    if !(bank_run_m > 250.0 && e_idx + 1 < pts.len() && turn_deg_lonlat(pts[s_idx], pts[e_idx], pts[e_idx + 1]) >= 70.0) {
        return;
    }
    let m_lat_r = r * PI / 180.0;
    let orig_dx = pts[e_idx + 1][0] - pts[k][0];
    let orig_dy = pts[e_idx + 1][1] - pts[k][1];
    let mid = [(pts[s_idx][0] + pts[e_idx][0]) * 0.5, (pts[s_idx][1] + pts[e_idx][1]) * 0.5];
    if let Some(mh) = river_idx.query_river_water(mid[0], mid[1], 25.0, 12.0) {
        let m_lon_r = m_lat_r * (pts[s_idx][1] * PI / 180.0).cos().max(0.15);
        let dl = fmg_worldgen::math::len2(orig_dx * m_lon_r, orig_dy * m_lat_r).max(1e-6);
        let overall_par = (((orig_dx * m_lon_r) / dl) * mh.tangent[0] + ((orig_dy * m_lat_r) / dl) * mh.tangent[1]).abs();
        if overall_par < 0.86 {
            st.oblique_bank_detours.push(format!("route#{} bank_run={bank_run_m:.0}m turn={turn_in:.0}° par={overall_par:.2}", rt.id));
        }
    }
}

