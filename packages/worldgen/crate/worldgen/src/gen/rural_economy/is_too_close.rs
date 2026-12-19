//! Is too close (`SiteCandidate`, `IsTooClose`, `rural_economy_is_too_close`) for rural economy.

use super::rural_cell_state::RuralCellState;
use super::generate_rural_economy_args::GenerateRuralEconomyArgs;
use super::routes::RuralEconomyRoutes;
use super::score_site_candidates::score_site_candidates;
use crate::core::{RuralLandUseKind, RuralSite, RuralSiteKind, WorldState, PIN_RURAL_LAND_USE};
use rustc_hash::FxHashSet;
use std::f64::consts::PI;

/// `SiteCandidate`.
#[derive(Clone, Copy, Debug)]
pub struct SiteCandidate {
    pub cell_id: u32,
    pub kind: RuralSiteKind,
    pub score: f64,
}

/// The `isTooClose` closure and the coordinates it reads (`placedCoords` grows as sites are placed).
pub struct IsTooClose {
    pub settlement_coords: Vec<[f64; 2]>,
    pub placed_coords: Vec<[f64; 2]>,
    pub min_sett_clear_sq: f64,
    pub min_spacing_sq: f64,
}

impl IsTooClose {
    /// `isTooClose(lon, lat, mult = 1.0)`.
    pub fn call(&self, lon: f64, lat: f64, mult: f64) -> bool {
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

/// Part of `generateRuralEconomy`: the values `ruralEconomyIsTooClose` creates. `buckets` is indexed
/// by `RuralSiteKind as usize` (the declaration order of the TS `Record`).
pub struct RuralEconomyIsTooClose {
    pub buckets: Vec<Vec<SiteCandidate>>,
    pub is_too_close: IsTooClose,
    /// `occupiedCells`: a Set only ever copied into `usedSiteCells` and queried.
    pub occupied_cells: FxHashSet<u32>,
    pub quotas: Vec<(RuralSiteKind, f64)>,
    pub rural_sites: Vec<RuralSite>,
}

const fn code(k: RuralLandUseKind) -> u8 {
    k as u8
}

/// Part of `generateRuralEconomy`: `roadHopDist`, `targetSiteCount`, `occupiedCells`,
/// `minSiteSpacingDeg`, `minSpacingSq`, `minSettClearDeg` and what goes with them.
pub fn rural_economy_is_too_close(
    args: &mut GenerateRuralEconomyArgs,
    routes_part: &RuralEconomyRoutes,
    b_part: &mut RuralCellState,
) -> RuralEconomyIsTooClose {
    let state = &mut *args.state;
    let n = routes_part.n;
    let mut land_use = state.cells.rural_land_use.take().expect("ruralLandUse");
    smooth_land_use_speckles(state, n, &mut land_use, b_part);
    let road_hop_dist = road_hop_distances(state, n, b_part);
    // 6. Deterministic countryside RuralSite placement
    let settlements = &state.settlements;
    let b = b_part.b.clone();
    let target_site_count =
        f64::max(18.0, f64::min(340.0, (settlements.len() as f64 * 1.85 + (n as f64).sqrt() * 0.45).round()));
    let mut occupied_cells: FxHashSet<u32> = FxHashSet::default();
    for s in settlements {
        occupied_cells.insert(s.cell_id);
    }
    for p in &routes_part.pinned_sites {
        occupied_cells.insert(p.cell_id);
    }
    for v in &state.volcanoes {
        occupied_cells.insert(v.cell_id);
    }
    let min_site_spacing_deg =
        f64::max(0.06, f64::min(0.65, (b.max_lon - b.min_lon) / (target_site_count.sqrt() * 2.1)));
    let min_spacing_sq = min_site_spacing_deg * min_site_spacing_deg;
    let min_sett_clear_deg = f64::max(0.08, f64::min(0.15, min_site_spacing_deg * 0.34));
    let min_sett_clear_sq = min_sett_clear_deg * min_sett_clear_deg;
    let settlement_coords: Vec<[f64; 2]> = settlements.iter().map(|s| [s.lon, s.lat]).collect();
    let placed_coords: Vec<[f64; 2]> = routes_part.pinned_sites.iter().map(|p| [p.lon, p.lat]).collect();
    let is_too_close = IsTooClose { settlement_coords, placed_coords, min_sett_clear_sq, min_spacing_sq };
    let buckets = score_site_candidates(state, n, &land_use, &road_hop_dist, &occupied_cells, b_part);
    state.cells.rural_land_use = Some(land_use);
    let quotas = site_quotas(target_site_count);
    let rural_sites: Vec<RuralSite> = routes_part.pinned_sites.clone();
    RuralEconomyIsTooClose { buckets, is_too_close, occupied_cells, quotas, rural_sites }
}

/// 5. Light 1-pass majority smoothing over non-pinned rural cells to eliminate single-cell speckles
fn smooth_land_use_speckles(state: &WorldState, n: usize, land_use: &mut [u8], b_part: &mut RuralCellState) {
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
        b_part.counts.fill(0);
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
            b_part.counts[v as usize] = b_part.counts[v as usize].wrapping_add(1);
            if v == cur {
                same += 1;
            }
            if v != code(L::None) && b_part.counts[v as usize] > best_cnt {
                best_cnt = b_part.counts[v as usize];
                best = v;
            }
        }
        if nb_total >= 3 && same == 0 && best_cnt >= 2 {
            b_part.smoothed[c] = best;
        }
    }
    land_use.copy_from_slice(&b_part.smoothed);
}

/// 2B. Multi-source BFS from ALL settlements & existing land roads (`roadHopDist`), capped at 8 hops
fn road_hop_distances(state: &WorldState, n: usize, b_part: &RuralCellState) -> Vec<u8> {
    let (mesh, cells) = (&state.mesh, &state.cells);
    let mut road_hop_dist = vec![255u8; n];
    let mut r_queue = vec![0usize; n];
    let mut r_head = 0usize;
    let mut r_tail = 0usize;
    for c in 0..n {
        if b_part.is_settlement_cell[c] == 1
            || (b_part.on_land_route[c] == 1 && cells.elevation_meters[c] as f64 >= 0.0 && cells.waterbody_id[c] == -1)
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

/// Quota allocation across categories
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
