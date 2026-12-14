//! Anti-longitudinal-immersion valley-flank deflection, waterfall avoidance, perpendicular
//! bank-to-bank crossing snapping, and `Route.bridge_spans` / `Route.ferry_spans` extraction.

use super::river_bridge_probes::{
    compute_wet_run_alignment, deflect_around_waterfall, deflect_out_of_water, emit_smooth_dry_approach, push_pt_dedup,
    snap_perpendicular_crossing, subdivide_near_hydro, trim_crossing_to_banks,
};
use super::river_crossing_index::{get_river_crossing_index, RiverCrossingIndex};
use super::route_bridge_cleanup::{
    extract_bridge_and_ferry_spans, smooth_deflected_bank_run, unfold_and_collapse_v_spikes,
};
use super::terminal_wet_bridge::emit_terminal_wet_run;
use crate::core::WorldState;
use crate::gen::det_geo::haversine_meters;
use crate::gen::det_math::det_cos;
use crate::gen::polities::rendered_dry_land_index::get_rendered_dry_land_index;
use crate::gen::spline::Point2D;
use fmg_js::jsb::Float32Array;

const DEG_TO_RAD: f64 = std::f64::consts::PI / 180.0;
pub const MAX_WORLD_BRIDGE_SPAN_M: f64 = 300.0;

pub struct BridgedLandRoute {
    pub coordinates: Float32Array,
    pub bridge_spans: Vec<[u32; 2]>,
    pub ferry_spans: Vec<[u32; 2]>,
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
        .map(|p| {
            if idx.bbox_has_hydro(*p, *p, 0.0) {
                idx.query_river_water(p[0], p[1], 0.0, min_bridge_w)
            } else {
                None
            }
        })
        .collect();

    let mut clean: Vec<Point2D> = Vec::with_capacity(dense.len() + 16);
    let mut i = 0usize;
    while i < dense.len() {
        if wet_hits[i].is_none() {
            push_pt_dedup(&mut clean, dense[i]);
            i += 1;
            continue;
        }
        let run_start = i;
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
        let entry_dry = dense[run_start - 1];
        let exit_dry = dense[run_end + 1];
        let mid_idx = (run_start + run_end) / 2;
        let mid_hit = wet_hits[mid_idx].unwrap();
        let entry_to_exit_m = haversine_meters(entry_dry[0], entry_dry[1], exit_dry[0], exit_dry[1], r);

        let cos_lat = det_cos(mid_hit.axis_pt[1] * DEG_TO_RAD).max(0.15);
        let m_lon = m_per_deg * cos_lat;
        let nx = -mid_hit.tangent[1];
        let ny = mid_hit.tangent[0];
        let s_entry = (entry_dry[0] - mid_hit.axis_pt[0]) * m_lon * nx
            + (entry_dry[1] - mid_hit.axis_pt[1]) * m_per_deg * ny;
        let s_exit = (exit_dry[0] - mid_hit.axis_pt[0]) * m_lon * nx
            + (exit_dry[1] - mid_hit.axis_pt[1]) * m_per_deg * ny;
        let same_bank = s_entry * s_exit > 0.0;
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
            let bdx = (b1[0] - b0[0]) * m_lon;
            let bdy = (b1[1] - b0[1]) * m_per_deg;
            let bl = bdx.hypot(bdy).max(1e-6);
            let out_in = [-bdx / bl, -bdy / bl];
            let out_out = [bdx / bl, bdy / bl];
            emit_smooth_dry_approach(state, idx, &mut clean, entry_dry, b0, true, out_in, max_w, min_bridge_w, r, m_per_deg, true);
            push_pt_dedup(&mut clean, b1);
            emit_smooth_dry_approach(state, idx, &mut clean, b1, exit_dry, false, out_out, max_w, min_bridge_w, r, m_per_deg, false);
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
        i = run_end + 1;
    }
    clean
}

/// Resamples long segments near rivers/waterfalls, deflects longitudinal river immersion &
/// waterfall grazes onto dry valley flanks (with second-pass chord cleanup), snaps transverse
/// river crossings perpendicularly bank-to-bank, and emits `bridge_spans` / `ferry_spans`.
pub fn sanitize_and_bridge_land_route(state: &WorldState, raw_coords: &[f32], _is_paved: bool) -> BridgedLandRoute {
    let n_raw = raw_coords.len() / 2;
    if n_raw < 2 {
        return BridgedLandRoute {
            coordinates: Float32Array::from(raw_coords.to_vec()),
            bridge_spans: Vec::new(),
            ferry_spans: Vec::new(),
        };
    }

    let idx = get_river_crossing_index(state);
    let r = state.meta.planet_radius_meters;
    let m_per_deg = std::f64::consts::PI * r / 180.0;
    let min_bridge_w = 8.0;

    let raw_pts: Vec<Point2D> = (0..n_raw).map(|i| [raw_coords[i * 2] as f64, raw_coords[i * 2 + 1] as f64]).collect();
    // Subdivide segments near rivers finely (~36 m) so even narrow streams cannot slip between
    // consecutive vertices and leave long unsnapped crossing chords!
    let mut dense = subdivide_near_hydro(&raw_pts, &idx, r, min_bridge_w, 36.0);

    // Deflect interior points out of waterfall exclusion zones (pinning endpoints).
    for i in 1..dense.len().saturating_sub(1) {
        if idx.near_waterfall(dense[i][0], dense[i][1], 0.0) {
            dense[i] = deflect_around_waterfall(state, &idx, dense[i], m_per_deg);
        }
    }

    // Pass 1: deflect longitudinal runs & snap transverse crossings.
    let mut clean = deflect_and_snap_pass(state, &idx, &dense, min_bridge_w, r, m_per_deg);

    // Pass 2: verify no deflected chord still runs longitudinally along a curving meander!
    // (Skip perpendicular wide-estuary ferry crossings where |dot(dir, tangent)| < 0.45.)
    let mut run_m = 0.0;
    let mut run_max_w = 0.0f64;
    let mut run_par_w = 0.0;
    let mut needs_refine = false;
    for w in clean.windows(2) {
        let len_m = haversine_meters(w[0][0], w[0][1], w[1][0], w[1][1], r);
        let mid = [(w[0][0] + w[1][0]) * 0.5, (w[0][1] + w[1][1]) * 0.5];
        if idx.bbox_has_hydro(mid, mid, 0.0) {
            if let Some(h) = idx.query_river_water(mid[0], mid[1], 0.0, min_bridge_w) {
                let cos_lat = det_cos(mid[1] * DEG_TO_RAD).max(0.15);
                let sdx = (w[1][0] - w[0][0]) * m_per_deg * cos_lat;
                let sdy = (w[1][1] - w[0][1]) * m_per_deg;
                let sl = sdx.hypot(sdy).max(1e-6);
                let par = ((sdx / sl) * h.tangent[0] + (sdy / sl) * h.tangent[1]).abs();
                run_m += len_m;
                run_par_w += par * len_m;
                run_max_w = run_max_w.max(h.width_m);
                if (run_m > (run_max_w * 1.45).max(220.0) && (run_par_w / run_m) > 0.45)
                    || run_m > (run_max_w * 3.0).max(500.0)
                {
                    needs_refine = true;
                    break;
                }
                continue;
            }
        }
        run_m = 0.0;
        run_max_w = 0.0;
        run_par_w = 0.0;
    }
    if needs_refine {
        let refined = subdivide_near_hydro(&clean, &idx, r, min_bridge_w, 24.0);
        clean = deflect_and_snap_pass(state, &idx, &refined, min_bridge_w, r, m_per_deg);
    }

    let dry_idx = get_rendered_dry_land_index(state);

    // Unfold confluence backtrack triangles (`Route #446`), collapse same-bank V-spikes (`Qinan`),
    // and simplify rapid multi-bridge zigzags (`Tovala Flour Mill`).
    clean = unfold_and_collapse_v_spikes(state, &idx, clean, min_bridge_w, r, m_per_deg);

    // Trim any remaining long crossing segments strictly to exact bank abutments so dry approaches
    // are never bundled into bridge/ferry spans.
    let mut trimmed: Vec<Point2D> = Vec::with_capacity(clean.len() + 16);
    if !clean.is_empty() {
        push_pt_dedup(&mut trimmed, clean[0]);
        for w in clean.windows(2) {
            let len_m = haversine_meters(w[0][0], w[0][1], w[1][0], w[1][1], r);
            if len_m > 110.0 {
                if let Some((p0, p1)) = trim_crossing_to_banks(&idx, &dry_idx, w[0], w[1], len_m, min_bridge_w) {
                    push_pt_dedup(&mut trimmed, p0);
                    push_pt_dedup(&mut trimmed, p1);
                }
            }
            push_pt_dedup(&mut trimmed, w[1]);
        }
    }
    clean = trimmed;

    let (bridge_spans, ferry_spans) =
        extract_bridge_and_ferry_spans(&idx, &dry_idx, &clean, min_bridge_w, r, MAX_WORLD_BRIDGE_SPAN_M);

    let mut flat: Vec<f32> = Vec::with_capacity(clean.len() * 2);
    for p in clean {
        flat.push(p[0] as f32);
        flat.push(p[1] as f32);
    }
    BridgedLandRoute { coordinates: Float32Array::from(flat), bridge_spans, ferry_spans }
}
