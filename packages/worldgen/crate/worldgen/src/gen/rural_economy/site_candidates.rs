//! Rural site candidate smoothing, road-hop BFS, spacing checks, and category quotas.

use super::generate_rural_economy::PinnedRuralState;
use super::rural_cell_state::RuralCellState;
use super::score_site_candidates::score_site_candidates;
use crate::core::{RuralLandUseKind, RuralSite, RuralSiteKind, WorldState, PIN_RURAL_LAND_USE};
use crate::gen::polities::open_edge::map_area_sq_meters;
use crate::gen::polities::open_edge_ghosts::OpenEdgeGhosts;
use rustc_hash::FxHashSet;
use std::f64::consts::PI;

/// Scored candidate cell for a rural site kind.
#[derive(Clone, Copy, Debug)]
pub struct SiteCandidate {
    pub cell_id: u32,
    pub score: f64,
}

/// Minimum spacing check against settlements and already-placed rural sites.
pub struct IsTooClose {
    pub settlement_coords: Vec<[f64; 2]>,
    pub placed_coords: Vec<[f64; 2]>,
    pub edge_ghosts: OpenEdgeGhosts,
    pub planet_radius_m: f64,
    pub min_sett_clear_sq: f64,
    pub min_spacing_sq: f64,
    pub min_site_spacing_m: f64,
}

impl IsTooClose {
    /// Returns true if `(lon, lat)` falls within settlement clearance, `mult`-scaled site spacing,
    /// or the 2D continuum off-map phantom halo at the exact same `min_site_spacing_m * mult`.
    pub fn call(&self, lon: f64, lat: f64, mult: f64) -> bool {
        if self.edge_ghosts.blocks_lon_lat(lon, lat, self.min_site_spacing_m * mult, self.planet_radius_m) {
            return true;
        }
        let cos_l = f64::max(0.2, f64::cos((lat * PI) / 180.0));
        for p in &self.settlement_coords {
            let dx = (lon - p[0]) * cos_l;
            let dy = lat - p[1];
            if dx * dx + dy * dy < self.min_sett_clear_sq {
                return true;
            }
        }
        let thresh = self.min_spacing_sq * mult * mult;
        for p in &self.placed_coords {
            let dx = (lon - p[0]) * cos_l;
            let dy = lat - p[1];
            if dx * dx + dy * dy < thresh {
                return true;
            }
        }
        false
    }
}

/// Prepared site candidate buckets (indexed by `RuralSiteKind as usize`), spacing filter, occupied
/// cells, per-kind quotas, and initial pinned rural sites.
pub(super) struct SiteCandidatePool {
    pub(super) buckets: Vec<Vec<SiteCandidate>>,
    pub(super) is_too_close: IsTooClose,
    pub(super) occupied_cells: FxHashSet<u32>,
    pub(super) quotas: Vec<(RuralSiteKind, f64)>,
    pub(super) rural_sites: Vec<RuralSite>,
}

const fn code(k: RuralLandUseKind) -> u8 {
    k as u8
}

/// Smooths land-use speckles, computes road-hop distances, scores candidate cells per site kind,
/// and derives spacing thresholds and placement quotas.
pub(super) fn prepare_site_candidates(
    state: &mut WorldState,
    pinned: &PinnedRuralState,
    cell_state: &mut RuralCellState,
) -> SiteCandidatePool {
    let n = pinned.n;
    let mut land_use = state.cells.rural_land_use.take().expect("ruralLandUse");
    smooth_land_use_speckles(state, n, &mut land_use, cell_state);
    let road_hop_dist = road_hop_distances(state, n, cell_state);
    let settlements = &state.settlements;
    let b = cell_state.b.clone();
    let target_site_count =
        (settlements.len() as f64 * 1.85 + (n as f64).sqrt() * 0.45).round().clamp(18.0, 340.0);
    let mut occupied_cells: FxHashSet<u32> = FxHashSet::default();
    for s in settlements {
        occupied_cells.insert(s.cell_id);
    }
    for p in &pinned.pinned_sites {
        occupied_cells.insert(p.cell_id);
    }
    for v in &state.volcanoes {
        occupied_cells.insert(v.cell_id);
    }
    let min_site_spacing_deg =
        crate::math::clamp_nan_hi((b.max_lon - b.min_lon) / (target_site_count.sqrt() * 2.1), 0.06, 0.65);
    let min_site_spacing_m = min_site_spacing_deg * (state.meta.planet_radius_meters * PI / 180.0);
    let min_spacing_sq = min_site_spacing_deg * min_site_spacing_deg;
    let min_sett_clear_deg = crate::math::clamp_nan_hi(min_site_spacing_deg * 0.34, 0.08, 0.15);
    let min_sett_clear_sq = min_sett_clear_deg * min_sett_clear_deg;
    let settlement_coords: Vec<[f64; 2]> = settlements.iter().map(|s| [s.lon, s.lat]).collect();
    let placed_coords: Vec<[f64; 2]> = pinned.pinned_sites.iter().map(|p| [p.lon, p.lat]).collect();
    let edge_ghosts = if cell_state.open_edge.has_open_edge() {
        let dry_count = (0..n)
            .filter(|&c| state.cells.waterbody_id[c] == -1 && state.cells.elevation_meters[c] >= 0.0)
            .count();
        let dry_area_m2 = map_area_sq_meters(state) * (dry_count as f64 / f64::max(1.0, n as f64));
        let d_nn_rural = (dry_area_m2 / f64::max(1.0, target_site_count)).sqrt().max(min_site_spacing_m * 1.35);
        OpenEdgeGhosts::build_continuum(state, &cell_state.open_edge, d_nn_rural, "open-edge:rural-ghosts")
    } else {
        OpenEdgeGhosts::empty()
    };
    let is_too_close = IsTooClose {
        settlement_coords,
        placed_coords,
        edge_ghosts,
        planet_radius_m: state.meta.planet_radius_meters,
        min_sett_clear_sq,
        min_spacing_sq,
        min_site_spacing_m,
    };
    let buckets = score_site_candidates(state, n, &land_use, &road_hop_dist, &occupied_cells, cell_state);
    state.cells.rural_land_use = Some(land_use);
    let quotas = site_quotas(target_site_count);
    let rural_sites: Vec<RuralSite> = pinned.pinned_sites.clone();
    SiteCandidatePool { buckets, is_too_close, occupied_cells, quotas, rural_sites }
}

/// Light 1-pass majority smoothing over non-pinned rural cells to eliminate single-cell speckles.
fn smooth_land_use_speckles(state: &WorldState, n: usize, land_use: &mut [u8], cell_state: &mut RuralCellState) {
    let (mesh, cells) = (&state.mesh, &state.cells);
    use RuralLandUseKind as L;
    for c in 0..n {
        if (cells.pinned_mask[c] & PIN_RURAL_LAND_USE) != 0 {
            continue;
        }
        let cur = land_use[c];
        if cur == code(L::None) || cur == code(L::MiningQuarry) {
            continue;
        }
        cell_state.counts.fill(0);
        let mut nb_total = 0;
        let mut same = 0;
        let mut best = cur;
        let mut best_cnt = 0u16;
        let s_off = mesh.cell_neighbor_offsets[c] as usize;
        let e_off = mesh.cell_neighbor_offsets[c + 1] as usize;
        for k in s_off..e_off {
            let nb = mesh.cell_neighbor_ids[k] as usize;
            if (cells.elevation_meters[nb] as f64) < 0.0 || cells.waterbody_id[nb] != -1 {
                continue;
            }
            let v = land_use[nb];
            nb_total += 1;
            cell_state.counts[v as usize] = cell_state.counts[v as usize].wrapping_add(1);
            if v == cur {
                same += 1;
            }
            if v != code(L::None) && cell_state.counts[v as usize] > best_cnt {
                best_cnt = cell_state.counts[v as usize];
                best = v;
            }
        }
        if best != code(L::ArablePaddy) && nb_total >= 3 && same == 0 && best_cnt >= 2 {
            cell_state.smoothed[c] = best;
        }
    }
    land_use.copy_from_slice(&cell_state.smoothed);
}

/// Multi-source BFS from all settlements and existing land roads, capped at 8 hops.
fn road_hop_distances(state: &WorldState, n: usize, cell_state: &RuralCellState) -> Vec<u8> {
    let (mesh, cells) = (&state.mesh, &state.cells);
    let mut road_hop_dist = vec![255u8; n];
    let mut r_queue = vec![0usize; n];
    let mut r_head = 0usize;
    let mut r_tail = 0usize;
    for c in 0..n {
        if cell_state.is_settlement_cell[c] == 1
            || (cell_state.on_land_route[c] == 1
                && cells.elevation_meters[c] as f64 >= 0.0
                && cells.waterbody_id[c] == -1)
        {
            road_hop_dist[c] = 0;
            r_queue[r_tail] = c;
            r_tail += 1;
        }
    }
    while r_head < r_tail {
        let u = r_queue[r_head];
        r_head += 1;
        let du = road_hop_dist[u];
        if du >= 8 {
            continue;
        }
        let s_off = mesh.cell_neighbor_offsets[u] as usize;
        let e_off = mesh.cell_neighbor_offsets[u + 1] as usize;
        for k in s_off..e_off {
            let nb = mesh.cell_neighbor_ids[k] as usize;
            if road_hop_dist[nb] != 255 {
                continue;
            }
            if (cells.elevation_meters[nb] as f64) < 0.0 || cells.waterbody_id[nb] != -1 {
                continue;
            }
            road_hop_dist[nb] = du + 1;
            r_queue[r_tail] = nb;
            r_tail += 1;
        }
    }
    road_hop_dist
}

/// Quota allocation across rural site categories.
fn site_quotas(t: f64) -> Vec<(RuralSiteKind, f64)> {
    use RuralSiteKind as K;
    vec![
        (K::Mine, f64::max(3.0, (t * 0.10).round())),
        (K::Quarry, f64::max(2.0, (t * 0.06).round())),
        (K::Saltworks, f64::max(1.0, (t * 0.05).round())),
        (K::Watermill, f64::max(3.0, (t * 0.10).round())),
        (K::Windmill, f64::max(2.0, (t * 0.06).round())),
        (K::Smelter, f64::max(2.0, (t * 0.06).round())),
        (K::KilnWorks, f64::max(2.0, (t * 0.06).round())),
        (K::TanneryDyeworks, f64::max(2.0, (t * 0.05).round())),
        (K::BreweryWinery, f64::max(2.0, (t * 0.06).round())),
        (K::OrchardEstate, f64::max(3.0, (t * 0.11).round())),
        (K::PastoralRanch, f64::max(3.0, (t * 0.10).round())),
        (K::LoggingCamp, f64::max(2.0, (t * 0.07).round())),
        (K::Farmstead, f64::max(4.0, (t * 0.14).round())),
    ]
}
