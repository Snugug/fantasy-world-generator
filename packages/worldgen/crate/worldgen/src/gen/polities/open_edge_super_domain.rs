//! Joint super-domain competitive placement for secondary settlements on open-boundary maps.
//!
//! Pre-placing ghosts before in-map settlements creates an asymmetric hard wall whose pair
//! correlation function `g(r)` peaks at `d ≈ spacing`, pushing towns into a displaced second-band
//! standing wave (`hop = 3..4`) while Stage 3B spacing relaxation breaks through coarse ghosts at
//! `hop = 1`. Extending the candidate domain seamlessly across every clipped dry frame edge
//! (`hop = 0` frame cells plus a mirrored off-map apron at exact Voronoi cell density
//! `1 / cell_span^2`) lets real and virtual candidates compete head-to-head in ONE unified
//! score-sorted placement stream across every spacing pass. Virtual winners block neighbors
//! identically to real settlements and are cropped at the viewport edge — making the rectangular
//! frame mathematically invisible to hard-disk packing.

use super::open_edge::{micro_site_jitter, open_edge_spacing_jitter, OpenEdgeField};
use super::open_edge_ghosts::{collect_dry_frame_sides, emit_corner_points, emit_side_points};
use super::resolve_settlement_anchor::is_coastal_land_cell;
use super::try_place_capital::SettlementsAndPolitiesTryPlaceCapital;
use crate::core::{create_prng, derive_seed, haversine_meters, WorldState};
use std::f64::consts::PI;

const DEG_TO_RAD: f64 = PI / 180.0;
const VIRTUAL_KEY_BIT: u64 = 1u64 << 63;

/// One virtual competitor in the clipped super-domain (`hop = 0` border cell or mirrored off-map
/// apron site) competing with real in-map cells in the exact same score-sorted passes.
#[derive(Clone, Copy)]
struct VirtualCandidate {
    lon: f64,
    lat: f64,
    rank_score: f32,
    key: u64,
    is_market_eligible: bool,
}

/// Unified super-domain placement state for all open-boundary settlement passes (`3A`, `Market`,
/// and `3B` relaxation passes).
pub(super) struct SuperDomainPlacer {
    virtual_cands: Vec<VirtualCandidate>,
    virtual_placed: Vec<bool>,
    unified: Vec<(f32, u32)>,
    placed_coords: Vec<[f64; 2]>,
}

impl SuperDomainPlacer {
    /// Builds the unified descending-score candidate stream (real `hop >= 1` cells + dry `hop = 0`
    /// cells + mirrored off-map apron at exact Voronoi cell density) and seeds `placed_coords`
    /// with all already-placed capitals.
    pub(super) fn build(
        state: &WorldState,
        tp: &SettlementsAndPolitiesTryPlaceCapital,
        candidates: &[usize],
        max_spacing_m: f64,
    ) -> Self {
        let seed = state.meta.world_seed;
        let virtual_cands = build_virtual_candidates(state, &tp.open_edge, &tp.scores, max_spacing_m);
        let reach_m = max_spacing_m * 3.0;
        let mut unified: Vec<(f32, u32)> = Vec::with_capacity(candidates.len() + virtual_cands.len());
        for &c in candidates {
            if !tp.open_edge.is_in_clipped_margin(c) {
                let w = edge_zone_weight(tp.open_edge.edge_dist_meters(c), reach_m);
                unified.push((tp.scores[c] + micro_site_jitter(seed, c as u64) * w as f32, c as u32));
            }
        }
        for (vi, vc) in virtual_cands.iter().enumerate() {
            unified.push((vc.rank_score, (tp.n + vi) as u32));
        }
        unified.sort_by(|a, b| b.0.total_cmp(&a.0).then(a.1.cmp(&b.1)));
        let virtual_placed = vec![false; virtual_cands.len()];
        let placed_coords: Vec<[f64; 2]> = tp
            .placed_cells
            .iter()
            .map(|&c| [state.mesh.cell_lon[c] as f64, state.mesh.cell_lat[c] as f64])
            .collect();
        Self { virtual_cands, virtual_placed, unified, placed_coords }
    }

    /// Runs one spacing pass over the unified stream; calls `place_real(tp, c)` whenever a real
    /// in-map cell wins and records virtual winners silently in `placed_coords`.
    pub(super) fn run_pass(
        &mut self,
        state: &WorldState,
        tp: &mut SettlementsAndPolitiesTryPlaceCapital,
        spacing: f64,
        cap: f64,
        market_only: bool,
        mut place_real: impl FnMut(&mut SettlementsAndPolitiesTryPlaceCapital, usize),
    ) {
        let mesh = &state.mesh;
        let radius = state.meta.planet_radius_meters;
        let seed = state.meta.world_seed;
        let n = tp.n;
        for &(_, id) in &self.unified {
            if tp.settlements.len() as f64 >= cap {
                break;
            }
            let idx = id as usize;
            if idx < n {
                if tp.placed_cell_set.contains(&idx)
                    || (market_only && !is_market_cell(state, &tp.scores, idx))
                {
                    continue;
                }
                let w = edge_zone_weight(tp.open_edge.edge_dist_meters(idx), spacing * 3.5);
                let eff_sp = spacing * (1.0 + (open_edge_spacing_jitter(seed, idx as u64) - 1.0) * w);
                let (lon, lat) = (mesh.cell_lon[idx] as f64, mesh.cell_lat[idx] as f64);
                if is_coord_too_close(lon, lat, &self.placed_coords, eff_sp, radius) {
                    continue;
                }
                place_real(tp, idx);
                self.placed_coords.push([lon, lat]);
            } else {
                let vi = idx - n;
                if self.virtual_placed[vi] {
                    continue;
                }
                let vc = self.virtual_cands[vi];
                if market_only && !vc.is_market_eligible {
                    continue;
                }
                let eff_sp = spacing * open_edge_spacing_jitter(seed, vc.key);
                if is_coord_too_close(vc.lon, vc.lat, &self.placed_coords, eff_sp, radius) {
                    continue;
                }
                self.virtual_placed[vi] = true;
                self.placed_coords.push([vc.lon, vc.lat]);
            }
        }
    }
}

#[inline]
fn edge_zone_weight(edge_dist_m: f64, reach_m: f64) -> f64 {
    if !edge_dist_m.is_finite() || reach_m <= 0.0 || edge_dist_m >= reach_m {
        0.0
    } else if edge_dist_m <= reach_m * 0.5 {
        1.0
    } else {
        (1.0 - (edge_dist_m - reach_m * 0.5) / (reach_m * 0.5)).clamp(0.0, 1.0)
    }
}

#[inline]
pub(super) fn is_market_cell(state: &WorldState, scores: &[f32], c: usize) -> bool {
    (scores[c] as f64) >= 0.58 && (state.cells.runoff_flux[c] as f64) < 8.0 && !is_coastal_land_cell(state, c)
}

#[inline]
fn is_coord_too_close(lon: f64, lat: f64, placed: &[[f64; 2]], min_dist_m: f64, radius: f64) -> bool {
    if min_dist_m <= 0.0 {
        return false;
    }
    let m_per_deg_lat = DEG_TO_RAD * radius;
    for &[px, py] in placed {
        if (lat - py).abs() * m_per_deg_lat * 0.999 >= min_dist_m {
            continue;
        }
        if haversine_meters(lon, lat, px, py, radius) < min_dist_m {
            return true;
        }
    }
    false
}

/// Generates dry `hop = 0` frame cells plus the mirrored off-map apron at exact Voronoi cell
/// density (`cell_span_m`).
fn build_virtual_candidates(
    state: &WorldState,
    open_edge: &OpenEdgeField,
    scores: &[f32],
    max_spacing_m: f64,
) -> Vec<VirtualCandidate> {
    if !open_edge.has_open_edge() || max_spacing_m <= 0.0 {
        return Vec::new();
    }
    let (mesh, cells, bounds) = (&state.mesh, &state.cells, &state.meta.bounds);
    let (sides, dry_corners) = collect_dry_frame_sides(mesh, cells, bounds);
    if sides.iter().all(|s| s.is_empty()) {
        return Vec::new();
    }
    let seed = state.meta.world_seed;
    let mut out = Vec::new();
    for c in 0..mesh.cell_count as usize {
        if open_edge.is_in_clipped_margin(c) && scores[c] as f64 > 0.12 {
            out.push(VirtualCandidate {
                lon: mesh.cell_lon[c] as f64,
                lat: mesh.cell_lat[c] as f64,
                rank_score: scores[c] + micro_site_jitter(seed, c as u64),
                key: c as u64,
                is_market_eligible: is_market_cell(state, scores, c),
            });
        }
    }
    let step_m = open_edge.cell_span_m().max(1_000.0);
    let max_out = (max_spacing_m * 1.50).max(step_m * 2.0);
    let m_per_deg_lat = state.meta.planet_radius_meters * DEG_TO_RAD;
    let mut rng = create_prng(derive_seed(seed as f64, "open-edge:super-domain-apron"));
    let mut apron_pts = Vec::new();
    for (side_idx, cells_on_side) in sides.iter().enumerate() {
        emit_side_points(mesh, bounds, cells_on_side, side_idx, step_m, step_m, step_m * 0.35, max_out, m_per_deg_lat, &mut rng, &mut apron_pts);
    }
    emit_corner_points(bounds, dry_corners, step_m, step_m * 0.35, max_out, m_per_deg_lat, &mut rng, &mut apron_pts);
    let mut bnd_hint = 0usize;
    let mut mir_hint = 0usize;
    for (idx, [vlon, vlat]) in apron_pts.into_iter().enumerate() {
        let Some(c_bnd) = clamped_border_reference_cell(state, scores, vlon, vlat, &mut bnd_hint) else {
            continue;
        };
        let key = VIRTUAL_KEY_BIT | (idx as u64);
        let base = mirrored_plain_score(state, open_edge, scores, vlon, vlat, c_bnd, &mut mir_hint);
        out.push(VirtualCandidate {
            lon: vlon,
            lat: vlat,
            rank_score: base + micro_site_jitter(seed, key),
            key,
            is_market_eligible: base >= 0.58,
        });
    }
    out
}

/// 1-to-1 mirrored continental plain score for an off-map apron point `(vlon, vlat)`: reflects
/// across the exited frame side(s) to preserve exact 2D spatial variation without cloning a single
/// border cell across rows, while stripping coastal/confluence/fall-line point magnets and capping
/// above `bnd_base + 0.04` so lowland interiors never inflate a highland rim's off-map apron.
fn mirrored_plain_score(
    state: &WorldState,
    open_edge: &OpenEdgeField,
    scores: &[f32],
    vlon: f64,
    vlat: f64,
    c_bnd: usize,
    mir_hint: &mut usize,
) -> f32 {
    let b = &state.meta.bounds;
    let mlon = if vlon < b.min_lon {
        2.0 * b.min_lon - vlon
    } else if vlon > b.max_lon {
        2.0 * b.max_lon - vlon
    } else {
        vlon
    }
    .clamp(b.min_lon, b.max_lon);
    let mlat = if vlat < b.min_lat {
        2.0 * b.min_lat - vlat
    } else if vlat > b.max_lat {
        2.0 * b.max_lat - vlat
    } else {
        vlat
    }
    .clamp(b.min_lat, b.max_lat);
    let c_mir = state.mesh.nearest_cell(mlon, mlat, *mir_hint);
    *mir_hint = c_mir;
    let bnd_base = border_plain_score(state, open_edge, scores, c_bnd);
    if !is_habitable_dry(state, scores, c_mir) || is_coastal_land_cell(state, c_mir) {
        return bnd_base;
    }
    let mir_plain = plain_score_without_point_magnets(state, scores, c_mir);
    (mir_plain * 0.55 + bnd_base * 0.45).clamp(bnd_base - 0.14, bnd_base + 0.04)
}

/// Unbiased zero-gradient continental plain score for a clipped `hop = 0` cell and the off-map
/// apron directly outside it: mean of `c_bnd`'s immediate dry non-coastal `hop = 1` neighbors
/// (with point-magnet spikes stripped, falling back to `scores[c_bnd]`). Eliminates both the
/// `-0.04` boundary-truncation deficit at `hop = 0` and inverted-gradient mirror artifacts.
fn border_plain_score(state: &WorldState, open_edge: &OpenEdgeField, scores: &[f32], c_bnd: usize) -> f32 {
    let mesh = &state.mesh;
    let s = mesh.cell_neighbor_offsets[c_bnd] as usize;
    let e = mesh.cell_neighbor_offsets[c_bnd + 1] as usize;
    let (mut sum, mut cnt) = (0.0f64, 0usize);
    for i in s..e {
        let nb = mesh.cell_neighbor_ids[i] as usize;
        if !open_edge.is_in_clipped_margin(nb)
            && is_habitable_dry(state, scores, nb)
            && !is_coastal_land_cell(state, nb)
        {
            sum += plain_score_without_point_magnets(state, scores, nb) as f64;
            cnt += 1;
        }
    }
    if cnt > 0 { (sum / cnt as f64) as f32 } else { scores[c_bnd] }
}

/// Strips major-river confluence / fall-line point-magnet bonuses from a dry non-coastal cell's
/// score so interior waterfalls or mega-rivers never create phantom off-map magnets.
#[inline]
fn plain_score_without_point_magnets(state: &WorldState, scores: &[f32], c: usize) -> f32 {
    let flux = (state.cells.runoff_flux[c] as f64).max(0.0);
    let mut excess = 0.0;
    if flux > 3.0 {
        excess += (flux / 30.0).min(0.42) - (3.0 / 30.0);
    }
    if flux >= 9.0 {
        excess += (0.08 + flux.sqrt() * 0.032).min(0.26);
    }
    ((scores[c] as f64 - excess).clamp(0.12, 1.24)) as f32
}

/// Samples the clamped dry frame cell directly opposite `(vlon, vlat)` so the off-map apron
/// continues the border's actual inland habitability smoothly outward without reflecting interior
/// ocean bays or interior major rivers into phantom off-map magnets.
fn clamped_border_reference_cell(
    state: &WorldState,
    scores: &[f32],
    vlon: f64,
    vlat: f64,
    hint: &mut usize,
) -> Option<usize> {
    let b = &state.meta.bounds;
    let blon = vlon.clamp(b.min_lon, b.max_lon);
    let blat = vlat.clamp(b.min_lat, b.max_lat);
    let c_bnd = state.mesh.nearest_cell(blon, blat, *hint);
    *hint = c_bnd;
    is_habitable_dry(state, scores, c_bnd).then_some(c_bnd)
}

#[inline]
fn is_habitable_dry(state: &WorldState, scores: &[f32], c: usize) -> bool {
    state.cells.waterbody_id[c] == -1 && (state.cells.elevation_meters[c] as f64) >= 0.0 && (scores[c] as f64) > 0.12
}
