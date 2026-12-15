//! Migration-point confinement validator for Howard–Knutson meander evolution.

use super::meander_resample::{coastal_smoothstep, floodplain_freedom};
use super::river_grid::RiverSpatialGrid;
use super::terrain_surface::HydroSurface;
use crate::core::terrain_surface::ground_candidates_of::{
    ground_candidates_of, smooth_ground_elevation_with_candidates,
};
use crate::gen::spline::Point2D;
use crate::gen::terrain_ground::Ground;

#[allow(clippy::too_many_arguments)]
pub(super) fn is_valid_migration_pt(
    surf: &HydroSurface<'_>,
    grd: &Ground,
    grid: &RiverSpatialGrid,
    cand: Point2D,
    valley_axis: &[Point2D],
    valley_elev: &[f64],
    h_source: f64,
    upstream_elev: f64,
    freedom: f64,
    width_m: f64,
    belt_mult: f64,
    idx: usize,
    n: usize,
    cell_hint: &mut usize,
) -> Option<f64> {
    let v_idx = ((idx as f64 / (n.max(2) - 1) as f64) * (valley_axis.len().saturating_sub(1) as f64)).round() as usize;
    let v_idx = v_idx.min(valley_axis.len().saturating_sub(1));
    let max_belt_upper = surf.avg_cell_spacing_m * 1.15;
    let dist_axis = surf.dist_m(cand, valley_axis[v_idx]);
    if dist_axis > max_belt_upper {
        return None;
    }
    let belt_base = (width_m * belt_mult).max(4600.0);
    if dist_axis > belt_base * 1.75 {
        return None;
    }
    if dist_axis > belt_base * 0.55 {
        let belt_half_w = (belt_base * surf.terrace_belt_factor(cand[0], cand[1])).min(max_belt_upper);
        if dist_axis > belt_half_w {
            return None;
        }
    }
    let c = surf.nearest_cell(cand[0], cand[1], *cell_hint);
    *cell_hint = c;
    if !surf.is_strictly_inland_at_cell(cand, c) {
        return None;
    }
    if idx + 5 < n && surf.is_near_ocean_cell(c) {
        let setback_m = (width_m * 0.90 + 180.0).clamp(220.0, 620.0);
        if surf.water_boundary.has_shoreline_within(cand, setback_m, 0) {
            return None;
        }
    }
    let cands = ground_candidates_of(surf.state, &grd.field, c as u32, &grd.table);
    let h_cand = smooth_ground_elevation_with_candidates(
        cands,
        surf.state.mesh.cell_lon[c] as f64,
        surf.state.mesh.cell_lat[c] as f64,
        surf.state.cells.elevation_meters[c] as f64,
        cand[0],
        cand[1],
    );
    let terrace_wall = 3.0 + 5.5 * freedom * freedom;
    let max_h = (valley_elev[v_idx] + terrace_wall).min(upstream_elev + terrace_wall).min(h_source + 0.5);
    if h_cand > max_h {
        return None;
    }
    if idx < n.saturating_sub(6) {
        let min_sep = (width_m * 1.8).max(350.0);
        if grid.too_close_to_other_river(surf, cand, min_sep) {
            return None;
        }
    }
    Some(h_cand)
}

/// Evaluates HK curvature migration + valley-wall validation for vertices `2..n-2` in parallel
/// (bit-exact with sequential evaluation because `prefix_min_e` is precomputed from `elevs`).
#[allow(clippy::too_many_arguments)]
pub(super) fn migrate_hk_vertices(
    surf: &HydroSurface<'_>,
    grd: &Ground,
    grid: &RiverSpatialGrid,
    prev: &[Point2D],
    pts: &mut [Point2D],
    elevs: &mut [f64],
    erod_valid: &mut [u8],
    slopes: &[f64],
    widths: &[f64],
    dist_mouth: &[f64],
    seg_ds: &[f64],
    r0: &[f64],
    m_lon_at: &[f64],
    normals: &[[f64; 2]],
    valley_axis: &[Point2D],
    valley_elev: &[f64],
    h_source: f64,
    is_ocean_mouth: bool,
    capture_oxbows: bool,
    decay_min_m: f64,
    belt_mult: f64,
    step_gain: f64,
    damp_len: f64,
    omega: f64,
    gamma: f64,
) {
    let n = prev.len();
    if n <= 4 {
        return;
    }
    let m_lat = surf.m_per_deg_lat;
    let lookback = 28usize;
    let mut run_min = elevs[0];
    let mut prev_e = elevs[1];
    let mut cell_hint = surf.nearest_cell(prev[0][0], prev[0][1], 0);
    for i in 2..n - 2 {
        run_min = run_min.min(prev_e);
        prev_e = elevs[i];
        let freedom = floodplain_freedom(slopes[i]);
        if freedom < 0.08 {
            continue;
        }
        let end_taper = ((i.min(n - 1 - i) as f64) / 5.0).clamp(0.0, 1.0)
            * coastal_smoothstep(dist_mouth[i], damp_len);
        if end_taper <= 1e-4 {
            continue;
        }
        let ds = seg_ds[i].max(80.0);
        let inv_alpha = (ds * 2.2).max(widths[i] * 3.2).max(decay_min_m * 0.78);
        let neg_inv_alpha = -1.0 / inv_alpha;
        let arc_cut = inv_alpha * 12.0;

        let mut w_sum = 1.0;
        let mut r_sum = r0[i];
        let mut arc_back = 0.0;
        let lo = i.saturating_sub(lookback).max(1);
        for j in (lo..i).rev() {
            arc_back += seg_ds[j].max(80.0);
            if arc_back > arc_cut {
                break;
            }
            let wt = (arc_back * neg_inv_alpha).exp();
            w_sum += wt;
            r_sum += wt * r0[j];
        }
        let r_eff = omega * r0[i] + gamma * (r_sum / w_sum.max(1e-9));
        let inland_ox_zone = !is_ocean_mouth || dist_mouth[i] > (damp_len * 2.0).max(16_000.0);
        let flat_inland = capture_oxbows && freedom >= 0.70 && inland_ox_zone;
        let l_scale = if flat_inland {
            (widths[i] * 6.8).max(ds * 1.95).min(1120.0)
        } else {
            ds
        };
        let raw_disp = r_eff * l_scale * l_scale * step_gain * freedom * end_taper;
        let cfl = if flat_inland { ds * 0.44 } else { ds * 0.32 };
        let disp = raw_disp.clamp(-cfl, cfl);
        if disp.abs() < 1.5 {
            continue;
        }
        let ml = m_lon_at[i];
        let cand = [prev[i][0] - (normals[i][0] * disp) / ml, prev[i][1] - (normals[i][1] * disp) / m_lat];
        if let Some(h_cand) = is_valid_migration_pt(
            surf, grd, grid, cand, valley_axis, valley_elev, h_source, run_min, freedom, widths[i], belt_mult, i, n, &mut cell_hint,
        ) {
            pts[i] = cand;
            elevs[i] = h_cand;
            erod_valid[i] = 0;
        }
    }
}
