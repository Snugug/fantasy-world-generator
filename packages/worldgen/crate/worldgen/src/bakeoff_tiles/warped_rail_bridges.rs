//! Post-warp railway river/estuary bridge deck tagging (`scalar_b = 5` double-track / `6` single-track)
//! matching `packages/tiles/src/city-tile/tag-warped-rail-bridges.ts`.

use super::local_poly_geom::{clamp_arc_outside, merge_intervals, slice_polyline_by_arc};
use super::macro_adjust::{throat_end_radius, CityHubAdjustCtx};
use super::rail_river_guard::find_chord_hit_river_ids;
use super::rail_river_guard_index::{classify_point_in_river, CityLocalRiverGuard};
use crate::math::len2;

pub const RAIL_BRIDGE_SCALAR_B: f32 = 5.0;
pub const BRIDGE_ABUTMENT_OVERLAP_M: f64 = 6.0;
pub const MIN_BRIDGE_WET_SPAN_M: f64 = 6.0;
const MIN_END_PIECE_UNITS: f64 = 9.0;

struct RiverCityEntry<'a> {
    city: &'a CityHubAdjustCtx,
    guard: &'a CityLocalRiverGuard,
    min_x: f64,
    min_y: f64,
    max_x: f64,
    max_y: f64,
}

fn collect_run_wet_intervals(
    run: &[[f64; 2]],
    cum: &[f64],
    near: &[&RiverCityEntry<'_>],
    is_wet: impl Fn(f64, f64) -> bool,
    step_u: f64,
) -> Vec<[f64; 2]> {
    let mut raw_wet = Vec::new();
    let mut prev_wet = is_wet(run[0][0], run[0][1]);
    let mut cur_start = if prev_wet { Some(0.0) } else { None };
    for i in 0..run.len() - 1 {
        let (a, b) = (run[i], run[i + 1]);
        let s_a = cum[i];
        let seg_len = cum[i + 1] - s_a;
        if seg_len < 1e-5 { continue; }
        let (min_x, max_x) = (a[0].min(b[0]), a[0].max(b[0]));
        let (min_y, max_y) = (a[1].min(b[1]), a[1].max(b[1]));
        let seg_near = near.iter().any(|rc| {
            rc.max_x >= min_x && rc.min_x <= max_x && rc.max_y >= min_y && rc.min_y <= max_y
                && !find_chord_hit_river_ids(
                    rc.guard,
                    (a[0] - rc.city.origin_x) / rc.city.scale,
                    (rc.city.origin_y - a[1]) / rc.city.scale,
                    (b[0] - rc.city.origin_x) / rc.city.scale,
                    (rc.city.origin_y - b[1]) / rc.city.scale,
                    0.0,
                )
                .is_empty()
        });
        if !seg_near && !prev_wet { continue; }
        let steps = (seg_len / step_u).ceil().clamp(1.0, 200.0) as usize;
        let mut prev_t = 0.0;
        for k in 1..=steps {
            let t = k as f64 / steps as f64;
            let w = is_wet(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t);
            if w != prev_wet {
                let (mut lo, mut hi) = (prev_t, t);
                for _ in 0..10 {
                    let m = (lo + hi) * 0.5;
                    if is_wet(a[0] + (b[0] - a[0]) * m, a[1] + (b[1] - a[1]) * m) == prev_wet { lo = m; } else { hi = m; }
                }
                let cross_s = s_a + seg_len * ((lo + hi) * 0.5);
                if w {
                    cur_start = Some(cross_s);
                } else if let Some(st) = cur_start.take() {
                    raw_wet.push([st, cross_s]);
                }
            }
            prev_t = t;
            prev_wet = w;
        }
    }
    if let Some(st) = cur_start {
        raw_wet.push([st, cum[run.len() - 1]]);
    }
    raw_wet
}

fn bridge_stretches_of_run(run: &[[f64; 2]], cum: &[f64], near: &[&RiverCityEntry<'_>]) -> Vec<[f64; 2]> {
    let total_len = cum[run.len() - 1];
    let scale = near[0].city.scale;
    let in_throat = |tx: f64, ty: f64| -> bool {
        near.iter().any(|rc| {
            let Some(ref th) = rc.city.throat else { return false };
            let (dx, dy) = (tx - th.hx, ty - th.hy);
            let len = throat_end_radius(th, dx, dy, 0);
            dx * dx + dy * dy <= len * len + 1e-6
        })
    };
    let is_wet = |tx: f64, ty: f64| -> bool {
        !in_throat(tx, ty)
            && near.iter().any(|rc| {
                let (dx_o, dy_o) = (tx - rc.city.origin_x, ty - rc.city.origin_y);
                let cover_r = rc.city.max_influence.max(1_150.0 * rc.city.scale);
                dx_o * dx_o + dy_o * dy_o <= cover_r * cover_r
                    && classify_point_in_river(rc.guard, dx_o / rc.city.scale, -dy_o / rc.city.scale, 0.0).0
            })
    };
    let raw_wet = collect_run_wet_intervals(run, cum, near, is_wet, (2.5 * scale).max(0.5));
    let merged_wet = merge_intervals(raw_wet, 0.5 * scale);
    let min_wet_u = MIN_BRIDGE_WET_SPAN_M * scale;
    let abut_u = BRIDGE_ABUTMENT_OVERLAP_M * scale;
    let min_end_u = (MIN_END_PIECE_UNITS * scale.min(1.0)).max(0.5);
    let mut expanded = Vec::new();
    for [w0, w1] in merged_wet {
        if w1 - w0 < min_wet_u { continue; }
        let mut b0 = clamp_arc_outside(run, cum, (w0 - abut_u).max(0.0), w0, in_throat);
        let mut b1 = clamp_arc_outside(run, cum, (w1 + abut_u).min(total_len), w1, in_throat);
        if b0 > 0.0 && b0 < min_end_u { b0 = 0.0; }
        if b1 < total_len && total_len - b1 < min_end_u { b1 = total_len; }
        if (b0 == 0.0 || b1 == total_len) && b1 - b0 < min_end_u { continue; }
        if b1 - b0 >= min_wet_u {
            expanded.push([b0, b1]);
        }
    }
    expanded
}

/// The points of one drawn run of track.
type Run = Vec<[f64; 2]>;

fn split_one_run_for_bridges(
    run: &[[f64; 2]],
    river_cities: &[RiverCityEntry<'_>],
    plain_runs: &mut Vec<Run>,
    bridge_runs: &mut Vec<Run>,
) {
    if run.len() < 2 { return; }
    let (mut r_min_x, mut r_min_y, mut r_max_x, mut r_max_y) =
        (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
    for &[x, y] in run {
        r_min_x = r_min_x.min(x); r_min_y = r_min_y.min(y);
        r_max_x = r_max_x.max(x); r_max_y = r_max_y.max(y);
    }
    let near: Vec<&RiverCityEntry<'_>> = river_cities
        .iter()
        .filter(|rc| rc.max_x >= r_min_x && rc.min_x <= r_max_x && rc.max_y >= r_min_y && rc.min_y <= r_max_y)
        .collect();
    if near.is_empty() { plain_runs.push(run.to_vec()); return; }
    let mut cum = vec![0.0; run.len()];
    for i in 1..run.len() {
        cum[i] = cum[i - 1] + len2(run[i][0] - run[i - 1][0], run[i][1] - run[i - 1][1]);
    }
    let total_len = cum[run.len() - 1];
    if total_len < 1e-4 { plain_runs.push(run.to_vec()); return; }
    let expanded = bridge_stretches_of_run(run, &cum, &near);
    if expanded.is_empty() { plain_runs.push(run.to_vec()); return; }
    let mut cursor = 0.0;
    for [b0, b1] in merge_intervals(expanded, 1e-4) {
        if b0 > cursor + 1e-4 {
            let piece = slice_polyline_by_arc(run, &cum, cursor, b0);
            if piece.len() >= 2 { plain_runs.push(piece); }
        }
        let bridge = slice_polyline_by_arc(run, &cum, b0, b1);
        if bridge.len() >= 2 { bridge_runs.push(bridge); }
        cursor = b1;
    }
    if cursor < total_len - 1e-4 {
        let piece = slice_polyline_by_arc(run, &cum, cursor, total_len);
        if piece.len() >= 2 { plain_runs.push(piece); }
    }
}

/// Subdivides post-warp city rail polylines at exact wet river/estuary bank crossings (`>= 6 m`
/// wet span, `+6 m` dry abutment overlap on each bank) into `(plain_runs, bridge_runs)`.
pub fn tag_warped_rail_bridges(
    runs: &[Vec<[f64; 2]>],
    cities: &[CityHubAdjustCtx],
) -> (Vec<Run>, Vec<Run>) {
    let river_cities: Vec<RiverCityEntry<'_>> = cities
        .iter()
        .filter_map(|city| {
            if !city.has_hub || city.scale <= 1e-9 { return None; }
            let guard = city.river_guard.as_deref()?;
            if !guard.has_rivers { return None; }
            Some(RiverCityEntry {
                city,
                guard,
                min_x: city.origin_x + guard.river_min_x * city.scale,
                max_x: city.origin_x + guard.river_max_x * city.scale,
                min_y: city.origin_y - guard.river_max_y * city.scale,
                max_y: city.origin_y - guard.river_min_y * city.scale,
            })
        })
        .collect();
    if river_cities.is_empty() {
        return (runs.to_vec(), Vec::new());
    }
    let (mut plain_runs, mut bridge_runs) = (Vec::new(), Vec::new());
    for run in runs {
        split_one_run_for_bridges(run, &river_cities, &mut plain_runs, &mut bridge_runs);
    }
    (plain_runs, bridge_runs)
}
