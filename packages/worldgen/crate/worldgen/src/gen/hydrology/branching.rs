//! Terrain- and curvature-driven multi-channel river branching:
//! - Variable-topology planar braided corridors (`braid`) with calibrated `Q_bkf = 2.8 * Q_mean`
//! - Coupled clearance-conserving mid-river alluvial islands (`island-split`) integrated directly
//!   into the continuous trunk bank-envelope profile (zero butt-joint seams, zero pinched channels,
//!   and `rv.coordinates` shifted strictly along the open-water main thalweg BEFORE sweeping!).

use super::branching_braid::{build_bank_first_braid, SplitReach};
use super::island_split::build_coupled_island_split;
use super::terrain_surface::HydroSurface;
use crate::core::{compute_river_mean_discharge_m3s, Prng, RiverChannel, RiverIslandKind, RiverWaterPolygon};
use crate::gen::spline::Point2D;

/// Per-vertex bank-envelope overrides and enclosed islands emitted by continuous island-splits
/// so the main stem sweeps as ONE seamless continuous `RiverWaterPolygon` with zero seams!
pub struct BranchingOutput {
    pub channels: Vec<RiverChannel>,
    pub water_polygons: Vec<RiverWaterPolygon>,
    /// Marks main-stem vertices covered by a separate braid `RiverWaterPolygon`.
    pub poly_covered: Vec<bool>,
    /// Optional per-vertex `(left_hw, right_hw)` overrides (measured from final `pts`) for island splits.
    pub bank_overrides: Vec<Option<(f64, f64)>>,
    /// Streamlined alluvial islands to embed directly into the unified continuous trunk polygon.
    pub trunk_islands: Vec<(Vec<Point2D>, RiverIslandKind)>,
}

/// What marks the centerline's vertices for branching: the slope at each, and which are waterfalls and confluences.
#[derive(Clone, Copy)]
pub struct ChainMarks<'p> {
    pub slopes: &'p [f64],
    pub waterfall_verts: &'p [usize],
    pub confluence_verts: &'p [usize],
}

/// Generates non-overlapping `braid` and coupled clearance-conserving `island-split` formations
/// strictly clear of both `waterfall_verts` (`±5`) and `confluence_verts` (`±8`).
pub fn generate_river_branching(
    surf: &HydroSurface<'_>,
    pts: &mut [Point2D],
    flux: &[f64],
    widths: &mut [f64],
    marks: ChainMarks<'_>,
    river_nav_threshold: f64,
    rng: &mut Prng,
) -> BranchingOutput {
    let ChainMarks { slopes, waterfall_verts, confluence_verts } = marks;
    let n = pts.len();
    let mut out = BranchingOutput {
        channels: Vec::new(),
        water_polygons: Vec::new(),
        poly_covered: vec![false; n],
        bank_overrides: vec![None; n],
        trunk_islands: Vec::new(),
    };
    let mut occupied = vec![false; n];

    if n < 20 {
        return out;
    }

    let head_guard = (n / 12).max(4).min(n);
    let tail_guard = (n / 7).max(10).min(n);
    mark_guarded_vertices(&mut occupied, head_guard, tail_guard, waterfall_verts, confluence_verts);

    let mut cum_s = vec![0.0_f64; n];
    for i in 1..n {
        cum_s[i] = cum_s[i - 1] + surf.dist_m(pts[i - 1], pts[i]);
    }

    let reach = BranchingReach { surf, flux, slopes, cum_s: &cum_s, head_guard, tail_guard };
    reach.place_braid(pts, widths, &mut occupied, &mut out, rng);
    reach.place_island_splits(pts, widths, river_nav_threshold, &mut occupied, &mut out, rng);
    out
}

/// Marks the vertices no braid or island split may touch: the head and tail of the river, and
/// the neighbourhood of every waterfall and tributary confluence.
fn mark_guarded_vertices(
    occupied: &mut [bool],
    head_guard: usize,
    tail_guard: usize,
    waterfall_verts: &[usize],
    confluence_verts: &[usize],
) {
    let n = occupied.len();
    for guarded in occupied.iter_mut().take(head_guard) {
        *guarded = true;
    }
    for guarded in occupied.iter_mut().skip(n.saturating_sub(tail_guard)) {
        *guarded = true;
    }
    for &wv in waterfall_verts {
        let lo = wv.saturating_sub(5);
        let hi = (wv + 6).min(n);
        for guarded in occupied.iter_mut().take(hi).skip(lo) {
            *guarded = true;
        }
    }
    // Keep braid/split windows strictly `±6` vertices clear of every tributary confluence!
    for &cv in confluence_verts {
        let lo = cv.saturating_sub(6);
        let hi = (cv + 7).min(n);
        for guarded in occupied.iter_mut().take(hi).skip(lo) {
            *guarded = true;
        }
    }
}

/// The river being searched for places to branch: its discharge, slope and chainage per vertex,
/// and how many vertices at each end are off limits.
struct BranchingReach<'a> {
    surf: &'a HydroSurface<'a>,
    flux: &'a [f64],
    slopes: &'a [f64],
    cum_s: &'a [f64],
    head_guard: usize,
    tail_guard: usize,
}

impl BranchingReach<'_> {
    /// 1. Variable-topology planar braided corridors on piedmont/outwash reaches.
    fn place_braid(
        &self,
        pts: &mut [Point2D],
        widths: &[f64],
        occupied: &mut [bool],
        out: &mut BranchingOutput,
        rng: &mut Prng,
    ) {
        let (surf, flux, slopes, cum_s) = (self.surf, self.flux, self.slopes, self.cum_s);
        let n = pts.len();
        //    Sample a per-river sediment-load propensity once so long rivers don't roll repeatedly.
        let river_braid_roll = rng.next();
        let mut i = self.head_guard;
        let mut braid_count = 0usize;
        while i + 12 < n - self.tail_guard && braid_count < 1 {
            if occupied[i] {
                i += 1;
                continue;
            }
            let f = flux[i];
            let w = widths[i];
            let s = slopes[i];
            // Calibrated van den Berg / Leopold–Wolman braided transition on piedmont/alluvial plains
            // (excluding high steep mountain canyons where valley walls prevent braiding).
            let q_bkf = (compute_river_mean_discharge_m3s(f, surf.map_width_km) * 2.8).max(1.0);
            let s_crit = (0.0046 * q_bkf.powf(-0.24)).clamp(0.00042, 0.0021);
            if w >= 48.0
                && f >= 14.0
                && s >= s_crit
                && s <= 0.0055
                && surf.sample_elev(pts[i][0], pts[i][1]) <= 420.0
            {
                let start = i;
                let end = self.braid_window_end(start, w, s_crit, n, occupied);
                let span_m = cum_s[end] - cum_s[start];
                let accept_p = if s >= s_crit * 1.45 { 0.42 } else { 0.24 };
                if end >= start + 8 && span_m >= 3200.0 && river_braid_roll < accept_p {
                    let braid_intensity = ((s / s_crit - 1.0).clamp(0.0, 2.0) * 0.45 + 0.35 * rng.next()).clamp(0.22, 1.0);
                    if let Some((b_polys, threads)) =
                        build_bank_first_braid(surf, pts, SplitReach { flux, widths, start, end }, braid_intensity, rng)
                    {
                        out.water_polygons.extend(b_polys);
                        out.channels.extend(threads);
                        for k in start..=end {
                            occupied[k] = true;
                            out.poly_covered[k] = true;
                        }
                        // Preserve smooth width continuity at braid ends (no abrupt `* 0.64` step notch!).
                        braid_count += 1;
                        i = end + 12;
                        continue;
                    }
                }
                i = end.max(i + 4);
                continue;
            }
            i += 2;
        }
    }

    /// How far downstream of `start` a braid may run: while the reach stays free, short enough
    /// for its width `w`, and within the braiding slope band.
    fn braid_window_end(&self, start: usize, w: f64, s_crit: f64, n: usize, occupied: &[bool]) -> usize {
        let (slopes, cum_s) = (self.slopes, self.cum_s);
        let mut end = start + 6;
        let max_braid_len = (w * 90.0).clamp(9_000.0, 24_000.0);
        while end + 2 < n - self.tail_guard
            && !occupied[end]
            && cum_s[end] - cum_s[start] < max_braid_len
            && slopes[end] >= s_crit * 0.20
            && slopes[end] <= 0.0055
        {
            end += 1;
        }
        end
    }

    /// 2. Coupled clearance-conserving mid-river alluvial islands on wide lowland reaches.
    fn place_island_splits(
        &self,
        pts: &mut [Point2D],
        widths: &[f64],
        river_nav_threshold: f64,
        occupied: &mut [bool],
        out: &mut BranchingOutput,
        rng: &mut Prng,
    ) {
        let (surf, flux, slopes, cum_s) = (self.surf, self.flux, self.slopes, self.cum_s);
        let n = pts.len();
        let max_islands = match (rng.next() * 4.0).floor() as usize {
            0 => 0,
            1 => 1,
            2 => 2,
            _ => 3,
        };
        let mut island_count = 0usize;
        let mut i = self.head_guard;
        while i + 12 < n - self.tail_guard && island_count < max_islands {
            if occupied[i] || flux[i] < 70.0 || widths[i] < 85.0 || slopes[i] > 0.0024 {
                i += 5;
                continue;
            }
            if rng.next() > 0.25 {
                i += 16;
                continue;
            }
            let w_trunk = widths[i];
            let island_w = (w_trunk * (0.85 + 1.05 * rng.next())).clamp(110.0, 460.0);
            let target_len = (island_w * (4.4 + 3.2 * rng.next())).clamp(2400.0, 7800.0);
            let mut end = i + 8;
            while end + 1 < n - self.tail_guard && !occupied[end] && cum_s[end] - cum_s[i] < target_len {
                end += 1;
            }
            let span_m = cum_s[end] - cum_s[i];
            if end >= i + 9 && !occupied[end] && span_m >= island_w * 4.0 {
                if let Some((isl_ring, side_ch, env_ov)) =
                    build_coupled_island_split(
                        surf,
                        pts,
                        SplitReach { flux, widths, start: i, end },
                        island_w,
                        river_nav_threshold,
                        rng,
                    )
                {
                    out.trunk_islands.push((isl_ring, RiverIslandKind::Alluvial));
                    out.channels.push(side_ch);
                    for (offset, ov) in env_ov.into_iter().enumerate() {
                        let k = i + offset;
                        occupied[k] = true;
                        out.bank_overrides[k] = Some(ov);
                    }
                    island_count += 1;
                    let min_gap_m = 20_000.0 + rng.next() * 30_000.0;
                    let mut skip = end + 10;
                    while skip + 1 < n && cum_s[skip] - cum_s[end] < min_gap_m {
                        skip += 1;
                    }
                    i = skip;
                    continue;
                }
            }
            i += 9;
        }
    }
}
