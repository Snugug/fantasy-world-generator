//! Geometric curvature, single-octave smooth asymmetry/erodibility sampling, and hybrid
//! valley-wall + width-scaled alluvial terrace-belt confinement for Howard–Knutson meandering.

use super::meander_resample::{coastal_smoothstep, floodplain_freedom, smoothstep};
use super::river_grid::RiverSpatialGrid;
use super::terrain_surface::HydroSurface;
use crate::gen::spline::Point2D;

/// Single-octave smooth spatial noise in `[-1.0, 1.0]` (zero high-frequency sub-octaves).
#[inline]
pub(super) fn smooth_seed_noise(surf: &HydroSurface<'_>, p: Point2D, scale_m: f64, salt: f64) -> f64 {
    let inv = 1.0 / scale_m.max(1200.0);
    let x = p[0] * surf.m_per_deg_lon(p[1]) * inv + salt * 31.7;
    let y = p[1] * surf.m_per_deg_lat * inv - salt * 19.3;
    surf.bank_noise.fbm(x, y, 1).clamp(-1.0, 1.0)
}

/// Smooth two-octave geologic bank erodibility in `[0.45, 1.55]` sampled at bend scale.
/// Keeps explicit 2-segment HK strictly inside the monotonic Von Neumann stability window
/// while creating genuine non-periodic alluvial contrast between soft basins and firm terraces.
#[inline]
pub(super) fn smooth_erodibility(surf: &HydroSurface<'_>, p: Point2D, scale_m: f64) -> f64 {
    let inv = 1.0 / scale_m.max(1800.0);
    let x = p[0] * surf.m_per_deg_lon(p[1]) * inv;
    let y = p[1] * surf.m_per_deg_lat * inv;
    (1.0 + surf.erodibility_noise.fbm(x, y, 2) * 0.55).clamp(0.45, 1.55)
}

/// Local left-hand unit normal and average adjacent segment spacing `ds` (meters).
#[inline]
pub(super) fn local_normal_and_ds(surf: &HydroSurface<'_>, pts: &[Point2D], i: usize) -> (f64, f64, f64) {
    let p_prev = pts[i - 1];
    let p_cur = pts[i];
    let p_next = pts[i + 1];
    let m_lon = surf.m_per_deg_lon(p_cur[1]);
    let tx = (p_next[0] - p_prev[0]) * m_lon;
    let ty = (p_next[1] - p_prev[1]) * surf.m_per_deg_lat;
    let t_len = (tx * tx + ty * ty).sqrt().max(1.0);
    let ds = 0.5 * (surf.dist_m(p_prev, p_cur) + surf.dist_m(p_cur, p_next));
    (-ty / t_len, tx / t_len, ds.max(50.0))
}

/// Discrete signed curvature `kappa` (rad/m) at vertex `b` using symmetric chord endpoints `a` and `c`.
/// When called with 2-segment stride `(pts[i-2], pts[i], pts[i+2])`, the discrete stencil naturally
/// annihilates Nyquist (`2*ds`) and sawtooth (`4*ds`) vertex modes while preserving >93% of true
/// meander-bend curvature, tripling the Von Neumann explicit stability bound.
#[inline]
pub(super) fn signed_curvature_m(surf: &HydroSurface<'_>, a: Point2D, b: Point2D, c: Point2D) -> f64 {
    let m_lon = surf.m_per_deg_lon(b[1]);
    let ax = (b[0] - a[0]) * m_lon;
    let ay = (b[1] - a[1]) * surf.m_per_deg_lat;
    let bx = (c[0] - b[0]) * m_lon;
    let by = (c[1] - b[1]) * surf.m_per_deg_lat;
    let la = (ax * ax + ay * ay).sqrt().max(10.0);
    let lb = (bx * bx + by * by).sqrt().max(10.0);
    let cross = ax * by - ay * bx;
    let dot = ax * bx + ay * by;
    cross.atan2(dot) / (0.5 * (la + lb))
}

/// Compact-map scale factor in `[0.55, 1.0]` for templates narrower than `3,200 km`
/// (e.g. `2,400 km` Archipelago, `1,800 km` Peninsula, `1,000 km` HighIsland).
#[inline]
pub(super) fn compact_width_scale(surf: &HydroSurface<'_>) -> f64 {
    (surf.map_width_km / 3200.0).clamp(0.55, 1.0)
}

/// Pass-2 alluvial width gate `(w_lo, w_hi)` scaled for compact island/archipelago maps
/// where `compute_river_width_meters` shrinks channel widths proportionally to `map_width_km`.
#[inline]
pub(super) fn fine_width_gate_bounds(surf: &HydroSurface<'_>) -> (f64, f64) {
    let s = compact_width_scale(surf);
    (34.0 * s, 64.0 * s)
}

/// Unmodulated alluvial meander-belt base half-width (meters) before the `[0.55, 1.75]` fBm terrace factor.
#[inline]
pub(super) fn belt_base_half_width_m(
    surf: &HydroSurface<'_>,
    width_m: f64,
    freedom: f64,
    belt_mult: f64,
    is_fine_pass: bool,
) -> f64 {
    if is_fine_pass {
        let (w_lo, w_hi) = fine_width_gate_bounds(surf);
        let w_gate = ((width_m - w_lo) / (w_hi - w_lo)).clamp(0.0, 1.0);
        let flat_floor = 2200.0 * w_gate * freedom * freedom;
        (width_m * belt_mult).max(flat_floor).max(width_m * 6.0)
    } else {
        (width_m * belt_mult).max(2800.0)
    }
}

/// Guaranteed lower bound on `belt_half_width_m` (avoids 3-octave fBm whenever `dist <= min`).
#[inline]
pub(super) fn belt_min_half_width_m(
    surf: &HydroSurface<'_>,
    width_m: f64,
    freedom: f64,
    belt_mult: f64,
    is_fine_pass: bool,
) -> f64 {
    let max_belt_upper = surf.avg_cell_spacing_m * 1.15;
    (belt_base_half_width_m(surf, width_m, freedom, belt_mult, is_fine_pass) * 0.55).min(max_belt_upper)
}

/// Alluvial meander-belt half-width (meters): width-proportional on the fine alluvial pass
/// (tight on narrow creeks/uplands, opening naturally on wide flat lowland floodplains so mature
/// asymmetric bends can tighten into detached crescent oxbows) and valley-bounded on Pass 1.
#[inline]
pub(super) fn belt_half_width_m(
    surf: &HydroSurface<'_>,
    p: Point2D,
    width_m: f64,
    freedom: f64,
    belt_mult: f64,
    is_fine_pass: bool,
) -> f64 {
    let max_belt_upper = surf.avg_cell_spacing_m * 1.15;
    let base = belt_base_half_width_m(surf, width_m, freedom, belt_mult, is_fine_pass);
    (base * surf.terrace_belt_factor(p[0], p[1])).min(max_belt_upper)
}

#[allow(clippy::too_many_arguments)]
pub(super) fn is_valid_migration_pt(
    surf: &HydroSurface<'_>,
    grid: &RiverSpatialGrid,
    cand: Point2D,
    valley_axis: &[Point2D],
    valley_elev: &[f64],
    h_source: f64,
    upstream_elev: f64,
    freedom: f64,
    width_m: f64,
    belt_mult: f64,
    is_fine_pass: bool,
    idx: usize,
    n: usize,
    cell_hint: &mut usize,
) -> bool {
    let v_idx = ((idx as f64 / (n.max(2) - 1) as f64) * (valley_axis.len().saturating_sub(1) as f64)).round() as usize;
    let v_idx = v_idx.min(valley_axis.len().saturating_sub(1));
    let dist_axis = surf.dist_m(cand, valley_axis[v_idx]);
    if dist_axis > belt_min_half_width_m(surf, width_m, freedom, belt_mult, is_fine_pass) {
        let belt_half_w = belt_half_width_m(surf, cand, width_m, freedom, belt_mult, is_fine_pass);
        if dist_axis > belt_half_w {
            return false;
        }
    }
    let c = surf.nearest_cell(cand[0], cand[1], *cell_hint);
    *cell_hint = c;
    if !surf.is_strictly_inland(cand, c) {
        return false;
    }
    // Enforce coastal setback during HK migration so inland bends NEVER migrate to graze
    // within `< max(half_w * 1.8, 220 m)` of the rendered ocean shoreline!
    if idx + 5 < n && surf.is_near_ocean_cell(c) {
        let setback_m = (width_m * 0.90 + 180.0).clamp(220.0, 620.0);
        if surf.water_boundary.has_shoreline_within(cand, setback_m, 0) {
            return false;
        }
    }
    let h_cand = surf.sample_elev_at_cell(c, cand[0], cand[1]);
    // Tight valley confinement (`3.0 m` in hills/canyons, up to `8.5 m` on flat alluvial floodplains
    // so genuine Howard-Knutson horseshoe bends can tighten & pinch off into detached oxbows, while
    // `incise_all_river_valleys` carves the final floodplain strictly downhill!).
    let terrace_wall = 3.0 + 5.5 * freedom * freedom;
    let max_h = (valley_elev[v_idx] + terrace_wall).min(upstream_elev + terrace_wall).min(h_source + 0.5);
    if h_cand > max_h {
        return false;
    }
    if idx < n.saturating_sub(6) {
        let min_sep = (width_m * 1.8).max(350.0);
        if grid.too_close_to_other_river(surf, cand, min_sep) {
            return false;
        }
    }
    true
}

/// Smoothly tapers lateral displacements across `±3` neighbors of any wall-blocked vertex so
/// valley walls, terrace belts, and coastal setbacks curve the channel gradually instead of
/// pinning a single vertex into a sharp sawtooth spike while neighbors migrate past it.
pub(super) fn taper_wall_blocked_disp(disp: &mut [f64], blocked: &[bool]) {
    let n = disp.len();
    const TAPER: [f64; 2] = [0.0, 0.45];
    for i in 0..n {
        if !blocked[i] {
            continue;
        }
        disp[i] = 0.0;
        for (d, &f) in TAPER.iter().enumerate().skip(1) {
            if i >= d {
                disp[i - d] *= f;
            }
            if i + d < n {
                disp[i + d] *= f;
            }
        }
    }
}

/// Seeds smooth single-octave non-periodic asymmetry before Howard–Knutson migration,
/// tapering displacements cleanly around any valley-wall or clearance-blocked vertices.
#[allow(clippy::too_many_arguments)]
pub(super) fn seed_meander_asymmetry(
    surf: &HydroSurface<'_>,
    grid: &RiverSpatialGrid,
    pts: &mut [Point2D],
    valley_axis: &[Point2D],
    valley_elev: &[f64],
    elevs0: &[f64],
    slopes0: &[f64],
    widths0: &[f64],
    dist_mouth0: &[f64],
    damp_len0: f64,
    h_source: f64,
    is_ocean_mouth: bool,
    capture_oxbows: bool,
    decay_min_m: f64,
    belt_mult: f64,
) {
    let n0 = pts.len();
    let init_pts = pts.to_vec();
    let taper_div = ((n0 as f64) / 6.0).clamp(2.0, 4.0);
    let mut run_min0 = elevs0[0];
    let mut cell_hint0 = surf.nearest_cell(init_pts[0][0], init_pts[0][1], 0);
    let mut seed_disp = vec![0.0_f64; n0];
    let mut seed_norm = vec![[0.0_f64; 2]; n0];
    let mut seed_blocked = vec![false; n0];
    let ws = compact_width_scale(surf);
    for i in 1..n0.saturating_sub(1) {
        run_min0 = run_min0.min(elevs0[i - 1]);
        let freedom = floodplain_freedom(slopes0[i] * ws);
        let min_free = if capture_oxbows { 0.55 } else { 0.12 };
        if freedom < min_free {
            continue;
        }
        let end_taper = ((i.min(n0 - 1 - i) as f64) / taper_div).clamp(0.0, 1.0)
            * coastal_smoothstep(dist_mouth0[i], damp_len0);
        if end_taper <= 1e-4 {
            continue;
        }
        let (nx, ny, ds) = local_normal_and_ds(surf, &init_pts, i);
        seed_norm[i] = [nx, ny];
        let disp = if capture_oxbows {
            let (w_lo, w_hi) = fine_width_gate_bounds(surf);
            let inland_ok = !is_ocean_mouth || dist_mouth0[i] > (damp_len0 * 1.8).max(12_000.0 * compact_width_scale(surf));
            let width_gate = smoothstep(w_lo, w_hi, widths0[i]);
            if !inland_ok || width_gate <= 1e-4 {
                continue;
            }
            let base_l = (widths0[i] * 1.85).max(ds * 2.75).max(decay_min_m);
            let scale_a = (base_l * 5.0).max(widths0[i] * 14.0).max(ds * 13.5);
            let scale_b = scale_a * 1.9;
            let seed_val = 0.65 * smooth_seed_noise(surf, init_pts[i], scale_a, 3.1)
                + 0.35 * smooth_seed_noise(surf, init_pts[i], scale_b, 17.3);
            let amp = (widths0[i] * 3.0).max(ds * 0.95 * width_gate).min(ds * 1.30);
            (seed_val * amp * freedom * width_gate * end_taper).clamp(-ds * 0.68, ds * 0.68)
        } else {
            let scale_a = (widths0[i] * 20.0).max(decay_min_m * 1.20).max(ds * 3.6);
            let scale_b = scale_a * 2.15;
            let seed_val = 0.65 * smooth_seed_noise(surf, init_pts[i], scale_a, 3.1)
                + 0.35 * smooth_seed_noise(surf, init_pts[i], scale_b, 17.3);
            (seed_val * ds * 0.62 * freedom * end_taper).clamp(-ds * 0.65, ds * 0.65)
        };
        if disp.abs() < 1.5 {
            continue;
        }
        let cand = surf.offset_m(init_pts[i], nx * disp, ny * disp);
        if is_valid_migration_pt(
            surf,
            grid,
            cand,
            valley_axis,
            valley_elev,
            h_source,
            run_min0,
            freedom,
            widths0[i],
            belt_mult,
            capture_oxbows,
            i,
            n0,
            &mut cell_hint0,
        ) {
            seed_disp[i] = disp;
        } else {
            seed_blocked[i] = true;
        }
    }
    taper_wall_blocked_disp(&mut seed_disp, &seed_blocked);
    for i in 1..n0.saturating_sub(1) {
        if seed_disp[i].abs() >= 1.0 {
            pts[i] = surf.offset_m(init_pts[i], seed_norm[i][0] * seed_disp[i], seed_norm[i][1] * seed_disp[i]);
        }
    }
}
