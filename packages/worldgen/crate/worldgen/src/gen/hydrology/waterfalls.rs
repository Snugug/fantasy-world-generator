//! Continuous incised-profile 4-regime knickpoint waterfall detection (`Cataract`, `Plunge`,
//! `Cascade`, navigable `Rapids`) + pre-branching knickpoint guard + exact `p_crest` registration.

use super::knickpoint_profile::KnickpointProfile;
use super::terrain_surface::HydroSurface;
use crate::core::{River, Waterfall};
use crate::gen::spline::Point2D;
use rayon::prelude::*;

/// Fast pre-branching knickpoint detection so `generate_river_branching` keeps braids and island
/// splits strictly clear (`±5` vertices) of real waterfalls and rapids.
pub fn predetect_knickpoint_verts(surf: &HydroSurface<'_>, pts: &[Point2D], flux: &[f64]) -> Vec<usize> {
    let n = pts.len();
    if n < 10 {
        return Vec::new();
    }
    let mut cum_s = vec![0.0_f64; n];
    let mut elevs = Vec::with_capacity(n);
    let mut sampler = crate::gen::terrain_ground::ground_sampler(surf.tg, surf.state);
    elevs.push(sampler.sample(pts[0][0], pts[0][1]));
    for i in 1..n {
        cum_s[i] = cum_s[i - 1] + surf.dist_m(pts[i - 1], pts[i]);
        elevs.push(sampler.sample(pts[i][0], pts[i][1]));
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
    let per_river: Vec<Vec<Waterfall>> = rivers.par_iter().map(|river| detect_river_waterfalls(surf, river)).collect();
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

/// The waterfalls and rapids of one river, upstream to downstream (ids not yet assigned).
fn detect_river_waterfalls(surf: &HydroSurface<'_>, river: &River) -> Vec<Waterfall> {
    let mut out = Vec::new();
    let n = river.coordinates.len() / 2;
    if n < 10 {
        return out;
    }
    let profile = KnickpointProfile::sample(surf, river, n);
    let Some(med_slope) = profile.median_reach_slope() else {
        return out;
    };
    let candidates = profile.classify_knickpoints(med_slope);
    for (vi, kind, drop, blocks_nav) in profile.strongest_distinct(candidates) {
        out.push(profile.waterfall_at(vi, kind, drop, blocks_nav));
    }
    out
}

/// Measures continuous incised-profile drop, reach slope over `±half_win_m`, and compact local
/// steepness gradient at vertex `i`.
pub(super) fn measure_knickpoint_window(cum_s: &[f64], elevs: &[f64], i: usize, half_win_m: f64) -> (f64, f64, f64) {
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
