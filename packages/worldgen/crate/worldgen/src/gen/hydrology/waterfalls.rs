//! Continuous incised-profile 4-regime knickpoint waterfall detection (`Cataract`, `Plunge`,
//! `Cascade`, navigable `Rapids`) + pre-branching knickpoint guard + exact `p_crest` registration.

use super::terrain_surface::HydroSurface;
use crate::core::{river_vertex_width_meters, River, Waterfall, WaterfallKind};
use crate::gen::spline::Point2D;

/// Fast pre-branching knickpoint detection so `generate_river_branching` keeps braids and island
/// splits strictly clear (`±5` vertices) of real waterfalls and rapids.
pub fn predetect_knickpoint_verts(surf: &HydroSurface<'_>, pts: &[Point2D], flux: &[f64]) -> Vec<usize> {
    let n = pts.len();
    if n < 10 {
        return Vec::new();
    }
    let mut cum_s = vec![0.0_f64; n];
    let mut elevs = Vec::with_capacity(n);
    elevs.push(surf.sample_elev(pts[0][0], pts[0][1]));
    for i in 1..n {
        cum_s[i] = cum_s[i - 1] + surf.dist_m(pts[i - 1], pts[i]);
        elevs.push(surf.sample_elev(pts[i][0], pts[i][1]));
    }
    let mut hits = Vec::new();
    for i in 3..n.saturating_sub(4) {
        if flux.get(i).copied().unwrap_or(0.0) < 8.0 || elevs[i] < 4.0 {
            continue;
        }
        let (drop, slope, _) = measure_knickpoint_window(&cum_s, &elevs, i, 1500.0);
        if drop >= 14.0 && slope >= 0.0045 {
            hits.push(i);
        }
    }
    hits
}

/// Detects 4-regime waterfalls & rapids (`Cataract`, `Plunge`, `Cascade`, navigable `Rapids`)
/// directly on the FINAL incised continuous terrain profile with exact `p_crest = pts[vi]` registration.
pub fn detect_waterfalls(surf: &HydroSurface<'_>, rivers: &[River]) -> Vec<Waterfall> {
    let boundaries = &surf.state.tectonic_boundaries;
    let detect_one = |river: &River| -> Vec<Waterfall> {
        let mut out = Vec::new();
        let n = river.coordinates.len() / 2;
        if n < 10 {
            return out;
        }
        let pts: Vec<Point2D> = (0..n)
            .map(|i| [river.coordinates[i * 2] as f64, river.coordinates[i * 2 + 1] as f64])
            .collect();
        let mut cum_s = vec![0.0_f64; n];
        let mut elevs = Vec::with_capacity(n);
        let mut cell_is_dry = Vec::with_capacity(n);
        let mut hint = surf.nearest_cell(pts[0][0], pts[0][1], 0);
        elevs.push(surf.sample_elev(pts[0][0], pts[0][1]));
        cell_is_dry.push(surf.state.cells.waterbody_id[hint] == -1 && surf.state.cells.elevation_meters[hint] >= 0.0);
        for i in 1..n {
            cum_s[i] = cum_s[i - 1] + surf.dist_m(pts[i - 1], pts[i]);
            elevs.push(surf.sample_elev(pts[i][0], pts[i][1]));
            hint = surf.nearest_cell(pts[i][0], pts[i][1], hint);
            cell_is_dry.push(surf.state.cells.waterbody_id[hint] == -1 && surf.state.cells.elevation_meters[hint] >= 0.0);
        }

        // Median reach slope along the river for convexity ratio `R_S = slope / med_slope`.
        let mut reach_slopes: Vec<f64> = Vec::with_capacity(n / 2);
        for i in (2..n.saturating_sub(2)).step_by(2) {
            let ds = (cum_s[i + 2] - cum_s[i - 2]).max(200.0);
            let dh = (elevs[i - 2] - elevs[i + 2]).max(0.0);
            if dh > 0.0 {
                reach_slopes.push(dh / ds);
            }
        }
        if reach_slopes.is_empty() {
            return out;
        }
        reach_slopes.sort_by(|a, b| a.total_cmp(b));
        let med_slope = reach_slopes[reach_slopes.len() / 2].max(1.5e-4);

        // Scan continuous incised-profile drops (`cont_drop >= 14 m, slope >= 0.0045`).
        let mut local_slopes = vec![0.0_f64; n];
        let mut local_drops = vec![0.0_f64; n];
        let mut peak_grads = vec![0.0_f64; n];
        for i in 3..n.saturating_sub(4) {
            if !cell_is_dry[i - 2] || !cell_is_dry[i - 1] || !cell_is_dry[i] || !cell_is_dry[i + 1] || !cell_is_dry[i + 2] {
                continue;
            }
            if elevs[i] < 4.0 || elevs[i - 2] <= elevs[i + 2] + 1.5 {
                continue;
            }
            let (drop, slope, local_grad) = measure_knickpoint_window(&cum_s, &elevs, i, 1600.0);
            if drop >= 14.0 && slope >= 0.0045 && local_grad >= 0.0042 {
                local_drops[i] = drop;
                local_slopes[i] = slope;
                peak_grads[i] = local_grad;
            }
        }

        let mut candidates: Vec<(usize, f64, WaterfallKind, f64, bool)> = Vec::new();
        for i in 3..n.saturating_sub(4) {
            let s = local_slopes[i];
            let drop = local_drops[i];
            let grad = peak_grads[i];
            if drop < 14.0 || s < 0.0045 {
                continue;
            }
            // Pick local steepest crest vertex so markers land on the true knickpoint peak!
            if grad < peak_grads[i - 1] || grad < peak_grads[i + 1] {
                continue;
            }
            let flux = river.discharge_at_vertex.get(i).copied().unwrap_or(0.0) as f64;
            if flux < 8.0 {
                continue;
            }
            let width_m = river_vertex_width_meters(river, i, surf.map_width_km);
            let crest_elev = elevs[i];
            // Reject tiny lowland creeks on flat plains: require navigable/substantial stream
            // (`>= 14 m`) OR real upland elevation (`>= 120 m`).
            if width_m < 14.0 && crest_elev < 120.0 {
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
            let eff_convexity = (s / med_slope) * if near_fault { 1.30 } else { 1.0 };
            let upland_scarp = crest_elev >= 120.0 || near_fault;

            // Physical 4-regime geomorphic separation:
            // - Cataract: high-volume river over a genuine escarpment/fault step (`slope >= 0.0085`, blocking)
            // - Plunge: sheer upland escarpment cliff drop (`slope >= 0.0135`, blocking)
            // - Cascade: steep multi-step upland escarpment falls (`slope >= 0.0085`, blocking)
            // - Rapids: moderate gradient boulder whitewater (`0.0045..0.0085` or gentler drop, navigable)
            let classified = if flux >= 34.0
                && width_m >= 26.0
                && drop >= 24.0
                && s >= 0.0085
                && grad >= 0.0088
                && eff_convexity >= 1.30
                && (crest_elev >= 95.0 || near_fault)
            {
                Some((WaterfallKind::Cataract, true))
            } else if drop >= 40.0
                && s >= 0.0135
                && grad >= 0.0155
                && eff_convexity >= 1.45
                && (crest_elev >= 140.0 || near_fault)
            {
                Some((WaterfallKind::Plunge, true))
            } else if drop >= 24.0 && s >= 0.0085 && grad >= 0.0090 && eff_convexity >= 1.35 && upland_scarp {
                Some((WaterfallKind::Cascade, true))
            } else if drop >= 14.0 && s >= 0.0045 && grad >= 0.0042 && eff_convexity >= 1.18 {
                Some((WaterfallKind::Rapids, false))
            } else {
                None
            };

            if let Some((kind, blocks_nav)) = classified {
                // Fair scoring (no 1.35x `blocks_nav` bias suppressing Rapids/Cascades!).
                let score = drop * (1.0 + flux.sqrt() * 0.14) * (1.0 + s * 25.0);
                candidates.push((i, score, kind, drop, blocks_nav));
            }
        }

        // Keep strongest distinct knickpoints >= 8 km apart, max 2/river, ordered upstream -> downstream.
        candidates.sort_by(|a, b| b.1.total_cmp(&a.1));
        let mut kept: Vec<(usize, WaterfallKind, f64, bool)> = Vec::new();
        for (vi, _score, kind, drop, blocks_nav) in candidates {
            if kept.len() >= 2 {
                break;
            }
            let si = cum_s[vi];
            if kept.iter().any(|&(kvi, _, _, _)| (cum_s[kvi] - si).abs() < 8000.0) {
                continue;
            }
            kept.push((vi, kind, drop, blocks_nav));
        }
        kept.sort_by_key(|&(vi, _, _, _)| vi);

        for (vi, kind, drop, blocks_nav) in kept {
            // Exact `p_crest = pts[vi]` registration -> 0.0 m error between icon and `vertex_index`!
            let p_crest = pts[vi];
            let p_prev = pts[vi.saturating_sub(1)];
            let p_next = pts[(vi + 1).min(n - 1)];
            let m_lon = surf.m_per_deg_lon(p_crest[1]);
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

            out.push(Waterfall {
                id: 0,
                name,
                river_id: river.id,
                vertex_index: vi as u32,
                lon: p_crest[0],
                lat: p_crest[1],
                bearing_rad,
                drop_meters: drop.round(),
                discharge: flux,
                width_meters: width_m,
                kind,
                blocks_navigation: blocks_nav,
            });
        }
        out
    };
    let per_river: Vec<Vec<Waterfall>> = rivers.iter().map(detect_one).collect();
    let mut waterfalls = Vec::new();
    let mut next_id: u32 = 1;
    for batch in per_river {
        for mut wf in batch {
            wf.id = next_id;
            next_id += 1;
            waterfalls.push(wf);
        }
    }

    waterfalls
}

/// Measures continuous incised-profile drop, reach slope over `±half_win_m`, and compact local
/// steepness gradient at vertex `i`.
fn measure_knickpoint_window(cum_s: &[f64], elevs: &[f64], i: usize, half_win_m: f64) -> (f64, f64, f64) {
    let n = cum_s.len();
    let mut lo = i;
    while lo > 0 && cum_s[i] - cum_s[lo] < half_win_m {
        lo -= 1;
    }
    let mut hi = i;
    while hi + 1 < n && cum_s[hi] - cum_s[i] < half_win_m {
        hi += 1;
    }
    let span = (cum_s[hi] - cum_s[lo]).max(350.0);
    let drop = (elevs[lo] - elevs[hi]).max(0.0);
    let slope = drop / span;

    let l_lo = i.saturating_sub(2);
    let l_hi = (i + 2).min(n - 1);
    let l_span = (cum_s[l_hi] - cum_s[l_lo]).max(150.0);
    let local_grad = ((elevs[l_lo] - elevs[l_hi]) / l_span).max(0.0);
    (drop, slope, local_grad)
}
