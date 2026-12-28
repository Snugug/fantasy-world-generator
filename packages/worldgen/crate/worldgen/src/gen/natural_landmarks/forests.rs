//! Places one forest tract: its centre (an open cell near its middle, away from towns and sites),
//! biome, owners, outline and area, and the word its name is built on (the stem of the river most
//! of it lies along, or a fresh word).

use super::context::LandmarkContext;
use super::forest_bank::ForestBankIndex;
use super::outline::{cells_boundary_rings, rings_area_km2, rings_bounds};
use super::ownership::assign_ownership;
use super::sacred::{SacredCandidate, SacredKind, SacredTarget};
use super::types::{NaturalLandmark, NaturalLandmarkKind};
use super::LandmarkBuild;
use crate::core::{Biome, BIOMES};

/// A forest landmark still waiting for its name (which depends on whether it was made sacred).
pub(crate) struct PendingForest {
    pub landmark: NaturalLandmark,
    pub word: String,
    pub biome: Biome,
    pub mean_elev: f64,
}

/// The tract's mean lon, lat and elevation.
fn tract_means(ctx: &LandmarkContext, tract: &[u32]) -> (f64, f64, f64) {
    let (mut lon, mut lat, mut elev) = (0.0, 0.0, 0.0);
    for &c in tract {
        let (x, y) = ctx.cell_lon_lat(c as usize);
        lon += x;
        lat += y;
        elev += ctx.state.cells.elevation_meters[c as usize] as f64;
    }
    let n = tract.len() as f64;
    (lon / n, lat / n, elev / n)
}

/// The interior cell nearest the tract's middle that is neither occupied nor next to an occupied
/// cell (failing that, unoccupied interior; any interior; then boundary fallbacks only if the entire
/// tract lies on the clipped map frame).
fn tract_centre(ctx: &LandmarkContext, tract: &[u32], mean_lon: f64, mean_lat: f64) -> u32 {
    let bflags = &ctx.state.mesh.cell_boundary_flags;
    let mut best: [Option<(u32, f64)>; 6] = [None; 6];
    let mut offer = |slot: usize, c: u32, d: f64| {
        if best[slot].is_none_or(|(_, bd)| d < bd) {
            best[slot] = Some((c, d));
        }
    };
    for &c in tract {
        let cu = c as usize;
        let (x, y) = ctx.cell_lon_lat(cu);
        let d = (x - mean_lon) * (x - mean_lon) + (y - mean_lat) * (y - mean_lat);
        let base = if bflags[cu] == 0 { 0 } else { 3 };
        offer(base + 2, c, d);
        if !ctx.occupied[cu] {
            offer(base + 1, c, d);
            if !ctx.near_occupied[cu] {
                offer(base, c, d);
            }
        }
    }
    best.iter().flatten().next().map_or(tract[0], |&(c, _)| c)
}

/// `name` without a trailing generic (`" River"`, `" Brook"`, `" Creek"`, `" Stream"`).
fn river_stem(name: &str) -> &str {
    for generic in ["river", "brook", "creek", "stream"] {
        let Some(head) = name.len().checked_sub(generic.len()).and_then(|i| name.get(..i)) else { continue };
        let tail = &name[head.len()..];
        if tail.eq_ignore_ascii_case(generic) && head.ends_with(char::is_whitespace) {
            return head.trim_end_matches(char::is_whitespace).trim();
        }
    }
    name.trim()
}

/// The stem of the named major river most of the tract lies along, unless another forest has it.
fn tract_river_stem(bank: &ForestBankIndex, tract: &[u32], used: &mut Vec<String>) -> Option<String> {
    let mut counts: Vec<(&str, usize)> = Vec::new();
    for r in tract.iter().filter_map(|&c| bank.named_river[c as usize]) {
        let name = bank.major_rivers[r].name.as_str();
        if name.is_empty() {
            continue;
        }
        match counts.iter_mut().find(|(n, _)| *n == name) {
            Some(entry) => entry.1 += 1,
            None => counts.push((name, 1)),
        }
    }
    // The most common name, the first one met among equals.
    let stem = river_stem(counts.iter().min_by_key(|e| std::cmp::Reverse(e.1))?.0);
    if stem.encode_utf16().count() < 3 || used.iter().any(|u| u == stem) {
        return None;
    }
    used.push(stem.to_string());
    Some(stem.to_string())
}

/// Deterministic unit hash in `[-1, 1]` from seed and cell id for de-aligning clipped border tracts.
#[inline]
fn signed_hash(seed: u32, key: u32, salt: u64) -> f64 {
    let mut x = (seed as u64).wrapping_mul(0x9e37_79b9_7f4a_7c15) ^ (key as u64).wrapping_mul(salt);
    x = (x ^ (x >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    x = (x ^ (x >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    x ^= x >> 31;
    let u = ((x >> 40) as f64) / ((1u64 << 24) as f64);
    u * 2.0 - 1.0
}

/// Target anchor for `tract`: its geometric mean for interior tracts, or a spread-jittered point
/// inside the tract when `tract` is cut by the rectangular map frame (preventing clipped border
/// forest centroids from lining up at a uniform half-tract-radius distance from the frame).
fn tract_anchor_target(ctx: &LandmarkContext, tract: &[u32], mean_lon: f64, mean_lat: f64) -> (f64, f64) {
    let bflags = &ctx.state.mesh.cell_boundary_flags;
    if !tract.iter().any(|&c| bflags[c as usize] == 1) {
        return (mean_lon, mean_lat);
    }
    let (mut min_x, mut max_x, mut min_y, mut max_y) = (f64::INFINITY, f64::NEG_INFINITY, f64::INFINITY, f64::NEG_INFINITY);
    for &c in tract {
        let (x, y) = ctx.cell_lon_lat(c as usize);
        min_x = min_x.min(x);
        max_x = max_x.max(x);
        min_y = min_y.min(y);
        max_y = max_y.max(y);
    }
    let seed = ctx.state.meta.world_seed;
    let key = tract[0];
    let jx = signed_hash(seed, key, 0xbf58_476d_1ce4_e5b9) * 0.42 * (max_x - min_x);
    let jy = signed_hash(seed, key, 0x94d0_49bb_1331_11eb) * 0.42 * (max_y - min_y);
    (mean_lon + jx, mean_lat + jy)
}

/// Places, outlines and words the forest `tract`, and offers it as a sacred candidate.
pub(super) fn add_forest(ctx: &mut LandmarkContext, build: &mut LandmarkBuild, bank: &ForestBankIndex, used_stems: &mut Vec<String>, tract: Vec<u32>) {
    let state = ctx.state;
    let (mean_lon, mean_lat, mean_elev) = tract_means(ctx, &tract);
    let (target_lon, target_lat) = tract_anchor_target(ctx, &tract, mean_lon, mean_lat);
    let centre = tract_centre(ctx, &tract, target_lon, target_lat);
    let biome = BIOMES.get(state.cells.biome_id[centre as usize] as usize).copied().unwrap_or(Biome::TemperateDeciduousForest);
    let word = match tract_river_stem(bank, &tract, used_stems) {
        Some(stem) => stem,
        None => ctx.pick_word(centre as usize, mean_lon, mean_lat),
    };
    let (lon, lat) = ctx.cell_lon_lat(centre as usize);
    let mut lm = NaturalLandmark::new(format!("forest:{centre}"), NaturalLandmarkKind::Forest, centre, lon, lat);
    assign_ownership(&mut lm, &state.cells, &tract);
    let outlines = cells_boundary_rings(&state.mesh, &tract, &state.meta.bounds);
    let measured = if outlines.is_empty() { 0.0 } else { rings_area_km2(&outlines, ctx.planet_r) };
    let area_km2 = if measured > 0.0 { f64::max(1.0, measured.round()) } else { (tract.len() as f64 * ctx.avg_cell_area_km2).round() };
    lm.bounds = rings_bounds(&outlines);
    lm.outlines = outlines;
    lm.area_km2 = Some(area_km2);
    lm.prominence = (tract.len() * 40) as f64;
    let target = SacredTarget::Forest(build.forests.len());
    let elev = mean_elev.round();
    build.candidates.push(SacredCandidate::new(SacredKind::Forest, [lon, lat], centre, tract, elev, area_km2, target));
    build.forests.push(PendingForest { landmark: lm, word, biome, mean_elev });
}
