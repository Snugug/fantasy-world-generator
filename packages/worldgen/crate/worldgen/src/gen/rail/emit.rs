//! Port of packages/generator/src/rail/emit.ts.
//!
//! One rail route per stretch of track between two stations, smoothed and drawn.
//!
//! The parts (emit-chains, emit-trunks, emit-routes) share one context, [`Emit`]: each part's state
//! is a field, filled in order, and its closures are methods implemented in the part's file.

use super::emit_args::EmitRailArgs;
use super::emit_chains::EmitChains;
use super::emit_trunks::EmitTrunks;
use crate::core::Route;

/// The box of a polyline (lon/lat as f64): least x, greatest x, least y, greatest y.
pub fn track_box(a: &[f32]) -> [f64; 4] {
    let mut min_x = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for i in 0..a.len() / 2 {
        let x = a[2 * i] as f64;
        let y = a[2 * i + 1] as f64;
        if x < min_x {
            min_x = x;
        }
        if x > max_x {
            max_x = x;
        }
        if y < min_y {
            min_y = y;
        }
        if y > max_y {
            max_y = y;
        }
    }
    [min_x, max_x, min_y, max_y]
}

/// Whether polyline `a` properly crosses polyline `b` anywhere but at a shared point (both lon/lat, flat).
pub fn crosses_track(a: &[f32], b: &[f32]) -> bool {
    if a.len() / 2 < 2 || b.len() / 2 < 2 {
        return false;
    }
    crosses_track_boxed(a, &track_box(a), b, &track_box(b))
}

/// `crosses_track` with both lines' boxes worked out beforehand (`track_box`).
pub fn crosses_track_boxed(a: &[f32], a_box: &[f64; 4], b: &[f32], b_box: &[f64; 4]) -> bool {
    let na = a.len() / 2;
    let nb = b.len() / 2;
    if na < 2 || nb < 2 {
        return false;
    }
    let [a_min_x, a_max_x, a_min_y, a_max_y] = *a_box;
    let [b_min_x, b_max_x, b_min_y, b_max_y] = *b_box;
    // Lines whose boxes do not meet cannot cross (the same test each pair of their pieces is put to below).
    if a_max_x < b_min_x || b_max_x < a_min_x || a_max_y < b_min_y || b_max_y < a_min_y {
        return false;
    }
    let cross = |ox: f64, oy: f64, px: f64, py: f64, qx: f64, qy: f64| -> f64 { (px - ox) * (qy - oy) - (py - oy) * (qx - ox) };
    for i in 0..na - 1 {
        let ax0 = a[2 * i] as f64;
        let ay0 = a[2 * i + 1] as f64;
        let ax1 = a[2 * i + 2] as f64;
        let ay1 = a[2 * i + 3] as f64;
        // A piece clear of the other line's box crosses none of its pieces.
        if fmg_js::max(ax0, ax1) < b_min_x
            || b_max_x < fmg_js::min(ax0, ax1)
            || fmg_js::max(ay0, ay1) < b_min_y
            || b_max_y < fmg_js::min(ay0, ay1)
        {
            continue;
        }
        for j in 0..nb - 1 {
            let bx0 = b[2 * j] as f64;
            let by0 = b[2 * j + 1] as f64;
            let bx1 = b[2 * j + 2] as f64;
            let by1 = b[2 * j + 3] as f64;
            if fmg_js::max(ax0, ax1) < fmg_js::min(bx0, bx1) || fmg_js::max(bx0, bx1) < fmg_js::min(ax0, ax1) {
                continue;
            }
            if fmg_js::max(ay0, ay1) < fmg_js::min(by0, by1) || fmg_js::max(by0, by1) < fmg_js::min(ay0, ay1) {
                continue;
            }
            let d1 = cross(ax0, ay0, ax1, ay1, bx0, by0);
            let d2 = cross(ax0, ay0, ax1, ay1, bx1, by1);
            let d3 = cross(bx0, by0, bx1, by1, ax0, ay0);
            let d4 = cross(bx0, by0, bx1, by1, ax1, ay1);
            let eps = 1e-12;
            if ((d1 > eps && d2 < -eps) || (d1 < -eps && d2 > eps)) && ((d3 > eps && d4 < -eps) || (d3 < -eps && d4 > eps)) {
                return true;
            }
        }
    }
    false
}

/// The context the parts of `emitStationToStationRoutes` share: its arguments and each part's state.
pub struct Emit<'e, 'a> {
    pub args: EmitRailArgs<'e, 'a>,
    pub chains: EmitChains,
    pub trunks: EmitTrunks,
}

/// `emitStationToStationRoutes(...)`: one rail route per stretch of track between two consecutive
/// stations, smoothed. The TS defaults of the optional arguments are: `crossing_tangent` none
/// (`|_, _| None`), `continuing_first` `|_, _, _| None`, `station_stretches` `&[]`, `memo` a fresh
/// `create_rail_plan_memo()`.
pub fn emit_station_to_station_routes(args: EmitRailArgs<'_, '_>) -> Vec<Route> {
    let mut emit = Emit { args, chains: EmitChains::default(), trunks: EmitTrunks::default() };
    emit.emit_chains();
    emit.emit_trunks();
    emit.emit_routes();
    std::mem::take(&mut emit.trunks.out)
}
