//! Which few lakes, peaks, volcanoes and forests each religion holds sacred: candidates scored by
//! theology, prominence and nearness to the faith's centre and holy sites, then picked apart from
//! one another, preferring a mix of kinds unless a tenet names one.

use super::context::LandmarkContext;
use super::sacred_score::{score_candidate, ReligionProfile};
use super::LandmarkBuild;
use crate::core::{haversine_meters, Religion, WorldState};
use rustc_hash::FxHashMap;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(crate) enum SacredKind {
    Lake,
    Peak,
    Forest,
    Volcano,
}

impl SacredKind {
    pub fn is_summit(self) -> bool {
        matches!(self, SacredKind::Peak | SacredKind::Volcano)
    }
}

/// What a chosen candidate marks: a landmark already named, a forest awaiting its name, or a volcano.
#[derive(Clone, Copy, Debug)]
pub(crate) enum SacredTarget {
    Landmark(usize),
    Forest(usize),
    Volcano(u32),
}

/// A site a religion may hold sacred.
pub(crate) struct SacredCandidate {
    pub kind: SacredKind,
    pub lon: f64,
    pub lat: f64,
    pub primary_cell: u32,
    pub cells: Vec<u32>,
    pub elevation_meters: f64,
    pub area_km2: f64,
    pub active_volcano: bool,
    pub target: SacredTarget,
}

impl SacredCandidate {
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        kind: SacredKind,
        lon: f64,
        lat: f64,
        primary_cell: u32,
        cells: Vec<u32>,
        elevation_meters: f64,
        area_km2: f64,
        target: SacredTarget,
    ) -> Self {
        Self { kind, lon, lat, primary_cell, cells, elevation_meters, area_km2, active_volcano: false, target }
    }
}

/// The religion of cell `c` (0 when none or out of range).
fn religion_at(state: &WorldState, c: u32) -> u32 {
    state.cells.religion_id.get(c as usize).map_or(0, |&r| r as u32)
}

/// Land cells per religion, and each candidate's cells per religion.
fn religion_counts(state: &WorldState, candidates: &[SacredCandidate]) -> (FxHashMap<u32, usize>, Vec<FxHashMap<u32, usize>>) {
    let mut land: FxHashMap<u32, usize> = FxHashMap::default();
    for c in (0..state.mesh.cell_count as usize).filter(|&c| super::is_dry_land(state, c)) {
        let rid = state.cells.religion_id[c] as u32;
        if rid > 0 {
            *land.entry(rid).or_insert(0) += 1;
        }
    }
    let per_candidate = candidates
        .iter()
        .map(|cand| {
            let mut counts: FxHashMap<u32, usize> = FxHashMap::default();
            for rid in cand.cells.iter().map(|&c| religion_at(state, c)).filter(|&r| r > 0) {
                *counts.entry(rid).or_insert(0) += 1;
            }
            counts
        })
        .collect();
    (land, per_candidate)
}

/// The share of candidate `i`'s cells under religion `rid`.
pub(super) fn religion_share(cands: &[SacredCandidate], counts: &[FxHashMap<u32, usize>], i: usize, rid: u32) -> f64 {
    let n = counts[i].get(&rid).copied().unwrap_or(0);
    n as f64 / cands[i].cells.len().max(1) as f64
}

/// The highest summit (peak or volcano) on the religion's ground, by candidate index.
fn highest_summit(state: &WorldState, cands: &[SacredCandidate], counts: &[FxHashMap<u32, usize>], rid: u32) -> Option<usize> {
    let mut best: Option<usize> = None;
    let mut best_elev = f64::NEG_INFINITY;
    for (i, cand) in cands.iter().enumerate().filter(|(_, c)| c.kind.is_summit()) {
        let on_ground = religion_at(state, cand.primary_cell) == rid || religion_share(cands, counts, i, rid) >= 0.3;
        if on_ground && cand.elevation_meters > best_elev {
            best_elev = cand.elevation_meters;
            best = Some(i);
        }
    }
    best
}

/// Picks up to `profile.max_sacred` of `scored` (best first), apart from one another.
fn pick_sites(cands: &[SacredCandidate], profile: &ReligionProfile, scored: Vec<(usize, f64)>, min_spacing_m: f64, planet_r: f64) -> Vec<usize> {
    let mut chosen: Vec<usize> = Vec::new();
    // Sites picked so far of each kind, by `SacredKind as usize`.
    let mut picked_kinds = [0usize; 4];
    let mut remaining = scored;
    while chosen.len() < profile.max_sacred && !remaining.is_empty() {
        let mut best: Option<(usize, f64)> = None;
        for (pos, &(idx, score)) in remaining.iter().enumerate() {
            let cand = &cands[idx];
            let too_close = chosen.iter().any(|&p| haversine_meters(cand.lon, cand.lat, cands[p].lon, cands[p].lat, planet_r) < min_spacing_m);
            if too_close {
                continue;
            }
            let dup_kind = picked_kinds[cand.kind as usize] > 0;
            let adj = score - if dup_kind && !profile.names_kind(cand.kind) { 30.0 } else { 0.0 };
            if adj >= profile.min_score && best.is_none_or(|(_, b)| adj > b) {
                best = Some((pos, adj));
            }
        }
        let Some((pos, _)) = best else { break };
        let (idx, _) = remaining.remove(pos);
        chosen.push(idx);
        picked_kinds[cands[idx].kind as usize] += 1;
    }
    chosen
}

/// Marks candidate `cand` sacred to religion `rid`.
fn mark_sacred(build: &mut LandmarkBuild, idx: usize, rid: u32) {
    let (target, kind) = (build.candidates[idx].target, build.candidates[idx].kind);
    if let super::SacredTarget::Volcano(vid) = target {
        match build.volcano_sacred.iter_mut().find(|(v, _)| *v == vid) {
            Some((_, ids)) if ids.contains(&rid) => {}
            Some((_, ids)) => ids.push(rid),
            None => build.volcano_sacred.push((vid, vec![rid])),
        }
        return;
    }
    let lm = build.target_mut(target).expect("landmark target");
    if !lm.sacred_religion_ids.contains(&rid) {
        lm.sacred_religion_ids.push(rid);
    }
    if lm.sacred_religion_id.is_none() {
        lm.sacred_religion_id = Some(rid);
        lm.prominence += if kind == SacredKind::Peak { 400.0 } else { 300.0 };
    }
}

/// The candidates religion `r` holds sacred, by candidate index.
fn sacred_sites_of(ctx: &LandmarkContext, cands: &[SacredCandidate], counts: &[FxHashMap<u32, usize>], r: &Religion, rel_cells: usize) -> Vec<usize> {
    let profile = ReligionProfile::new(ctx, r, rel_cells);
    let summit = highest_summit(ctx.state, cands, counts, r.id);
    let scored: Vec<(usize, f64)> = (0..cands.len())
        .filter_map(|i| score_candidate(ctx, &profile, cands, counts, i, summit).map(|s| (i, s)))
        .filter(|&(_, s)| s >= profile.min_score)
        .collect();
    let scored = crate::stable_sorted(scored, &|a, b| crate::ord(b.1 - a.1).then(a.0.cmp(&b.0)));
    let min_spacing_m = f64::min(150.0, ctx.width_km * 0.12) * 1000.0;
    pick_sites(cands, &profile, scored, min_spacing_m, ctx.planet_r)
}

/// Marks the curated sacred natural sites of every religion.
pub(super) fn assign_sacred_landmarks(ctx: &LandmarkContext, build: &mut LandmarkBuild) {
    let state = ctx.state;
    if state.religions.is_empty() || build.candidates.is_empty() || state.mesh.cell_count == 0 {
        return;
    }
    let (land, counts) = religion_counts(state, &build.candidates);
    for r in &state.religions {
        let rel_cells = land.get(&r.id).copied().unwrap_or(0);
        if rel_cells == 0 {
            continue;
        }
        for idx in sacred_sites_of(ctx, &build.candidates, &counts, r, rel_cells) {
            mark_sacred(build, idx, r.id);
        }
    }
}
