//! One river's incised long profile, and the waterfalls and rapids found at its knickpoints.

use super::terrain_surface::HydroSurface;
use super::waterfalls::measure_knickpoint_window;
use crate::core::{river_vertex_width_meters, River, Waterfall, WaterfallKind};
use crate::gen::spline::Point2D;

/// A river's vertices with their distance downstream, ground elevation, and whether each sits
/// on a dry land cell.
pub(super) struct KnickpointProfile<'a> {
    surf: &'a HydroSurface<'a>,
    river: &'a River,
    n: usize,
    pts: Vec<Point2D>,
    cum_s: Vec<f64>,
    elevs: Vec<f64>,
    cell_is_dry: Vec<bool>,
}

/// A steep step in the profile: `(vertex, score, kind, drop in metres, blocks navigation)`.
type KnickpointCandidate = (usize, f64, WaterfallKind, f64, bool);

/// The measurements a knickpoint is classified by.
struct Knickpoint {
    flux: f64,
    width_m: f64,
    drop: f64,
    slope: f64,
    grad: f64,
    eff_convexity: f64,
    crest_elev: f64,
    near_fault: bool,
}

impl Knickpoint {
    /// Physical 4-regime geomorphic separation, as `(kind, blocks navigation)`:
    /// - Cataract: high-volume river over a genuine escarpment/fault step (`slope >= 0.0085`, blocking)
    /// - Plunge: sheer upland escarpment cliff drop (`slope >= 0.0135`, blocking)
    /// - Cascade: steep multi-step upland escarpment falls (`slope >= 0.0085`, blocking)
    /// - Rapids: moderate gradient boulder whitewater (`0.0045..0.0085` or gentler drop, navigable)
    fn regime(&self) -> Option<(WaterfallKind, bool)> {
        let (flux, width_m, drop, s, grad) = (self.flux, self.width_m, self.drop, self.slope, self.grad);
        let (eff_convexity, crest_elev, near_fault) = (self.eff_convexity, self.crest_elev, self.near_fault);
        let upland_scarp = crest_elev >= 120.0 || near_fault;
        if flux >= 34.0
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
        }
    }
}

impl<'a> KnickpointProfile<'a> {
    /// Samples the final incised terrain along the `n` vertices of `river`.
    pub(super) fn sample(surf: &'a HydroSurface<'a>, river: &'a River, n: usize) -> Self {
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
        KnickpointProfile { surf, river, n, pts, cum_s, elevs, cell_is_dry }
    }

    /// Median reach slope along the river for convexity ratio `R_S = slope / med_slope`;
    /// `None` if the river never descends.
    pub(super) fn median_reach_slope(&self) -> Option<f64> {
        let (n, cum_s, elevs) = (self.n, &self.cum_s, &self.elevs);
        let mut reach_slopes: Vec<f64> = Vec::with_capacity(n / 2);
        for i in (2..n.saturating_sub(2)).step_by(2) {
            let ds = (cum_s[i + 2] - cum_s[i - 2]).max(200.0);
            let dh = (elevs[i - 2] - elevs[i + 2]).max(0.0);
            if dh > 0.0 {
                reach_slopes.push(dh / ds);
            }
        }
        if reach_slopes.is_empty() {
            return None;
        }
        reach_slopes.sort_by(|a, b| a.total_cmp(b));
        Some(reach_slopes[reach_slopes.len() / 2].max(1.5e-4))
    }

    /// Scan continuous incised-profile drops (`cont_drop >= 14 m, slope >= 0.0045`): per vertex,
    /// `(reach slopes, drops, local gradients)`, zero where there is no such drop on dry land.
    fn scan_profile_drops(&self) -> (Vec<f64>, Vec<f64>, Vec<f64>) {
        let (n, cum_s, elevs, cell_is_dry) = (self.n, &self.cum_s, &self.elevs, &self.cell_is_dry);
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
            let (drop, slope, local_grad) = measure_knickpoint_window(cum_s, elevs, i, 1600.0);
            if drop >= 14.0 && slope >= 0.0045 && local_grad >= 0.0042 {
                local_drops[i] = drop;
                local_slopes[i] = slope;
                peak_grads[i] = local_grad;
            }
        }
        (local_slopes, local_drops, peak_grads)
    }

    /// Whether vertex `i` lies within about a cell of a tectonic boundary.
    fn is_near_fault(&self, i: usize) -> bool {
        let surf = self.surf;
        let p = self.pts[i];
        let reach_m = surf.avg_cell_spacing_m * 1.1;
        // A point further away in latitude alone than `reach_m` (with a margin far above
        // rounding error) cannot be within it, so its distance is not worked out.
        let reach_lat_m = reach_m * (1.0 + 1e-9);
        surf.state.tectonic_boundaries.iter().any(|b| {
            let coords = &b.coordinates;
            let mut k = 0usize;
            while k + 1 < coords.len() {
                let lat = coords[k + 1] as f64;
                if ((lat - p[1]) * surf.m_per_deg_lat).abs() <= reach_lat_m
                    && surf.dist_m(p, [coords[k] as f64, lat]) < reach_m
                {
                    return true;
                }
                k += 4;
            }
            false
        })
    }

    /// Finds the profile's knickpoint crests and classifies each as a waterfall or rapids.
    pub(super) fn classify_knickpoints(&self, med_slope: f64) -> Vec<KnickpointCandidate> {
        let (surf, river, n) = (self.surf, self.river, self.n);
        let (local_slopes, local_drops, peak_grads) = self.scan_profile_drops();

        let mut candidates: Vec<KnickpointCandidate> = Vec::new();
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
            let crest_elev = self.elevs[i];
            // Reject tiny lowland creeks on flat plains: require navigable/substantial stream
            // (`>= 14 m`) OR real upland elevation (`>= 120 m`).
            if width_m < 14.0 && crest_elev < 120.0 {
                continue;
            }
            let near_fault = self.is_near_fault(i);
            let eff_convexity = (s / med_slope) * if near_fault { 1.30 } else { 1.0 };
            let knick = Knickpoint { flux, width_m, drop, slope: s, grad, eff_convexity, crest_elev, near_fault };

            if let Some((kind, blocks_nav)) = knick.regime() {
                // Fair scoring (no 1.35x `blocks_nav` bias suppressing Rapids/Cascades!).
                let score = drop * (1.0 + flux.sqrt() * 0.14) * (1.0 + s * 25.0);
                candidates.push((i, score, kind, drop, blocks_nav));
            }
        }
        candidates
    }

    /// Keep strongest distinct knickpoints >= 8 km apart, max 2/river, ordered upstream -> downstream.
    pub(super) fn strongest_distinct(&self, mut candidates: Vec<KnickpointCandidate>) -> Vec<(usize, WaterfallKind, f64, bool)> {
        let cum_s = &self.cum_s;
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
        kept
    }

    /// The waterfall record for the knickpoint at vertex `vi` (id left 0).
    pub(super) fn waterfall_at(&self, vi: usize, kind: WaterfallKind, drop: f64, blocks_nav: bool) -> Waterfall {
        let (surf, river, pts, n) = (self.surf, self.river, &self.pts, self.n);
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

        Waterfall {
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
        }
    }
}
