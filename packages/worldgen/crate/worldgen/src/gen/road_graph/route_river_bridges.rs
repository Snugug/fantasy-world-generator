//! Anti-longitudinal-immersion valley-flank deflection, waterfall avoidance, perpendicular
//! bank-to-bank crossing snapping, and `Route.bridge_spans` / `Route.ferry_spans` extraction.

use super::river_bridge_probes::{deflect_around_waterfall, push_pt_dedup, trim_crossing_to_banks};
use super::hydro_subdivide::subdivide_near_hydro;
use super::river_crossing_index::{get_river_crossing_index, RiverCrossingIndex};
use super::route_bridge_cleanup::{extract_bridge_and_ferry_spans, needs_longitudinal_refinement};
use super::route_spike_cleanup::unfold_and_collapse_v_spikes;
use super::wet_run_routing::deflect_and_snap_pass;
use crate::core::WorldState;
use crate::core::geo::haversine_meters;
use crate::gen::polities::rendered_dry_land_index::{get_rendered_dry_land_index, RenderedDryLandIndex};
use crate::gen::spline::Point2D;
use fmg_js::jsb::Float32Array;

pub use super::river_bridge_probes::{BridgedLandRoute, MAX_WORLD_BRIDGE_SPAN_M};

/// Resamples long segments near rivers/waterfalls, deflects longitudinal river immersion &
/// waterfall grazes onto dry valley flanks (with second-pass chord cleanup), snaps transverse
/// river crossings perpendicularly bank-to-bank, and emits `bridge_spans` / `ferry_spans`.
pub fn sanitize_and_bridge_land_route(state: &WorldState, raw_coords: &[f32], is_paved: bool) -> BridgedLandRoute {
    let idx = get_river_crossing_index(state);
    let dry_idx = get_rendered_dry_land_index(state);
    sanitize_and_bridge_land_route_with(state, &idx, &dry_idx, raw_coords, is_paved)
}

/// Thread-safe (`Sync`) core of `sanitize_and_bridge_land_route` taking pre-resolved indices.
pub fn sanitize_and_bridge_land_route_with(
    state: &WorldState,
    idx: &RiverCrossingIndex,
    dry_idx: &RenderedDryLandIndex,
    raw_coords: &[f32],
    _is_paved: bool,
) -> BridgedLandRoute {
    let n_raw = raw_coords.len() / 2;
    if n_raw < 2 {
        return BridgedLandRoute { coordinates: Float32Array::from(raw_coords.to_vec()), bridge_spans: Vec::new(), ferry_spans: Vec::new() };
    }
    let r = state.meta.planet_radius_meters;
    let m_per_deg = std::f64::consts::PI * r / 180.0;
    let min_bridge_w = 8.0;

    // Exact AABB fast-path: skip allocating `raw_pts` and dense hydro cleanup when dry.
    let near_water = (0..n_raw - 1).any(|i| {
        let a = [raw_coords[i * 2] as f64, raw_coords[i * 2 + 1] as f64];
        let b = [raw_coords[i * 2 + 2] as f64, raw_coords[i * 2 + 3] as f64];
        idx.seg_bbox_hits_hydro(a, b, 120.0, min_bridge_w)
            || idx.segment_near_waterfall(a, b, 120.0)
            || dry_idx.bbox_may_have_water(a, b)
    });
    if !near_water {
        return BridgedLandRoute {
            coordinates: Float32Array::from(raw_coords.to_vec()),
            bridge_spans: Vec::new(),
            ferry_spans: Vec::new(),
        };
    }
    let raw_pts: Vec<Point2D> = (0..n_raw).map(|i| [raw_coords[i * 2] as f64, raw_coords[i * 2 + 1] as f64]).collect();
    // Subdivide segments near rivers finely (~36 m) so even narrow streams cannot slip between
    // consecutive vertices and leave long unsnapped crossing chords!
    let mut dense = subdivide_near_hydro(&raw_pts, idx, r, min_bridge_w, 36.0);

    // Deflect interior points out of waterfall exclusion zones (pinning endpoints).
    for i in 1..dense.len().saturating_sub(1) {
        if idx.near_waterfall(dense[i][0], dense[i][1], 0.0) {
            dense[i] = deflect_around_waterfall(state, idx, dense[i], m_per_deg);
        }
    }

    // Pass 1: deflect longitudinal runs & snap transverse crossings.
    let mut clean = deflect_and_snap_pass(state, idx, &dense, min_bridge_w, r, m_per_deg);

    // Pass 2: verify no deflected chord still runs longitudinally along a curving meander!
    if needs_longitudinal_refinement(idx, &clean, min_bridge_w, r, m_per_deg) {
        let refined = subdivide_near_hydro(&clean, idx, r, min_bridge_w, 24.0);
        clean = deflect_and_snap_pass(state, idx, &refined, min_bridge_w, r, m_per_deg);
    }

    // Unfold confluence backtrack triangles (`Route #446`), collapse same-bank V-spikes (`Qinan`),
    // and simplify rapid multi-bridge zigzags (`Tovala Flour Mill`).
    clean = unfold_and_collapse_v_spikes(state, idx, clean, min_bridge_w, r, m_per_deg);

    // Trim any remaining long crossing segments strictly to exact bank abutments so dry approaches
    // are never bundled into bridge/ferry spans.
    let mut trimmed: Vec<Point2D> = Vec::with_capacity(clean.len() + 16);
    if !clean.is_empty() {
        push_pt_dedup(&mut trimmed, clean[0]);
        for w in clean.windows(2) {
            let len_m = haversine_meters(w[0][0], w[0][1], w[1][0], w[1][1], r);
            if len_m > 110.0 {
                if let Some((p0, p1)) = trim_crossing_to_banks(idx, dry_idx, w[0], w[1], len_m, min_bridge_w) {
                    push_pt_dedup(&mut trimmed, p0);
                    push_pt_dedup(&mut trimmed, p1);
                }
            }
            push_pt_dedup(&mut trimmed, w[1]);
        }
    }
    clean = trimmed;

    let (bridge_spans, ferry_spans) =
        extract_bridge_and_ferry_spans(idx, dry_idx, &clean, min_bridge_w, r, MAX_WORLD_BRIDGE_SPAN_M);

    let mut flat: Vec<f32> = Vec::with_capacity(clean.len() * 2);
    for p in clean {
        flat.push(p[0] as f32);
        flat.push(p[1] as f32);
    }
    BridgedLandRoute { coordinates: Float32Array::from(flat), bridge_spans, ferry_spans }
}

