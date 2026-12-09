//! Multi-scale knickpoint, escarpment, fall-line, and tectonic fault-scarp waterfall detection.

use super::terrain_surface::HydroSurface;
use crate::core::{river_vertex_width_meters, River, Waterfall, WaterfallKind};
use crate::gen::spline::Point2D;

/// Detects waterfalls and rapids along all evolved rivers using `TerrainGround` multi-scale drops
/// and local slope convexity ratios, calibrated for ~13.4 km Voronoi meshes.
pub fn detect_waterfalls(surf: &HydroSurface<'_>, rivers: &[River]) -> Vec<Waterfall> {
    let mut waterfalls = Vec::new();
    let mut next_id: u32 = 1;
    let boundaries = &surf.state.tectonic_boundaries;

    for river in rivers {
        let n = river.coordinates.len() / 2;
        if n < 8 {
            continue;
        }
        let pts: Vec<Point2D> = (0..n)
            .map(|i| [river.coordinates[i * 2] as f64, river.coordinates[i * 2 + 1] as f64])
            .collect();
        let mut cum_s = vec![0.0_f64; n];
        let mut elevs = Vec::with_capacity(n);
        elevs.push(surf.sample_elev(pts[0][0], pts[0][1]));
        for i in 1..n {
            cum_s[i] = cum_s[i - 1] + surf.dist_m(pts[i - 1], pts[i]);
            elevs.push(surf.sample_elev(pts[i][0], pts[i][1]));
        }

        // Compute sliding-window local slopes across 1.5 km and 3.5 km windows.
        let mut local_slopes = vec![0.0_f64; n];
        let mut local_drops = vec![0.0_f64; n];
        let mut drop_windows = vec![1500.0_f64; n];

        for i in 2..n.saturating_sub(3) {
            let mut best_slope = 0.0;
            let mut best_drop = 0.0;
            let mut best_win = 1500.0;
            for &half_win in &[750.0, 1750.0, 3000.0] {
                let mut lo = i;
                while lo > 0 && cum_s[i] - cum_s[lo] < half_win {
                    lo -= 1;
                }
                let mut hi = i;
                while hi + 1 < n && cum_s[hi] - cum_s[i] < half_win {
                    hi += 1;
                }
                let span = (cum_s[hi] - cum_s[lo]).max(200.0);
                let drop = (elevs[lo] - elevs[hi]).max(0.0);
                let s = drop / span;
                if s > best_slope {
                    best_slope = s;
                    best_drop = drop;
                    best_win = span;
                }
            }
            local_slopes[i] = best_slope;
            local_drops[i] = best_drop;
            drop_windows[i] = best_win;
        }

        // Median reach slope for convexity ratio R_S.
        let mut sorted_s: Vec<f64> = local_slopes.iter().copied().filter(|&s| s > 0.0).collect();
        if sorted_s.is_empty() {
            continue;
        }
        sorted_s.sort_by(|a, b| a.total_cmp(b));
        let med_slope = sorted_s[sorted_s.len() / 2].max(1.5e-4);

        // Candidate scoring calibrated for ~13.4 km Voronoi mountain & fall-line escarpments
        // (naturally yielding 8-18 varied waterfalls/cascades/cataracts/rapids across a continent).
        let mut candidates: Vec<(usize, f64, WaterfallKind, f64, bool)> = Vec::new();
        for i in 3..n.saturating_sub(4) {
            let s = local_slopes[i];
            let drop = local_drops[i];
            if drop < 8.5 || s < 0.0026 {
                continue;
            }
            // Must be a local peak of slope within +/- 2 vertices.
            let is_peak = (i.saturating_sub(2)..=(i + 2).min(n - 1))
                .all(|j| local_slopes[j] <= s + 1e-9);
            if !is_peak {
                continue;
            }
            let flux = river.discharge_at_vertex.get(i).copied().unwrap_or(0.0) as f64;
            if flux < 8.0 {
                continue;
            }
            let convexity = s / med_slope;

            // Bonus if crossing near a tectonic boundary or fall-line escarpment (elev 35..520 m).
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
            let elev_i = elevs[i];
            let fall_line_bonus = if (35.0..=520.0).contains(&elev_i) { 1.15 } else { 1.0 };
            let eff_convexity = convexity * (if near_fault { 1.35 } else { 1.0 }) * fall_line_bonus;

            let classified = if flux >= 48.0 && drop >= 18.0 && s >= 0.0052 && eff_convexity >= 1.55 {
                Some((WaterfallKind::Cataract, true))
            } else if drop >= 28.0 && s >= 0.0085 && eff_convexity >= 1.65 && drop_windows[i] <= 4600.0 {
                Some((WaterfallKind::Plunge, true))
            } else if flux >= 10.0 && drop >= 13.0 && s >= 0.0042 && eff_convexity >= 1.48 {
                Some((WaterfallKind::Cascade, drop >= 24.0))
            } else if flux >= 16.0 && drop >= 9.0 && s >= 0.0028 && eff_convexity >= 1.35 {
                Some((WaterfallKind::Rapids, false))
            } else {
                None
            };

            if let Some((kind, blocks_nav)) = classified {
                let score = drop * (1.0 + flux.sqrt() * 0.15) * if blocks_nav { 1.35 } else { 1.0 };
                candidates.push((i, score, kind, drop, blocks_nav));
            }
        }

        // Greedy non-maximum suppression: keep strongest distinct knickpoints >= 3.5 km apart, max 3/river.
        candidates.sort_by(|a, b| b.1.total_cmp(&a.1));
        let mut kept_s: Vec<f64> = Vec::new();
        for (vi, _score, kind, drop, blocks_nav) in candidates {
            if kept_s.len() >= 3 {
                break;
            }
            let si = cum_s[vi];
            if kept_s.iter().any(|&ks| (ks - si).abs() < 3500.0) {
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
