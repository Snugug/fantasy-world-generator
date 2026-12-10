//! Valley-axis relaxation, uniform & adaptive sub-km resampling, and slope/width profiling.

use super::terrain_surface::HydroSurface;
use crate::core::compute_river_width_meters;
use crate::gen::spline::Point2D;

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

/// Valley confinement width factor (1.0 in open floodplains, 0.68 in steep bedrock canyons).
#[inline]
pub fn canyon_width_factor(slope: f64) -> f64 {
    1.0 - 0.32 * smoothstep(0.0015, 0.015, slope)
}

/// Relax raw Voronoi chain vertices strictly downhill on dry land before resampling.
pub fn relax_valley_axis(
    surf: &HydroSurface<'_>,
    pts: &mut Vec<Point2D>,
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
        let prev = pts.clone();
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
    let mut seg_lens = Vec::with_capacity(pts.len() - 1);
    let mut seg_targets = Vec::with_capacity(pts.len() - 1);
    let mut est_total = 1.0;

    for i in 0..pts.len() - 1 {
        let len = surf.dist_m(pts[i], pts[i + 1]);
        let mid = [(pts[i][0] + pts[i + 1][0]) * 0.5, (pts[i][1] + pts[i + 1][1]) * 0.5];
        let elev = surf.sample_elev(mid[0], mid[1]);
        let target = if elev < 650.0 {
            let w = compute_river_width_meters(flux[i], surf.map_width_km);
            (w * 1.35).clamp(190.0, 320.0)
        } else {
            750.0
        };
        seg_lens.push(len);
        seg_targets.push(target);
        est_total += (len / target).ceil().max(1.0);
    }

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

    for i in 0..pts.len() - 1 {
        let len = seg_lens[i];
        let target = seg_targets[i] * scale;
        let sub = ((len / target).round() as usize).clamp(1, 24);
        let p0 = if i > 0 { pts[i - 1] } else { pts[i] };
        let p1 = pts[i];
        let p2 = pts[i + 1];
        let p3 = if i + 2 < pts.len() { pts[i + 2] } else { pts[i + 1] };
        let f0 = flux[i];
        let f1 = flux[i + 1];

        for s in 1..=sub {
            let t = s as f64 / sub as f64;
            let cand = catmull_rom_point(p0, p1, p2, p3, t);
            let p = if s == sub || surf.is_dry_land(cand[0], cand[1], surf.nearest_cell(cand[0], cand[1], 0)) {
                cand
            } else {
                [p1[0] + (p2[0] - p1[0]) * t, p1[1] + (p2[1] - p1[1]) * t]
            };
            max_f = max_f.max(f0 + (f1 - f0) * t);
            out_pts.push(p);
            out_flux.push(max_f);
        }
    }
    (out_pts, out_flux)
}

#[inline]
fn catmull_rom_point(p0: Point2D, p1: Point2D, p2: Point2D, p3: Point2D, t: f64) -> Point2D {
    let t2 = t * t;
    let t3 = t2 * t;
    let f = |a: f64, b: f64, c: f64, d: f64| {
        0.5 * ((2.0 * b)
            + (-a + c) * t
            + (2.0 * a - 5.0 * b + 4.0 * c - d) * t2
            + (-a + 3.0 * b - 3.0 * c + d) * t3)
    };
    [f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1])]
}

/// Computes local valley slopes (positive downhill) and baseline hydraulic widths along `pts`.
pub fn compute_slopes_and_widths(
    surf: &HydroSurface<'_>,
    pts: &[Point2D],
    flux: &[f64],
    is_lake_outlet: bool,
) -> (Vec<f64>, Vec<f64>, Vec<f64>) {
    let n = pts.len();
    let elevs: Vec<f64> = pts.iter().map(|&p| surf.sample_elev(p[0], p[1])).collect();
    let mut slopes = vec![0.0; n];
    let win = (n / 30).clamp(1, 5);
    for i in 0..n {
        let lo = i.saturating_sub(win);
        let hi = (i + win).min(n - 1);
        let dist = surf.dist_m(pts[lo], pts[hi]).max(120.0);
        slopes[i] = ((elevs[lo] - elevs[hi]) / dist).max(0.0);
    }
    let taper_end = ((n as f64 * 0.22).ceil() as usize).max(4).min(n.saturating_sub(1));
    let mut widths = Vec::with_capacity(n);
    for i in 0..n {
        let base_w = compute_river_width_meters(flux[i], surf.map_width_km);
        let spring = if is_lake_outlet || i >= taper_end {
            1.0
        } else {
            let u = i as f64 / taper_end.max(1) as f64;
            0.09 + 0.91 * (u * u * (3.0 - 2.0 * u))
        };
        widths.push((base_w * spring * canyon_width_factor(slopes[i])).max(5.0));
    }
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
    if ux.hypot(uy) < 1e-3 {
        if let Some(nc) = next_cell {
            ux = (c0[0] - mesh.cell_lon[nc] as f64) * m_lon;
            uy = (c0[1] - mesh.cell_lat[nc] as f64) * surf.m_per_deg_lat;
        }
    }
    let len = ux.hypot(uy).max(1.0);
    let base_ang = (uy / len).atan2(ux / len);
    let hash = ((src as u64).wrapping_mul(2654435761) >> 16) as f64 / 65536.0;
    let ang = base_ang + (hash - 0.5) * 0.95;
    let radius_m = surf.avg_cell_spacing_m * (0.24 + 0.18 * ((hash * 7.3).fract()));
    let cand = surf.offset_m(c0, ang.cos() * radius_m, ang.sin() * radius_m);
    if surf.is_dry_land(cand[0], cand[1], src) { cand } else { c0 }
}
