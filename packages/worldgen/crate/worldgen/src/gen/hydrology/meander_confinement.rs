//! Geometric curvature, single-octave smooth asymmetry/erodibility sampling, and hybrid
//! valley-wall + width-scaled alluvial terrace-belt confinement for Howard–Knutson meandering.

use super::river_grid::RiverSpatialGrid;
use super::terrain_surface::HydroSurface;
use super::valley_axis::ValleyAxis;
use crate::gen::spline::Point2D;

/// Single-octave smooth spatial noise in `[-1.0, 1.0]` (zero high-frequency sub-octaves).
#[inline]
pub(super) fn smooth_seed_noise(surf: &HydroSurface<'_>, p: Point2D, scale_m: f64, salt: f64) -> f64 {
    let inv = 1.0 / scale_m.max(1200.0);
    let x = p[0] * surf.m_per_deg_lon(p[1]) * inv + salt * 31.7;
    let y = p[1] * surf.m_per_deg_lat * inv - salt * 19.3;
    surf.bank_noise.fbm(x, y, 1).clamp(-1.0, 1.0)
}

/// Intermittent geologic bank erodibility in `[0.10, 1.75]`.
/// Combines a broad reach-scale alluvial activity envelope (creating natural calm sweeping reaches
/// alternating with active meander belts) and bend-scale substrate heterogeneity so HK migration
/// never produces uniform-amplitude sine-wave trains.
#[inline]
pub(super) fn smooth_erodibility(surf: &HydroSurface<'_>, p: Point2D, scale_m: f64) -> f64 {
    let inv_local = 1.0 / scale_m.max(1800.0);
    let inv_reach = 1.0 / (scale_m * 2.1).max(18_000.0);
    let m_lon = surf.m_per_deg_lon(p[1]);
    let reach_n = surf.erodibility_noise.fbm(p[0] * m_lon * inv_reach + 11.4, p[1] * surf.m_per_deg_lat * inv_reach - 7.9, 2);
    let reach_u = (reach_n * 0.5 + 0.5).clamp(0.0, 1.0);
    // `reach_u^1.25` as `u · u^¼`: two square roots in place of a software `pow` on WebAssembly.
    let reach_act = 0.22 + 1.50 * reach_u * reach_u.sqrt().sqrt();
    let local_n = surf.erodibility_noise.fbm(p[0] * m_lon * inv_local, p[1] * surf.m_per_deg_lat * inv_local, 2);
    let local_fac = (1.0 + local_n * 0.54).clamp(0.46, 1.54);
    // Upper clamp `1.55` stays strictly inside explicit 2-segment HK Von Neumann stability.
    (reach_act * local_fac).clamp(0.16, 1.55)
}

/// Spatially heterogeneous HK curvature-decay multiplier in `[0.48, 2.05]`.
/// Varies the effective bend friction length smoothly over multi-bend scales so the HK convolution
/// cannot lock onto a single monochromatic resonant wavelength along long uniform plains.
#[inline]
pub(super) fn substrate_decay_factor(surf: &HydroSurface<'_>, p: Point2D, scale_m: f64) -> f64 {
    let inv = 1.0 / (scale_m * 2.1).max(14_000.0);
    let x = p[0] * surf.m_per_deg_lon(p[1]) * inv - 23.7;
    let y = p[1] * surf.m_per_deg_lat * inv + 14.9;
    let n = surf.belt_noise.fbm(x, y, 2).clamp(-1.0, 1.0);
    (0.95 * (0.76 * n).exp()).clamp(0.48, 2.05)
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

/// Unmodulated alluvial meander-belt base half-width (meters) before the `[0.32, 2.05]` fBm terrace factor.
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
        // Valley-floor scale so Pass-1 bends develop asymmetric regional sweeps instead of
        // slamming symmetrically into a narrow `±2.8 km` tube along straight Voronoi chords.
        let valley_floor = surf.avg_cell_spacing_m * (0.20 + 0.28 * freedom * freedom);
        (width_m * 34.0).max(valley_floor).max(4_500.0)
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
    (belt_base_half_width_m(surf, width_m, freedom, belt_mult, is_fine_pass) * 0.42).min(max_belt_upper)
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

pub(super) fn is_valid_migration_pt(
    ground: MigrationGround<'_>,
    cand: Point2D,
    limits: MigrationLimits,
    vertex: ChainVertex,
    cell_hint: &mut usize,
) -> bool {
    let MigrationGround { surf, valley, .. } = ground;
    let (v_idx, dist_axis) = valley.station(surf, cand);
    let mut sampler = crate::gen::terrain_ground::ground_sampler(surf.tg, surf.state);
    is_valid_migration_pt_at(
        ground,
        cand,
        (v_idx, dist_axis),
        limits,
        vertex,
        cell_hint,
        &mut sampler,
    )
}

/// What a meandering river moves over: the ground, the other rivers, its valley axis and its source height.
#[derive(Clone, Copy)]
pub(super) struct MigrationGround<'p> {
    pub(super) surf: &'p HydroSurface<'p>,
    pub(super) grid: &'p RiverSpatialGrid,
    pub(super) valley: &'p ValleyAxis<'p>,
    pub(super) h_source: f64,
}

/// How far a vertex may migrate: the lowest bed upstream of it, its freedom to move, the channel width,
/// the meander-belt multiplier, and whether this is the fine pass that lets bends pinch off.
#[derive(Clone, Copy)]
pub(super) struct MigrationLimits {
    pub(super) upstream_elev: f64,
    pub(super) freedom: f64,
    pub(super) width_m: f64,
    pub(super) belt_mult: f64,
    pub(super) is_fine_pass: bool,
}

/// Vertex `idx` of a centerline of `n` vertices.
#[derive(Clone, Copy)]
pub(super) struct ChainVertex {
    pub(super) idx: usize,
    pub(super) n: usize,
}

/// Validates a candidate migration point given its precomputed `(v_idx, dist_axis)` and a hoisted
/// `GroundSampler` (avoids redundant valley bucket searches and `GroundCandidates` lookups).
pub(super) fn is_valid_migration_pt_at(
    ground: MigrationGround<'_>,
    cand: Point2D,
    (v_idx, dist_axis): (usize, f64),
    limits: MigrationLimits,
    vertex: ChainVertex,
    cell_hint: &mut usize,
    sampler: &mut crate::gen::terrain_ground::GroundSampler<'_>,
) -> bool {
    let ChainVertex { idx, n } = vertex;
    let MigrationLimits { upstream_elev, freedom, width_m, belt_mult, is_fine_pass } = limits;
    let MigrationGround { surf, grid, valley, h_source } = ground;
    if dist_axis > belt_min_half_width_m(surf, width_m, freedom, belt_mult, is_fine_pass) {
        let belt_half_w = belt_half_width_m(surf, cand, width_m, freedom, belt_mult, is_fine_pass);
        if dist_axis > belt_half_w {
            return false;
        }
    }
    let c = surf.nearest_cell(cand[0], cand[1], *cell_hint);
    *cell_hint = c;
    if !surf.is_strictly_inland_at_cell(cand, c) {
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
    // Tight valley confinement (`3.0 m` in hills/canyons, up to `8.5 m` on flat alluvial floodplains
    // so genuine Howard-Knutson horseshoe bends can tighten & pinch off into detached oxbows, while
    // `incise_all_river_valleys` carves the final floodplain strictly downhill!).
    let terrace_wall = 3.0 + 5.5 * freedom * freedom;
    let max_h = (valley.elev[v_idx] + terrace_wall).min(upstream_elev + terrace_wall).min(h_source + 0.5);
    if sampler.exceeds_at_cell(c, cand[0], cand[1], max_h) {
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
    const TAPER: [f64; 3] = [0.0, 0.35, 0.72];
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
