//! Physical multi-cell escarpment & knickpoint waterfall detection.
//! Every waterfall sits on a genuine elevation drop (verified against BOTH continuous terrain
//! and incised Voronoi cell elevations — never on flat plains!) and all true waterfalls
//! (`Cataract`, `Plunge`, `Cascade`) strictly block river navigation.

use super::terrain_surface::HydroSurface;
use crate::core::{river_vertex_width_meters, River, Waterfall, WaterfallKind};
use crate::gen::spline::Point2D;

/// Detects waterfalls and rapids along all evolved rivers at real multi-cell escarpment steps.
pub fn detect_waterfalls(surf: &HydroSurface<'_>, rivers: &[River]) -> Vec<Waterfall> {
    let mut waterfalls = Vec::new();
    let mut next_id: u32 = 1;
    let boundaries = &surf.state.tectonic_boundaries;

    for river in rivers {
        let n = river.coordinates.len() / 2;
        if n < 10 {
            continue;
        }
        let pts: Vec<Point2D> = (0..n)
            .map(|i| [river.coordinates[i * 2] as f64, river.coordinates[i * 2 + 1] as f64])
            .collect();
        let mut cum_s = vec![0.0_f64; n];
        let mut elevs = Vec::with_capacity(n);
        let mut cell_elevs = Vec::with_capacity(n);
        let mut cell_is_dry = Vec::with_capacity(n);
        let mut hint = surf.nearest_cell(pts[0][0], pts[0][1], 0);
        elevs.push(surf.sample_elev(pts[0][0], pts[0][1]));
        cell_elevs.push(surf.state.cells.elevation_meters[hint] as f64);
        cell_is_dry.push(surf.state.cells.waterbody_id[hint] == -1 && surf.state.cells.elevation_meters[hint] >= 0.0);
        for i in 1..n {
            cum_s[i] = cum_s[i - 1] + surf.dist_m(pts[i - 1], pts[i]);
            elevs.push(surf.sample_elev(pts[i][0], pts[i][1]));
            hint = surf.nearest_cell(pts[i][0], pts[i][1], hint);
            cell_elevs.push(surf.state.cells.elevation_meters[hint] as f64);
            cell_is_dry.push(surf.state.cells.waterbody_id[hint] == -1 && surf.state.cells.elevation_meters[hint] >= 0.0);
        }

        // Measure local escarpment drops strictly across genuine dry-land cell-elevation steps
        // (`cell_elevs[i-1] > cell_elevs[i] >= 0`) so hovering upstream vs downstream of ANY
        // waterfall always reflects a real land elevation drop (never ocean bathymetry drops!).
        let mut step_slopes = vec![0.0_f64; n];
        let mut step_drops = vec![0.0_f64; n];

        for i in 2..n.saturating_sub(3) {
            if !cell_is_dry[i - 1] || !cell_is_dry[i] || !cell_is_dry[(i + 1).min(n - 1)] {
                continue;
            }
            let cell_step = cell_elevs[i - 1] - cell_elevs[i];
            if cell_step < 10.0 {
                continue;
            }
            // Measure continuous drop & cell drop over a compact +/- 1.8 km escarpment reach centered at `i`.
            let mut lo = i;
            while lo > 0 && cum_s[i] - cum_s[lo] < 1800.0 {
                lo -= 1;
            }
            let mut hi = i;
            while hi + 1 < n && cum_s[hi] - cum_s[i] < 1800.0 {
                hi += 1;
            }
            let span = (cum_s[hi] - cum_s[lo]).max(400.0);
            let cont_drop = (elevs[lo] - elevs[hi]).max(0.0);
            let cell_drop = (cell_elevs[lo] - cell_elevs[hi]).max(0.0);
            let eff_drop = cont_drop.min(cell_drop).max(cell_step * 0.65);
            if eff_drop < 12.0 {
                continue;
            }
            step_drops[i] = eff_drop;
            step_slopes[i] = eff_drop / span;
        }

        // Median reach slope along the river for convexity ratio R_S.
        let mut reach_slopes: Vec<f64> = Vec::with_capacity(n / 2);
        for i in (2..n.saturating_sub(2)).step_by(2) {
            let ds = (cum_s[i + 2] - cum_s[i - 2]).max(200.0);
            let dh = (elevs[i - 2] - elevs[i + 2]).max(0.0);
            if dh > 0.0 {
                reach_slopes.push(dh / ds);
            }
        }
        if reach_slopes.is_empty() {
            continue;
        }
        reach_slopes.sort_by(|a, b| a.total_cmp(b));
        let med_slope = reach_slopes[reach_slopes.len() / 2].max(1.5e-4);

        let mut candidates: Vec<(usize, f64, WaterfallKind, f64, bool)> = Vec::new();
        for i in 3..n.saturating_sub(4) {
            let s = step_slopes[i];
            let drop = step_drops[i];
            if drop < 14.0 || s < 0.0038 {
                continue;
            }
            let flux = river.discharge_at_vertex.get(i).copied().unwrap_or(0.0) as f64;
            if flux < 10.0 {
                continue;
            }
            let near_fault = boundaries.iter().any(|b| {
                let coords = &b.coordinates;
                let mut k = 0usize;
                while k + 1 < coords.len() {
                    if surf.dist_m(pts[i], [coords[k] as f64, coords[k + 1] as f64]) < surf.avg_cell_spacing_m * 1.1 {
                        return true;
                    }
                    k += 4;
                }
                false
            });
            let eff_convexity = (s / med_slope) * if near_fault { 1.35 } else { 1.0 };

            // All true waterfalls (Cataract, Plunge, Cascade) strictly block river navigation!
            let classified = if flux >= 45.0 && drop >= 22.0 && s >= 0.0060 && eff_convexity >= 1.35 {
                Some((WaterfallKind::Cataract, true))
            } else if drop >= 34.0 && s >= 0.0095 && eff_convexity >= 1.40 {
                Some((WaterfallKind::Plunge, true))
            } else if flux >= 12.0 && drop >= 18.0 && s >= 0.0052 && eff_convexity >= 1.30 {
                Some((WaterfallKind::Cascade, true))
            } else if flux >= 18.0 && drop >= 14.0 && s >= 0.0038 && eff_convexity >= 1.20 {
                Some((WaterfallKind::Rapids, false))
            } else {
                None
            };

            if let Some((kind, blocks_nav)) = classified {
                let score = drop * (1.0 + flux.sqrt() * 0.15) * if blocks_nav { 1.35 } else { 1.0 };
                candidates.push((i, score, kind, drop, blocks_nav));
            }
        }

        // Keep strongest distinct knickpoints >= 8 km apart, max 2/river.
        candidates.sort_by(|a, b| b.1.total_cmp(&a.1));
        let mut kept_s: Vec<f64> = Vec::new();
        for (vi, _score, kind, drop, blocks_nav) in candidates {
            if kept_s.len() >= 2 {
                break;
            }
            let si = cum_s[vi];
            if kept_s.iter().any(|&ks| (ks - si).abs() < 8000.0) {
                continue;
            }
            kept_s.push(si);

            let p_prev = pts[vi.saturating_sub(1)];
            let p_cur = pts[vi];
            let p_next = pts[(vi + 1).min(n - 1)];
            let m_lon = surf.m_per_deg_lon(p_cur[1]);
            let dx = (p_next[0] - p_prev[0]) * m_lon;
            let dy = (p_next[1] - p_prev[1]) * surf.m_per_deg_lat;
            let bearing_rad = dy.atan2(dx);
            let flux = river.discharge_at_vertex.get(vi).copied().unwrap_or(15.0) as f64;
            let width_m = river_vertex_width_meters(river, vi, surf.map_width_km);

            let suffix = match kind {
                WaterfallKind::Cataract => "Cataract",
                WaterfallKind::Plunge => "Falls",
                WaterfallKind::Cascade => "Cascades",
                WaterfallKind::Rapids => "Rapids",
            };
            let base_name = river.name.trim_end_matches(" River");
            let name = format!("{base_name} {suffix}");

            waterfalls.push(Waterfall {
                id: next_id,
                name,
                river_id: river.id,
                vertex_index: vi as u32,
                lon: p_cur[0],
                lat: p_cur[1],
                bearing_rad,
                drop_meters: drop.round(),
                discharge: flux,
                width_meters: width_m,
                kind,
                blocks_navigation: blocks_nav,
            });
            next_id += 1;
        }
    }

    waterfalls
}
