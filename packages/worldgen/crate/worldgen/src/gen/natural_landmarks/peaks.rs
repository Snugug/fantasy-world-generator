//! Prominent mountain peaks (local summits of at least 1200 m, away from volcanoes, at least 45 km
//! apart, highest first), and volcanoes as sacred summit candidates.

use super::context::LandmarkContext;
use super::sacred::{SacredCandidate, SacredKind, SacredTarget};
use super::types::{NaturalLandmark, NaturalLandmarkKind};
use super::{neighbors, LandmarkBuild};
use crate::core::{haversine_meters, VolcanoActivity};

/// Unoccupied interior dry cells of at least 1200 m that no neighbour overtops, at least 35 km
/// from any volcano. Clipped map-frame cells (`cell_boundary_flags == 1`) are excluded because
/// their off-map neighbours are absent and rising border slopes otherwise create false peaks.
fn peak_candidates(ctx: &LandmarkContext) -> Vec<u32> {
    let state = ctx.state;
    let elev = &state.cells.elevation_meters;
    let mut out = Vec::new();
    for c in 0..state.mesh.cell_count as usize {
        let e = elev[c];
        if ctx.occupied[c]
            || e < 1_200.0
            || state.cells.waterbody_id[c] != -1
            || state.mesh.cell_boundary_flags[c] == 1
        {
            continue;
        }
        if neighbors(&state.mesh, c).iter().any(|&nb| elev[nb as usize] > e) {
            continue;
        }
        let (lon, lat) = ctx.cell_lon_lat(c);
        let near_volcano = state.volcanoes.iter().any(|v| haversine_meters(lon, lat, v.lon, v.lat, ctx.planet_r) < 35_000.0);
        if !near_volcano {
            out.push(c as u32);
        }
    }
    out
}

/// `candidates`, highest first, keeping only those at least 45 km from every higher one kept.
fn spaced_peaks(ctx: &LandmarkContext, mut candidates: Vec<u32>) -> Vec<u32> {
    let elev = &ctx.state.cells.elevation_meters;
    candidates.sort_by(|&a, &b| elev[b as usize].total_cmp(&elev[a as usize]).then(a.cmp(&b)));
    let mut picked: Vec<u32> = Vec::new();
    for c in candidates {
        let (lon, lat) = ctx.cell_lon_lat(c as usize);
        let too_close = picked.iter().any(|&p| {
            let (plon, plat) = ctx.cell_lon_lat(p as usize);
            haversine_meters(lon, lat, plon, plat, ctx.planet_r) < 45_000.0
        });
        if !too_close {
            picked.push(c);
        }
    }
    picked
}

/// Cell `c` and its neighbours.
fn cell_and_neighbors(ctx: &LandmarkContext, c: usize) -> Vec<u32> {
    std::iter::once(c as u32).chain(neighbors(&ctx.state.mesh, c).iter().copied()).collect()
}

/// Names and records every prominent peak.
pub(super) fn collect_peaks(ctx: &mut LandmarkContext, build: &mut LandmarkBuild) {
    let picked = spaced_peaks(ctx, peak_candidates(ctx));
    let cells = &ctx.state.cells;
    for c in picked.into_iter().map(|c| c as usize) {
        let (lon, lat) = ctx.cell_lon_lat(c);
        let word = ctx.pick_word(c, lon, lat);
        let forms = LandmarkContext::named(&word, &["Mount _", "_ Peak", "_ Crag", "_ Spire", "_ Horn", "_ Tor"]);
        let candidates = ctx.prioritize(forms, &[0.52, 0.2, 0.1, 0.08, 0.05, 0.05]);
        let elev = (cells.elevation_meters[c] as f64).round();
        let mut lm = NaturalLandmark::new(format!("peak:{c}"), NaturalLandmarkKind::Peak, c as u32, lon, lat);
        lm.name = ctx.unique_name(candidates);
        lm.elevation_meters = Some(elev);
        lm.polity_id = cells.polity_id[c] as u32;
        lm.province_id = cells.province_id[c] as u32;
        lm.municipality_id = cells.municipality_id[c] as u32;
        lm.prominence = elev;
        let target = SacredTarget::Landmark(build.landmarks.len());
        let ring = cell_and_neighbors(ctx, c);
        let area = ctx.avg_cell_area_km2.round();
        build.candidates.push(SacredCandidate::new(SacredKind::Peak, [lon, lat], c as u32, ring, elev, area, target));
        build.landmarks.push(lm);
    }
}

/// Adds every volcano as a sacred summit candidate.
pub(super) fn collect_volcano_candidates(ctx: &LandmarkContext, build: &mut LandmarkBuild) {
    let n = ctx.state.mesh.cell_count as usize;
    for v in &ctx.state.volcanoes {
        let c = v.cell_id as usize;
        let ring = if c < n { cell_and_neighbors(ctx, c) } else { vec![v.cell_id] };
        let area = ctx.avg_cell_area_km2.round();
        let target = SacredTarget::Volcano(v.id);
        let mut cand = SacredCandidate::new(SacredKind::Volcano, [v.lon, v.lat], v.cell_id, ring, v.elevation_meters, area, target);
        cand.active_volcano = v.activity == VolcanoActivity::Active;
        build.candidates.push(cand);
    }
}
