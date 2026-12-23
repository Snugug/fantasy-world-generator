//! Seats a steep river's valley axis on the fall line of the ground it runs over. The traced axis
//! runs straight from one cell's centre to the next; the ground between them is drawn smoothly and
//! has a height everywhere, and water on it runs the way it slopes. On a floodplain the channel
//! wanders by itself (meander migration); on steep ground it is held by the slope, so there the
//! axis turns toward whichever side falls away, as far as the ground falls that way.

use super::meander_resample::{floodplain_freedom, resample_uniform, MAX_RIVER_VERTICES};
use super::terrain_surface::HydroSurface;
use crate::gen::spline::Point2D;

/// The axis `(pts, flux)` with its steep reaches moved onto the fall line of the ground within
/// reach of the chord, or `None` where no reach is steep (the axis is then left as traced).
pub(super) fn seat_axis_in_low_ground(surf: &HydroSurface<'_>, pts: &[Point2D], flux: &[f64]) -> Option<(Vec<Point2D>, Vec<f64>)> {
    if pts.len() < 3 {
        return None;
    }
    let ds = (surf.avg_cell_spacing_m * 0.08).clamp(500.0, 1200.0);
    let (st, st_flux) = resample_uniform(surf, pts, flux, ds, MAX_RIVER_VERTICES);
    let n = st.len();
    if n < 8 {
        return None;
    }
    let reach = side_reach(surf, &st, ds);
    if reach.iter().all(|&w| w < ds) {
        return None;
    }
    let normals: Vec<[f64; 2]> = (0..n).map(|i| unit_normal_m(surf, st[i.saturating_sub(1)], st[(i + 1).min(n - 1)])).collect();
    let moved = |i: usize, off: f64| surf.offset_m(st[i], normals[i][0] * off, normals[i][1] * off);
    let mut sampler = crate::gen::terrain_ground::ground_sampler(surf.tg, surf.state);
    let mut offs = vec![0.0_f64; n];
    for i in 1..n {
        let at = offs[i - 1];
        let p_prev = moved(i - 1, at);
        let p_cur = moved(i, at);
        let p_lo = moved(i - 1, at - ds * 0.5);
        let p_hi = moved(i - 1, at + ds * 0.5);
        // Fall along the chord and across it, over one station's length each.
        let along = sampler.sample(p_prev[0], p_prev[1]) - sampler.sample(p_cur[0], p_cur[1]);
        let across = sampler.sample(p_lo[0], p_lo[1]) - sampler.sample(p_hi[0], p_hi[1]);
        // The fall line's turn off the chord, 45 degrees at most. Where the chord itself does not
        // fall (a hollow: water stands there) the line holds its course.
        let turn = if along > 0.0 { (across / along).clamp(-1.0, 1.0) } else { 0.0 };
        offs[i] = (at + turn * ds).clamp(-reach[i], reach[i]);
    }
    let mut hint = 0usize;
    let seated = (0..n).map(|i| {
        let p = moved(i, offs[i]);
        hint = surf.nearest_cell(p[0], p[1], hint);
        if surf.is_strictly_inland_at_cell(p, hint) { p } else { st[i] }
    });
    Some((seated.collect(), st_flux))
}

/// How far to each side of the chord the low ground is looked for at each station (m): nothing on
/// a floodplain, up to 0.4 of a cell on steep ground, and nothing at the two ends, which stay put.
fn side_reach(surf: &HydroSurface<'_>, st: &[Point2D], ds: f64) -> Vec<f64> {
    let n = st.len();
    let elev = surf.sample_elevs_chain(st);
    let win = 3usize;
    (0..n)
        .map(|i| {
            let (a, b) = (i.saturating_sub(win), (i + win).min(n - 1));
            let slope = ((elev[a] - elev[b]) / ((b - a) as f64 * ds)).max(0.0);
            let steep = (1.0 - floodplain_freedom(slope)) / 0.78;
            let end = (i.min(n - 1 - i) as f64 / 4.0).min(1.0);
            surf.avg_cell_spacing_m * 0.4 * steep * end
        })
        .collect()
}

/// Unit normal (east, north; metres) to the direction `a -> b`.
fn unit_normal_m(surf: &HydroSurface<'_>, a: Point2D, b: Point2D) -> [f64; 2] {
    let dx = (b[0] - a[0]) * surf.m_per_deg_lon((a[1] + b[1]) * 0.5);
    let dy = (b[1] - a[1]) * surf.m_per_deg_lat;
    let len = (dx * dx + dy * dy).sqrt().max(1e-9);
    [-dy / len, dx / len]
}

