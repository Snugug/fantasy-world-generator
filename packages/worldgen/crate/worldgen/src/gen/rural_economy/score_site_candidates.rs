//! Scoring of every reachable rural cell as a candidate site of each kind its land use supports.

use super::resolve_mine_deposit::SALT_BIOMES;
use super::rural_cell_state::RuralCellState;
use super::site_candidates::SiteCandidate;
use crate::core::{Biome, Prng, RuralLandUseKind, RuralSiteKind, WorldState, BIOMES};
use rustc_hash::FxHashSet;
use RuralLandUseKind as L;
use RuralSiteKind as K;

const fn code(k: RuralLandUseKind) -> u8 {
    k as u8
}

/// What a cell offers a rural site: its reach from settlements and roads, its terrain and water,
/// and the score terms every kind shares.
struct CellProspect {
    c: usize,
    hops: u8,
    r_hops: u8,
    elev: f64,
    flux: f64,
    slope: f64,
    biome: Biome,
    on_road: bool,
    coast: bool,
    salt_lake: bool,
    seismic: f64,
    jitter: f64,
    near_road_network: bool,
    prox_bonus: f64,
    edge_factor: f64,
}

impl CellProspect {
    /// `v` when the cell is on a land route, else 0.
    fn on_road_f(&self, v: f64) -> f64 {
        if self.on_road { v } else { 0.0 }
    }

    /// Adds this cell to the `kind` bucket with the given score (scaled by clipped-edge factor).
    fn push(&self, buckets: &mut [Vec<SiteCandidate>], kind: RuralSiteKind, score: f64) {
        buckets[kind as usize].push(SiteCandidate { cell_id: self.c as u32, score: score * self.edge_factor });
    }
}

/// The candidate buckets, indexed by `RuralSiteKind as usize`, in cell order.
pub(super) fn score_site_candidates(
    state: &WorldState,
    n: usize,
    land_use: &[u8],
    road_hop_dist: &[u8],
    occupied_cells: &FxHashSet<u32>,
    b_part: &mut RuralCellState,
    edge_taper_m: f64,
) -> Vec<Vec<SiteCandidate>> {
    let mut buckets: Vec<Vec<SiteCandidate>> = vec![Vec::new(); RuralSiteKind::ALL.len()];
    for c in 0..n {
        if occupied_cells.contains(&(c as u32))
            || b_part.is_settlement_cell[c] == 1
            || b_part.open_edge.is_in_clipped_margin(c)
        {
            continue;
        }
        let lu = land_use[c];
        if lu == code(L::None) {
            continue;
        }
        let hops = b_part.hop_dist[c];
        if !(1..=7).contains(&hops) {
            continue;
        }

        let p = cell_prospect(state, b_part, c, hops, road_hop_dist[c], edge_taper_m);
        let rng = &mut b_part.rng;
        if lu == code(L::MiningQuarry) {
            push_extractive_candidates(&p, &mut buckets);
        } else if lu == code(L::Orchard) {
            push_orchard_candidates(&p, &mut buckets, rng);
        } else if lu == code(L::Pasture) {
            push_pasture_candidates(&p, &mut buckets);
        } else if lu == code(L::Forestry) {
            push_forestry_candidates(&p, &mut buckets);
        } else {
            push_arable_candidates(&p, &mut buckets, rng);
        }
    }
    buckets
}

/// Reads the cell's terrain and reach and draws its score jitter.
fn cell_prospect(
    state: &WorldState,
    b_part: &mut RuralCellState,
    c: usize,
    hops: u8,
    r_hops: u8,
    edge_taper_m: f64,
) -> CellProspect {
    let cells = &state.cells;
    let edge_factor = b_part.open_edge.suitability_factor(c, edge_taper_m, 0.80);
    let rng = &mut b_part.rng;

    let elev = cells.elevation_meters[c] as f64;
    let flux = cells.runoff_flux[c] as f64;
    let slope = b_part.slope_grade[c] as f64;
    let biome = BIOMES[cells.biome_id[c] as usize];
    let on_road = b_part.on_land_route[c] == 1;
    let coast = b_part.touches_coast[c] == 1;
    let salt_lake = b_part.touches_salt_lake[c] == 1;
    let seismic = if b_part.has_seismic { cells.seismic_hazard[c] as f64 } else { 0.0 };
    let jitter = rng.next_unit() * 0.35;
    let near_road_network = r_hops <= 1 && hops <= 4;
    let prox_bonus = (if r_hops == 0 {
        0.55
    } else if r_hops == 1 {
        0.25
    } else {
        0.0
    }) + (if hops <= 2 {
        0.35
    } else if hops == 3 {
        0.15
    } else {
        0.0
    });
    CellProspect {
        c,
        hops,
        r_hops,
        elev,
        flux,
        slope,
        biome,
        on_road,
        coast,
        salt_lake,
        seismic,
        jitter,
        near_road_network,
        prox_bonus,
        edge_factor,
    }
}

/// Salt pans on salt shores, mines in high or seismic ground, else quarries near roads.
fn push_extractive_candidates(p: &CellProspect, buckets: &mut [Vec<SiteCandidate>]) {
    let (prox_bonus, jitter) = (p.prox_bonus, p.jitter);
    if (p.coast || p.salt_lake) && SALT_BIOMES.contains(&p.biome) && (p.hops <= 6 || p.r_hops <= 2) {
        p.push(buckets, K::Saltworks, 1.2 + p.on_road_f(0.35) + prox_bonus + jitter);
    } else if p.elev >= 640.0 || p.seismic >= 115.0 {
        p.push(
            buckets,
            K::Mine,
            0.9 + f64::min(0.8, p.elev / 1800.0) + (p.seismic / 255.0) * 0.4 + p.on_road_f(0.3) + prox_bonus * 0.5 + jitter,
        );
    } else if p.r_hops <= 2 && p.hops <= 5 {
        p.push(buckets, K::Quarry, 0.9 + f64::min(0.5, p.slope * 6.0) + p.on_road_f(0.45) + prox_bonus + jitter);
    }
}

/// Orchard estates, and sometimes a winery or brewery where there is water or a road.
fn push_orchard_candidates(p: &CellProspect, buckets: &mut [Vec<SiteCandidate>], rng: &mut Prng) {
    let (prox_bonus, jitter) = (p.prox_bonus, p.jitter);
    if p.near_road_network {
        p.push(buckets, K::OrchardEstate, 1.0 + p.on_road_f(0.35) + prox_bonus + jitter);
    }
    if p.r_hops <= 1 && p.hops <= 3 && (p.flux >= 3.0 || p.on_road) && rng.next_unit() < 0.34 {
        p.push(buckets, K::BreweryWinery, 0.95 + p.on_road_f(0.4) + prox_bonus + jitter);
    }
}

/// Ranches, and tanneries or dyeworks where a stream runs.
fn push_pasture_candidates(p: &CellProspect, buckets: &mut [Vec<SiteCandidate>]) {
    let (prox_bonus, jitter) = (p.prox_bonus, p.jitter);
    if p.r_hops <= 2 && p.hops <= 5 {
        p.push(buckets, K::PastoralRanch, 0.9 + p.on_road_f(0.35) + prox_bonus + jitter);
    }
    if p.flux >= 4.0 && p.r_hops <= 1 && p.hops <= 3 {
        p.push(buckets, K::TanneryDyeworks, 1.05 + p.on_road_f(0.25) + prox_bonus + jitter);
    }
}

/// Logging camps and roadside kiln works.
fn push_forestry_candidates(p: &CellProspect, buckets: &mut [Vec<SiteCandidate>]) {
    let (prox_bonus, jitter, flux) = (p.prox_bonus, p.jitter, p.flux);
    if (p.r_hops <= 2 || flux >= 6.0) && p.hops <= 5 {
        p.push(
            buckets,
            K::LoggingCamp,
            0.85 + (if flux >= 6.0 { 0.35 } else { 0.0 }) + p.on_road_f(0.35) + prox_bonus + jitter,
        );
    }
    if p.r_hops <= 1 && p.hops <= 3 && p.on_road {
        p.push(buckets, K::KilnWorks, 0.85 + (if flux >= 4.0 { 0.25 } else { 0.0 }) + prox_bonus + jitter);
    }
}

/// Arable cells: farmsteads, mills, and the odd brewery, tannery or kiln by the road.
fn push_arable_candidates(p: &CellProspect, buckets: &mut [Vec<SiteCandidate>], rng: &mut Prng) {
    let (prox_bonus, jitter, flux) = (p.prox_bonus, p.jitter, p.flux);
    let (r_hops, hops, on_road, coast, biome) = (p.r_hops, p.hops, p.on_road, p.coast, p.biome);
    if p.near_road_network {
        p.push(
            buckets,
            K::Farmstead,
            1.0 + p.on_road_f(0.4) + (if flux >= 5.0 { 0.25 } else { 0.0 }) + prox_bonus + jitter,
        );
    }
    if flux >= 8.0 && p.near_road_network {
        p.push(buckets, K::Watermill, 1.1 + f64::min(0.4, flux / 40.0) + p.on_road_f(0.3) + prox_bonus + jitter);
    } else if flux < 4.0
        && p.slope < 0.03
        && p.near_road_network
        && (coast
            || biome == Biome::TemperateGrassland
            || biome == Biome::MediterraneanScrub
            || biome == Biome::TemperateDeciduousForest)
    {
        p.push(
            buckets,
            K::Windmill,
            0.95 + (if coast { 0.3 } else { 0.0 }) + p.on_road_f(0.25) + prox_bonus + jitter,
        );
    }
    if r_hops <= 1 && hops <= 3 && on_road && rng.next_unit() < 0.28 {
        p.push(buckets, K::BreweryWinery, 0.85 + prox_bonus + jitter);
    }
    if r_hops <= 1 && hops <= 3 && flux >= 4.0 && rng.next_unit() < 0.28 {
        p.push(buckets, K::TanneryDyeworks, 0.88 + prox_bonus + jitter);
    }
    if r_hops <= 1 && hops <= 3 && on_road && rng.next_unit() < 0.22 {
        p.push(buckets, K::KilnWorks, 0.82 + prox_bonus + jitter);
    }
}
