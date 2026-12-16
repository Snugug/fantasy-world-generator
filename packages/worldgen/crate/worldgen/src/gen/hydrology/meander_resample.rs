//! Valley-axis relaxation, uniform & adaptive sub-km resampling, and slope/width profiling.

use super::terrain_surface::HydroSurface;
use crate::core::compute_river_width_meters;
use crate::gen::spline::{eval_barry_goldman, Point2D};
use rayon::prelude::*;

pub const MAX_RIVER_VERTICES: usize = 2400;

#[inline]
pub fn smoothstep(edge0: f64, edge1: f64, x: f64) -> f64 {
    let t = ((x - edge0) / (edge1 - edge0).max(1e-12)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

/// Calibrated floodplain freedom for a ~13.4 km Voronoi mesh (1.0 on open lowlands, 0.22 in steep ravines
/// so hillside tributaries curve organically through terrain instead of drawing ruler-straight chords).
#[inline]
pub fn floodplain_freedom(slope: f64) -> f64 {
    if slope <= 0.0024 {
        1.0
    } else if slope >= 0.016 {
        0.22
    } else {
        1.0 - 0.78 * smoothstep(0.0024, 0.016, slope)
    }
}

/// Valley confinement width factor (1.0 in open floodplains, 0.82 in steep bedrock canyons).
/// Gentle valley-scale confinement prevents local slope steps from inverting confluence widths.
#[inline]
pub fn canyon_width_factor(slope: f64) -> f64 {
    1.0 - 0.18 * smoothstep(0.004, 0.020, slope)
}

/// Relax raw Voronoi chain vertices strictly downhill on dry land before resampling.
pub fn relax_valley_axis(
    surf: &HydroSurface<'_>,
    pts: &mut [Point2D],
    hint_cells: &[usize],
    h_source: f64,
) {
    if pts.len() < 4 {
        return;
    }
    let mut pots: Vec<f64> = pts
        .iter()
        .enumerate()
        .map(|(i, &p)| surf.sample_filled_potential(p[0], p[1], hint_cells[i.min(hint_cells.len() - 1)]))
        .collect();

    for _ in 0..3 {
        let prev = pts.to_vec();
        for i in 1..pts.len() - 1 {
            let cand = [
                0.25 * prev[i - 1][0] + 0.5 * prev[i][0] + 0.25 * prev[i + 1][0],
                0.25 * prev[i - 1][1] + 0.5 * prev[i][1] + 0.25 * prev[i + 1][1],
            ];
            let hint = hint_cells[i.min(hint_cells.len() - 1)];
            if !surf.is_dry_land(cand[0], cand[1], hint) {
                continue;
            }
            let h_cand = surf.sample_elev(cand[0], cand[1]);
            if h_cand > h_source + 2.0 {
                continue;
            }
            let pot_cand = surf.sample_filled_potential(cand[0], cand[1], hint);
            if pot_cand <= pots[i - 1] + 0.05 {
                pts[i] = cand;
                pots[i] = pot_cand;
            }
        }
    }
}

/// Resamples `(pts, flux)` along arc length to uniform spacing `target_ds_m`.
pub fn resample_uniform(
    surf: &HydroSurface<'_>,
    pts: &[Point2D],
    flux: &[f64],
    target_ds_m: f64,
    max_verts: usize,
) -> (Vec<Point2D>, Vec<f64>) {
    if pts.len() < 2 {
        return (pts.to_vec(), flux.to_vec());
    }
    let mut cum = vec![0.0; pts.len()];
    for i in 1..pts.len() {
        cum[i] = cum[i - 1] + surf.dist_m(pts[i - 1], pts[i]);
    }
    let total = *cum.last().unwrap_or(&0.0);
    if total < 1.0 {
        return (pts.to_vec(), flux.to_vec());
    }
    let raw_steps = (total / target_ds_m.max(80.0)).round() as usize;
    let steps = raw_steps.clamp(2, max_verts.saturating_sub(1).max(2));
    let ds = total / steps as f64;

    let mut out_pts = Vec::with_capacity(steps + 1);
    let mut out_flux = Vec::with_capacity(steps + 1);
    let mut seg = 0usize;
    let mut max_f = flux[0];

    for k in 0..=steps {
        let s = if k == steps { total } else { k as f64 * ds };
        while seg + 2 < pts.len() && cum[seg + 1] < s {
            seg += 1;
        }
        let seg_len = (cum[seg + 1] - cum[seg]).max(1e-9);
        let t = ((s - cum[seg]) / seg_len).clamp(0.0, 1.0);
        let p = [
            pts[seg][0] + (pts[seg + 1][0] - pts[seg][0]) * t,
            pts[seg][1] + (pts[seg + 1][1] - pts[seg][1]) * t,
        ];
        let f = flux[seg] + (flux[seg + 1] - flux[seg]) * t;
        max_f = max_f.max(f);
        out_pts.push(p);
        out_flux.push(max_f);
    }
    (out_pts, out_flux)
}

/// Each segment of `pts`: its length and the vertex spacing it is refined to (meters).
fn segment_spacing(surf: &HydroSurface<'_>, pts: &[Point2D], flux: &[f64]) -> Vec<(f64, f64)> {
    let mut sampler = crate::gen::terrain_ground::ground_sampler(surf.tg, surf.state);
    pts.windows(2)
        .zip(flux)
        .map(|(w, &f)| {
            let mid = [(w[0][0] + w[1][0]) * 0.5, (w[0][1] + w[1][1]) * 0.5];
            let target = if sampler.sample(mid[0], mid[1]) < 650.0 {
                (compute_river_width_meters(f, surf.map_width_km) * 1.35).clamp(190.0, 320.0)
            } else {
                750.0
            };
            (surf.dist_m(w[0], w[1]), target)
        })
        .collect()
}

/// Adaptive refinement: sub-km spacing (`260..440 m`) on all lowland/habitable valleys (`elev < 650 m`),
/// coarser on alpine headwaters, strictly bounded by `MAX_RIVER_VERTICES`.
pub fn refine_adaptive(
    surf: &HydroSurface<'_>,
    pts: &[Point2D],
    flux: &[f64],
) -> (Vec<Point2D>, Vec<f64>) {
    if pts.len() < 2 {
        return (pts.to_vec(), flux.to_vec());
    }
    let segs = segment_spacing(surf, pts, flux);
    let est_total = 1.0 + segs.iter().map(|&(len, target)| (len / target).ceil().max(1.0)).sum::<f64>();

    let scale = if est_total > MAX_RIVER_VERTICES as f64 {
        est_total / (MAX_RIVER_VERTICES - 16) as f64
    } else {
        1.0
    };

    let mut out_pts = Vec::with_capacity((est_total / scale) as usize + 8);
    let mut out_flux = Vec::with_capacity((est_total / scale) as usize + 8);
    out_pts.push(pts[0]);
    out_flux.push(flux[0]);
    let mut max_f = flux[0];

    let mut cell_hint = surf.nearest_cell(pts[0][0], pts[0][1], 0);
    for i in 0..pts.len() - 1 {
        let (len, target) = segs[i];
        let target = target * scale;
        let sub = ((len / target).round() as usize).clamp(1, 24);
        let p0 = if i > 0 { pts[i - 1] } else { pts[i] };
        let p1 = pts[i];
        let p2 = pts[i + 1];
        let p3 = if i + 2 < pts.len() { pts[i + 2] } else { pts[i + 1] };
        let f0 = flux[i];
        let f1 = flux[i + 1];

        for s in 1..=sub {
            let t = s as f64 / sub as f64;
            let cand = eval_barry_goldman(p0, p1, p2, p3, t);
            let p = if s == sub {
                p2
            } else {
                cell_hint = surf.nearest_cell(cand[0], cand[1], cell_hint);
                if surf.is_strictly_inland_at_cell(cand, cell_hint) {
                    cand
                } else {
                    [p1[0] + (p2[0] - p1[0]) * t, p1[1] + (p2[1] - p1[1]) * t]
                }
            };
            max_f = max_f.max(f0 + (f1 - f0) * t);
            out_pts.push(p);
            out_flux.push(max_f);
        }
    }
    (out_pts, out_flux)
}

/// Computes local valley slopes (positive downhill) and baseline hydraulic widths along `pts`.
pub fn compute_slopes_and_widths(
    surf: &HydroSurface<'_>,
    pts: &[Point2D],
    flux: &[f64],
    is_lake_outlet: bool,
) -> (Vec<f64>, Vec<f64>, Vec<f64>) {
    compute_slopes_and_widths_capped(surf, pts, flux, is_lake_outlet, None)
}

/// Same as `compute_slopes_and_widths`, optionally capping the headwater spring taper strictly
/// upstream of `first_confluence_idx` so a parent stem is NEVER spring-tapered at a confluence.
pub fn compute_slopes_and_widths_capped(
    surf: &HydroSurface<'_>,
    pts: &[Point2D],
    flux: &[f64],
    is_lake_outlet: bool,
    first_confluence_idx: Option<usize>,
) -> (Vec<f64>, Vec<f64>, Vec<f64>) {
    let n = pts.len();
    let elevs = surf.sample_elevs_chain(pts);
    let win = (n / 18).clamp(4, 14).min(n.saturating_sub(1).max(1));
    let slopes: Vec<f64> = (0..n)
        .map(|i| {
            let lo = i.saturating_sub(win);
            let hi = (i + win).min(n - 1);
            ((elevs[lo] - elevs[hi]) / surf.dist_m(pts[lo], pts[hi]).max(200.0)).max(0.0)
        })
        .collect();
    let mut taper_end = ((n as f64 * 0.20).ceil() as usize).max(4).min(n.saturating_sub(1));
    if let Some(fc) = first_confluence_idx {
        taper_end = taper_end.min(fc.saturating_sub(2));
    }
    let widths = flux
        .iter()
        .zip(&slopes)
        .enumerate()
        .map(|(i, (&f, &slope))| {
            let spring = if is_lake_outlet || taper_end == 0 || i >= taper_end {
                1.0
            } else {
                let u = i as f64 / taper_end.max(1) as f64;
                0.12 + 0.88 * (u * u * (3.0 - 2.0 * u))
            };
            (compute_river_width_meters(f, surf.map_width_km) * spring * canyon_width_factor(slope)).max(6.0)
        })
        .collect();
    (elevs, slopes, widths)
}

/// Offsets a headwater spring organically off the Voronoi cell centroid toward an uphill ridge
/// flank so rivers emerge from hillsides rather than dead-center beneath cell/forest labels.
pub fn offset_spring_from_cell_center(surf: &HydroSurface<'_>, src: usize, next_cell: Option<usize>) -> Point2D {
    let mesh = &surf.state.mesh;
    let cells = &surf.state.cells;
    let c0 = [mesh.cell_lon[src] as f64, mesh.cell_lat[src] as f64];
    let h0 = cells.elevation_meters[src] as f64;
    let m_lon = surf.m_per_deg_lon(c0[1]);
    let s = mesh.cell_neighbor_offsets[src] as usize;
    let e = mesh.cell_neighbor_offsets[src + 1] as usize;
    let (mut ux, mut uy) = (0.0_f64, 0.0_f64);
    for i in s..e {
        let nb = mesh.cell_neighbor_ids[i] as usize;
        if cells.waterbody_id[nb] != -1 {
            continue;
        }
        let dh = (cells.elevation_meters[nb] as f64 - h0).max(0.0);
        if dh > 0.5 {
            let dx = (mesh.cell_lon[nb] as f64 - c0[0]) * m_lon;
            let dy = (mesh.cell_lat[nb] as f64 - c0[1]) * surf.m_per_deg_lat;
            let l = (dx * dx + dy * dy).sqrt().max(1.0);
            ux += (dx / l) * dh;
            uy += (dy / l) * dh;
        }
    }
    if crate::math::len2(ux, uy) < 1e-3 {
        if let Some(nc) = next_cell {
            ux = (c0[0] - mesh.cell_lon[nc] as f64) * m_lon;
            uy = (c0[1] - mesh.cell_lat[nc] as f64) * surf.m_per_deg_lat;
        }
    }
    let len = crate::math::len2(ux, uy).max(1.0);
    let base_ang = (uy / len).atan2(ux / len);
    let hash = ((src as u64).wrapping_mul(2654435761) >> 16) as f64 / 65536.0;
    let ang = base_ang + (hash - 0.5) * 0.95;
    let radius_m = surf.avg_cell_spacing_m * (0.24 + 0.18 * ((hash * 7.3).fract()));
    let cand = surf.offset_m(c0, ang.cos() * radius_m, ang.sin() * radius_m);
    if surf.is_dry_land(cand[0], cand[1], src) { cand } else { c0 }
}

/// Applies gentle dry-land & elevation-monotonic Laplacian smoothing to a river centerline
/// (endpoints pinned). Each pass moves every vertex from the previous pass's centerline alone, so
/// the vertices of a pass move in parallel.
pub fn smooth_centerline_dry(surf: &HydroSurface<'_>, pts: &mut [Point2D], passes: usize, alpha: f64) {
    let n = pts.len();
    if n < 5 {
        return;
    }
    for _ in 0..passes {
        let prev = pts.to_vec();
        let elevs = surf.sample_elevs_chain(&prev);
        // The lowest ground upstream of each vertex: a smoothed vertex may not rise above it.
        let upstream_min: Vec<f64> = elevs
            .iter()
            .scan(f64::INFINITY, |low, &e| {
                let above = *low;
                *low = low.min(e);
                Some(above)
            })
            .collect();
        pts[1..n - 1].par_iter_mut().enumerate().with_min_len(32).for_each(|(k, p)| {
            let i = k + 1;
            let mid_x = 0.5 * (prev[i - 1][0] + prev[i + 1][0]);
            let mid_y = 0.5 * (prev[i - 1][1] + prev[i + 1][1]);
            let cand = [prev[i][0] + (mid_x - prev[i][0]) * alpha, prev[i][1] + (mid_y - prev[i][1]) * alpha];
            let c = surf.nearest_cell(cand[0], cand[1], 0);
            if !surf.is_strictly_inland_at_cell(cand, c) {
                return;
            }
            let h_cand = surf.sample_elev_at_cell(c, cand[0], cand[1]);
            let coast_ok = i + 5 >= n
                || !surf.is_near_ocean_cell(c)
                || !surf.water_boundary.has_shoreline_within(cand, 200.0, 0)
                || surf.water_boundary.has_shoreline_within(prev[i], 200.0, 0);
            if coast_ok && h_cand <= elevs[i] + 0.5 && h_cand <= upstream_min[i] + 1.2 {
                *p = cand;
            }
        });
    }
}

/// Cumulative arc distance from each vertex downstream to the river mouth (meters).
pub fn compute_dist_to_mouth(surf: &HydroSurface<'_>, pts: &[Point2D]) -> Vec<f64> {
    let n = pts.len();
    let mut db = vec![0.0_f64; n];
    for i in (0..n.saturating_sub(1)).rev() {
        db[i] = db[i + 1] + surf.dist_m(pts[i], pts[i + 1]);
    }
    db
}

/// Smoothstep coastal tidal/backwater damping factor (`0` at mouth, `1` beyond `damp_len`).
#[inline]
pub fn coastal_smoothstep(dist_m: f64, damp_len: f64) -> f64 {
    if damp_len <= 1.0 {
        return 1.0;
    }
    let u = (dist_m / damp_len).clamp(0.0, 1.0);
    u * u * (3.0 - 2.0 * u)
}
