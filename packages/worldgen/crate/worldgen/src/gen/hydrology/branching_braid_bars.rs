//! Dry gravel & alluvial bar hole synthesis and elevation-guarded polyline smoothing for
//! planar braided river corridors (`branching_braid.rs`).

use super::bank_polygons::{build_streamlined_island, point_in_ring};
use super::branching_braid::quintic_bell;
use super::terrain_surface::HydroSurface;
use crate::core::{Prng, RiverChannel, RiverChannelKind, RiverIslandKind};
use crate::gen::spline::Point2D;
use crate::jsb::Float32Array;

/// Where a braid's bars may lie about its spine: the belt's outer edge on each side and the main
/// thread's offset at each vertex, and the side the main thread keeps to.
#[derive(Clone, Copy)]
pub struct BarLanes<'p> {
    pub left_outer: &'p [f64],
    pub right_outer: &'p [f64],
    pub main_off_arr: &'p [f64],
    pub main_side: f64,
}

/// Synthesizes `2..=7` staggered dry gravel & alluvial bar polygon holes strictly inside the
/// braidplain and strictly clear of the navigable main thalweg `main_off_arr`.
pub fn synthesize_braid_bars(
    surf: &HydroSurface<'_>,
    orig_spine: &[Point2D],
    belt: BarLanes<'_>,
    w_avg: f64,
    max_belt_hw: f64,
    span_m: f64,
    rng: &mut Prng,
) -> Vec<(Vec<Point2D>, RiverIslandKind)> {
    let BarLanes { left_outer, right_outer, main_off_arr, main_side } = belt;
    let seg_n = orig_spine.len();
    let mut bars: Vec<(Vec<Point2D>, RiverIslandKind)> = Vec::new();
    let n_rows = if max_belt_hw >= 230.0 { 2usize } else { 1usize };
    let n_cols = ((span_m / (max_belt_hw * 3.0)).round() as usize).clamp(2, 4);

    for row in 0..n_rows {
        for col in 0..n_cols {
            if bars.len() >= 7 {
                break;
            }
            let u0 = 0.08 + (col as f64 + 0.10 * rng.next_unit()) * (0.84 / n_cols as f64);
            let u1 = (u0 + (0.72 / n_cols as f64) * (0.78 + 0.20 * rng.next_unit())).min(0.93);
            let ka = ((u0 * (seg_n - 1) as f64).round() as usize).clamp(1, seg_n - 4);
            let kb = ((u1 * (seg_n - 1) as f64).round() as usize).clamp(ka + 2, seg_n - 2);
            let k_mid = (ka + kb) / 2;
            let env_mid = quintic_bell(k_mid as f64 / (seg_n - 1) as f64);
            if env_mid < 0.32 {
                continue;
            }

            let avail_min = -right_outer[k_mid] + (w_avg * 0.28).max(18.0);
            let avail_max = left_outer[k_mid] - (w_avg * 0.28).max(18.0);
            let thalweg_clear = (w_avg * 0.36).max(24.0);
            let (lane_lo, lane_hi) = if main_side > 0.0 {
                let cap = (main_off_arr[k_mid] - thalweg_clear).min(avail_max);
                let span_avail = cap - avail_min;
                if span_avail < 38.0 {
                    continue;
                }
                let band = span_avail / n_rows as f64;
                let lo = avail_min + row as f64 * band;
                (lo, lo + band * 0.84)
            } else {
                let floor = (main_off_arr[k_mid] + thalweg_clear).max(avail_min);
                let span_avail = avail_max - floor;
                if span_avail < 38.0 {
                    continue;
                }
                let band = span_avail / n_rows as f64;
                let lo = floor + row as f64 * band;
                (lo, lo + band * 0.84)
            };

            let bar_hw = ((lane_hi - lane_lo) * 0.44).clamp(18.0, max_belt_hw * 0.34);
            let bar_off = 0.5 * (lane_lo + lane_hi);
            let ring = build_streamlined_island(surf, &orig_spine[ka..=kb], bar_off, bar_hw, rng.next_unit() * 97.0);
            if ring.len() >= 6 {
                let kind = if row == 0 && col % 2 == 0 {
                    RiverIslandKind::Alluvial
                } else {
                    RiverIslandKind::GravelBar
                };
                bars.push((ring, kind));
            }
        }
    }
    bars
}

/// Elevation-guarded dry-land polyline smoothing for braided anabranches.
pub fn smooth_channel_dry(surf: &HydroSurface<'_>, pts: &mut [Point2D], passes: usize) {
    if pts.len() < 5 {
        return;
    }
    for _ in 0..passes {
        let prev = pts.to_vec();
        for k in 1..pts.len() - 1 {
            let c = [
                0.25 * prev[k - 1][0] + 0.50 * prev[k][0] + 0.25 * prev[k + 1][0],
                0.25 * prev[k - 1][1] + 0.50 * prev[k][1] + 0.25 * prev[k + 1][1],
            ];
            let h_prev = surf.sample_elev(prev[k][0], prev[k][1]);
            if surf.is_strictly_inland(c, surf.nearest_cell(c[0], c[1], 0))
                && surf.sample_elev(c[0], c[1]) <= h_prev + 0.6
            {
                pts[k] = c;
            }
        }
    }
}

pub(super) fn pack_braid_channel(pts: &[Point2D], flux: &[f64], widths: &[f64]) -> RiverChannel {
    let mut coords = Vec::with_capacity(pts.len() * 2);
    for p in pts {
        coords.push(p[0] as f32);
        coords.push(p[1] as f32);
    }
    RiverChannel {
        kind: RiverChannelKind::Braid,
        coordinates: Float32Array::from(coords),
        discharge_at_vertex: Float32Array::from(flux.iter().map(|&v| v as f32).collect::<Vec<_>>()),
        width_meters_at_vertex: Float32Array::from(widths.iter().map(|&v| v as f32).collect::<Vec<_>>()),
        mouth_blend_at_vertex: None,
        mouth_waterbody_id: -1,
        mouth_opening_span: None,
        navigable: false,
    }
}

/// Whether `p`, once quantized to `f32`, lies inside `braid_outer`.
fn quantized_in_braid(p: Point2D, braid_outer: &[Point2D]) -> bool {
    let q = [p[0] as f32 as f64, p[1] as f32 as f64];
    point_in_ring(q, braid_outer)
}

/// Verifies (and pulls inward toward `orig_spine` if needed) that 100% of `f32`-quantized vertices
/// AND segment midpoints of `ch_pts` lie strictly inside `braid_outer`. Returns `false` if any point
/// still cannot be placed strictly inside `braid_outer`.
pub(super) fn constrain_channel_inside_braid(
    braid_outer: &[Point2D],
    orig_spine: &[Point2D],
    main_woven: &[Point2D],
    ks: &[usize],
    ch_pts: &mut [Point2D],
) -> bool {
    if !pull_vertices_inside_braid(braid_outer, orig_spine, main_woven, ks, ch_pts) {
        return false;
    }
    pull_midpoints_inside_braid(braid_outer, orig_spine, ks, ch_pts);
    let n = ch_pts.len();
    for i in 0..n {
        if !quantized_in_braid(ch_pts[i], braid_outer) {
            return false;
        }
        if i + 1 < n {
            let a = [ch_pts[i][0] as f32 as f64, ch_pts[i][1] as f32 as f64];
            let b = [ch_pts[i + 1][0] as f32 as f64, ch_pts[i + 1][1] as f32 as f64];
            if !point_in_ring([(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5], braid_outer) {
                return false;
            }
        }
    }
    true
}

/// Pulls every vertex outside `braid_outer` toward the spine (or the main thalweg where the
/// spine itself is outside) until it is inside; `false` if one cannot be brought in.
fn pull_vertices_inside_braid(
    braid_outer: &[Point2D],
    orig_spine: &[Point2D],
    main_woven: &[Point2D],
    ks: &[usize],
    ch_pts: &mut [Point2D],
) -> bool {
    let q_in = |p: Point2D| -> bool { quantized_in_braid(p, braid_outer) };
    for i in 0..ch_pts.len() {
        if !q_in(ch_pts[i]) {
            let k = ks[i].min(orig_spine.len() - 1);
            let target = if q_in(orig_spine[k]) { orig_spine[k] } else { main_woven[k] };
            let mut fixed = false;
            for &a in &[0.35_f64, 0.60, 0.82, 1.0] {
                let c = [
                    ch_pts[i][0] * (1.0 - a) + target[0] * a,
                    ch_pts[i][1] * (1.0 - a) + target[1] * a,
                ];
                if q_in(c) {
                    ch_pts[i] = c;
                    fixed = true;
                    break;
                }
            }
            if !fixed {
                return false;
            }
        }
    }
    true
}

/// Up to four passes pulling both ends of any segment whose midpoint is outside `braid_outer`
/// toward the spine.
fn pull_midpoints_inside_braid(braid_outer: &[Point2D], orig_spine: &[Point2D], ks: &[usize], ch_pts: &mut [Point2D]) {
    let n = ch_pts.len();
    for _pass in 0..4 {
        let mut all_mids_ok = true;
        for i in 0..n.saturating_sub(1) {
            let a = [ch_pts[i][0] as f32 as f64, ch_pts[i][1] as f32 as f64];
            let b = [ch_pts[i + 1][0] as f32 as f64, ch_pts[i + 1][1] as f32 as f64];
            let mid = [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5];
            if !point_in_ring(mid, braid_outer) {
                all_mids_ok = false;
                for idx in [i, i + 1] {
                    let k = ks[idx].min(orig_spine.len() - 1);
                    let target = orig_spine[k];
                    ch_pts[idx] = [
                        ch_pts[idx][0] * 0.55 + target[0] * 0.45,
                        ch_pts[idx][1] * 0.55 + target[1] * 0.45,
                    ];
                }
            }
        }
        if all_mids_ok {
            break;
        }
    }
}
