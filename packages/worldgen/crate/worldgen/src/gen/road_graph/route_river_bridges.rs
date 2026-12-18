//! Anti-longitudinal-immersion valley-flank deflection, waterfall avoidance, perpendicular
//! bank-to-bank crossing snapping, and `Route.bridge_spans` / `Route.ferry_spans` extraction.

use super::square_crossing::{emit_crossing, CrossingCtx};
use super::river_bridge_probes::{
    compute_wet_run_alignment, deflect_around_waterfall, deflect_out_of_water, push_pt_dedup,
    snap_perpendicular_crossing, trim_crossing_to_banks,
};
use super::hydro_subdivide::subdivide_near_hydro;
use super::river_crossing_index::{get_river_crossing_index, RiverCrossingIndex};
use super::route_bridge_cleanup::{
    extract_bridge_and_ferry_spans, needs_longitudinal_refinement, smooth_deflected_bank_run,
    unfold_and_collapse_v_spikes,
};
use super::terminal_wet_bridge::emit_terminal_wet_run;
use crate::core::WorldState;
use crate::core::geo::haversine_meters;
use crate::gen::polities::rendered_dry_land_index::{get_rendered_dry_land_index, RenderedDryLandIndex};
use crate::gen::spline::Point2D;
use fmg_js::jsb::Float32Array;

pub use super::river_bridge_probes::{BridgedLandRoute, MAX_WORLD_BRIDGE_SPAN_M};
const DEG_TO_RAD: f64 = std::f64::consts::PI / 180.0;

/// Whether the path leaves the water of the wet run `run_start..=run_end` on the bank it entered
/// from. Its offset from the river's centreline (the nearest centreline point to the path point)
/// turns with the river round a bend, and reverses only where the path crosses the centreline: an
/// even count of reversals from the dry point before the run to the dry point after it is one bank.
fn wet_run_stays_on_one_bank(
    dense: &[Point2D],
    wet_hits: &[Option<super::river_crossing_index::RiverWaterHit>],
    run_start: usize,
    run_end: usize,
    m_lon: f64,
    m_lat: f64,
) -> bool {
    let offset = |p: Point2D, k: usize| {
        let axis = wet_hits[k].unwrap().axis_pt;
        [(p[0] - axis[0]) * m_lon, (p[1] - axis[1]) * m_lat]
    };
    let ends = [offset(dense[run_start - 1], run_start), offset(dense[run_end + 1], run_end)];
    let offsets = std::iter::once(ends[0]).chain((run_start..=run_end).map(|k| offset(dense[k], k))).chain([ends[1]]);
    let mut last: Option<[f64; 2]> = None;
    let mut crossings = 0;
    for d in offsets.filter(|d| crate::math::len2(d[0], d[1]) > 0.5) {
        if last.is_some_and(|l| l[0] * d[0] + l[1] * d[1] < 0.0) {
            crossings += 1;
        }
        last = Some(d);
    }
    crossings % 2 == 0
}

fn deflect_and_snap_pass(
    state: &WorldState,
    idx: &RiverCrossingIndex,
    dense: &[Point2D],
    min_bridge_w: f64,
    r: f64,
    m_per_deg: f64,
) -> Vec<Point2D> {
    let wet_hits: Vec<Option<super::river_crossing_index::RiverWaterHit>> = dense
        .iter()
        .map(|p| idx.query_river_water(p[0], p[1], 0.0, min_bridge_w))
        .collect();

    let mut clean: Vec<Point2D> = Vec::with_capacity(dense.len() + 16);
    let mut i = 0usize;
    // The road laid before this index belongs to an earlier crossing: an approach never takes it back.
    let mut floor_after_crossing = 0usize;
    while i < dense.len() {
        if wet_hits[i].is_none() {
            push_pt_dedup(&mut clean, dense[i]);
            i += 1;
            continue;
        }
        let run_start = i;
        let floor = floor_after_crossing;
        let mut run_end = i;
        let mut max_w = wet_hits[i].unwrap().width_m;
        let mut run_len_m = 0.0;
        while run_end + 1 < dense.len() && wet_hits[run_end + 1].is_some() {
            run_len_m += haversine_meters(
                dense[run_end][0],
                dense[run_end][1],
                dense[run_end + 1][0],
                dense[run_end + 1][1],
                r,
            );
            run_end += 1;
            max_w = max_w.max(wet_hits[run_end].unwrap().width_m);
        }
        if run_start == 0 || run_end + 1 == dense.len() {
            emit_terminal_wet_run(
                state,
                idx,
                dense,
                &wet_hits,
                run_start,
                run_end,
                run_len_m,
                max_w,
                min_bridge_w,
                m_per_deg,
                &mut clean,
            );
            i = run_end + 1;
            continue;
        }
        let mut next_i = run_end + 1;
        let entry_dry = dense[run_start - 1];
        let exit_dry = dense[run_end + 1];
        let mid_idx = (run_start + run_end) / 2;
        let mid_hit = wet_hits[mid_idx].unwrap();
        let entry_to_exit_m = haversine_meters(entry_dry[0], entry_dry[1], exit_dry[0], exit_dry[1], r);

        let cos_lat = f64::cos(mid_hit.axis_pt[1] * DEG_TO_RAD).max(0.15);
        let m_lon = m_per_deg * cos_lat;
        let same_bank = wet_run_stays_on_one_bank(dense, &wet_hits, run_start, run_end, m_lon, m_per_deg);
        let mean_align = compute_wet_run_alignment(dense, &wet_hits, run_start, run_end, m_per_deg);
        let is_longitudinal = same_bank
            || (run_len_m > (max_w * 3.5).max(450.0) && mean_align > 0.86)
            || run_len_m > (max_w * 6.0).max(750.0);

        if is_longitudinal {
            // Strictly stay on ONE consistent bank (entry_dry's side) — never flip sides mid-run!
            let mut cur_ref = entry_dry;
            let mut deflected_pts: Vec<Point2D> = Vec::new();
            for k in run_start..=run_end {
                let h = wet_hits[k].unwrap();
                if let Some(moved) = deflect_out_of_water(
                    state,
                    idx,
                    dense[k],
                    h.axis_pt,
                    h.tangent,
                    h.width_m,
                    cur_ref,
                    m_per_deg,
                    false,
                ) {
                    deflected_pts.push(moved);
                    cur_ref = moved;
                }
            }
            // If entry_dry's bank was completely blocked (e.g. coastal/lake flank), try exit_dry's bank
            // consistently for the entire run instead of ping-ponging!
            if deflected_pts.is_empty() && !same_bank {
                let mut alt_ref = exit_dry;
                for k in (run_start..=run_end).rev() {
                    let h = wet_hits[k].unwrap();
                    if let Some(moved) = deflect_out_of_water(
                        state,
                        idx,
                        dense[k],
                        h.axis_pt,
                        h.tangent,
                        h.width_m,
                        alt_ref,
                        m_per_deg,
                        false,
                    ) {
                        deflected_pts.push(moved);
                        alt_ref = moved;
                    }
                }
                deflected_pts.reverse();
            }
            smooth_deflected_bank_run(state, idx, &mut deflected_pts, min_bridge_w);
            if !same_bank && entry_to_exit_m > 25.0 {
                // Pick the tightest perpendicular crossing near the exit end using that point's OWN local tangent!
                let mut best_cross: Option<(Point2D, Point2D, f64, usize)> = None;
                for pk in (run_start..=run_end).rev() {
                    let ph = wet_hits[pk].unwrap();
                    let approach_pt = deflected_pts
                        .get(pk - run_start)
                        .copied()
                        .or_else(|| deflected_pts.last().copied())
                        .unwrap_or(entry_dry);
                    if let Some((b0, b1, span)) = snap_perpendicular_crossing(
                        state,
                        idx,
                        approach_pt,
                        dense[pk],
                        exit_dry,
                        ph.tangent,
                        ph.width_m,
                        m_per_deg,
                    ) {
                        if best_cross.is_none_or(|(_, _, bs, _)| span < bs) {
                            best_cross = Some((b0, b1, span, pk - run_start));
                        }
                        if span <= ph.width_m * 1.35 + 40.0 {
                            break;
                        }
                    }
                }
                if let Some((b0, b1, _, cut_k)) = best_cross {
                    // Trim deflected_pts at `cut_k` so we NEVER overshoot past `b0` and fold backwards
                    // into a confluence triangle loop (`Route #446` class)!
                    for pt in deflected_pts.into_iter().take(cut_k + 1) {
                        push_pt_dedup(&mut clean, pt);
                    }
                    push_pt_dedup(&mut clean, b0);
                    push_pt_dedup(&mut clean, b1);
                } else {
                    for pt in deflected_pts {
                        push_pt_dedup(&mut clean, pt);
                    }
                }
            } else {
                for pt in deflected_pts {
                    push_pt_dedup(&mut clean, pt);
                }
            }
        } else if let Some((b0, b1, _)) = snap_perpendicular_crossing(
            state,
            idx,
            entry_dry,
            dense[mid_idx],
            exit_dry,
            mid_hit.tangent,
            max_w,
            m_per_deg,
        ) {
            let cx = CrossingCtx { state, idx, dense, wet_hits: &wet_hits, min_bridge_w, r, m_per_deg, m_lon, max_w };
            next_i = emit_crossing(&cx, &mut clean, floor, (run_start, run_end), (b0, b1));
        } else {
            let mut cur_ref = entry_dry;
            for k in run_start..=run_end {
                let h = wet_hits[k].unwrap();
                if let Some(moved) = deflect_out_of_water(
                    state,
                    idx,
                    dense[k],
                    h.axis_pt,
                    h.tangent,
                    h.width_m,
                    cur_ref,
                    m_per_deg,
                    false,
                ) {
                    push_pt_dedup(&mut clean, moved);
                    cur_ref = moved;
                } else {
                    push_pt_dedup(&mut clean, dense[k]);
                }
            }
        }
        floor_after_crossing = clean.len();
        i = next_i;
    }
    clean
}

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

    let raw_pts: Vec<Point2D> = (0..n_raw).map(|i| [raw_coords[i * 2] as f64, raw_coords[i * 2 + 1] as f64]).collect();
    // Exact AABB fast-path: skip dense hydro subdivision/cleanup when no segment comes near any river, waterfall, or waterbody.
    if !raw_pts.windows(2).any(|w| {
        idx.seg_bbox_hits_hydro(w[0], w[1], 120.0, min_bridge_w)
            || idx.segment_near_waterfall(w[0], w[1], 120.0)
            || dry_idx.bbox_may_have_water(w[0], w[1])
    }) {
        return BridgedLandRoute {
            coordinates: Float32Array::from(raw_coords.to_vec()),
            bridge_spans: Vec::new(),
            ferry_spans: Vec::new(),
        };
    }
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

