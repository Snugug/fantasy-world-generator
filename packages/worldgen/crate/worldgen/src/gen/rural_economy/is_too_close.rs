//! Port of packages/generator/src/rural-economy/is-too-close.ts.

use super::b::RuralEconomyB;
use super::generate_rural_economy_args::GenerateRuralEconomyArgs;
use super::resolve_mine_deposit::SALT_BIOMES;
use super::routes::RuralEconomyRoutes;
use crate::core::{Biome, RuralLandUseKind, RuralSite, RuralSiteKind, BIOMES, PIN_RURAL_LAND_USE};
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
        let cos_l = f64::max(0.2, libm::cos((lat * PI) / 180.0));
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
    b_part: &mut RuralEconomyB,
) -> RuralEconomyIsTooClose {
    let state = &mut *args.state;
    let n = routes_part.n;
    let mut land_use = state.cells.rural_land_use.take().expect("ruralLandUse");
    let (mesh, cells, settlements) = (&state.mesh, &state.cells, &state.settlements);
    let b = b_part.b.clone();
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
    // 2B. Multi-source BFS from ALL settlements & existing land roads (`roadHopDist`)
    let mut road_hop_dist = vec![255u8; n];
    {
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
    }
    // 6. Deterministic countryside RuralSite placement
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
    let mut buckets: Vec<Vec<SiteCandidate>> = vec![Vec::new(); RuralSiteKind::ALL.len()];
    let rng = &mut b_part.rng;
    let push = |buckets: &mut Vec<Vec<SiteCandidate>>, c: usize, kind: RuralSiteKind, score: f64| {
        buckets[kind as usize].push(SiteCandidate { cell_id: c as u32, kind, score });
    };
    use RuralSiteKind as K;
    for c in 0..n {
        if occupied_cells.contains(&(c as u32)) || b_part.is_settlement_cell[c] == 1 {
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

        let r_hops = road_hop_dist[c];
        let elev = cells.elevation_meters[c] as f64;
        let flux = cells.runoff_flux[c] as f64;
        let slope = b_part.slope_grade[c] as f64;
        let biome = BIOMES[cells.biome_id[c] as usize];
        let on_road = b_part.on_land_route[c] == 1;
        let coast = b_part.touches_coast[c] == 1;
        let salt_lake = b_part.touches_salt_lake[c] == 1;
        let seismic = if b_part.has_seismic { cells.seismic_hazard[c] as f64 } else { 0.0 };
        let jitter = rng.next() * 0.35;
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
        let on_road_f = |v: f64| if on_road { v } else { 0.0 };

        if lu == code(L::MiningQuarry) {
            if (coast || salt_lake) && SALT_BIOMES.contains(&biome) && (hops <= 6 || r_hops <= 2) {
                push(&mut buckets, c, K::Saltworks, 1.2 + on_road_f(0.35) + prox_bonus + jitter);
            } else if elev >= 640.0 || seismic >= 115.0 {
                push(
                    &mut buckets,
                    c,
                    K::Mine,
                    0.9 + f64::min(0.8, elev / 1800.0) + (seismic / 255.0) * 0.4 + on_road_f(0.3) + prox_bonus * 0.5 + jitter,
                );
            } else if r_hops <= 2 && hops <= 5 {
                push(&mut buckets, c, K::Quarry, 0.9 + f64::min(0.5, slope * 6.0) + on_road_f(0.45) + prox_bonus + jitter);
            }
            continue;
        }

        if lu == code(L::Orchard) {
            if near_road_network {
                push(&mut buckets, c, K::OrchardEstate, 1.0 + on_road_f(0.35) + prox_bonus + jitter);
            }
            if r_hops <= 1 && hops <= 3 && (flux >= 3.0 || on_road) && rng.next() < 0.34 {
                push(&mut buckets, c, K::BreweryWinery, 0.95 + on_road_f(0.4) + prox_bonus + jitter);
            }
            continue;
        }

        if lu == code(L::Pasture) {
            if r_hops <= 2 && hops <= 5 {
                push(&mut buckets, c, K::PastoralRanch, 0.9 + on_road_f(0.35) + prox_bonus + jitter);
            }
            if flux >= 4.0 && r_hops <= 1 && hops <= 3 {
                push(&mut buckets, c, K::TanneryDyeworks, 1.05 + on_road_f(0.25) + prox_bonus + jitter);
            }
            continue;
        }

        if lu == code(L::Forestry) {
            if (r_hops <= 2 || flux >= 6.0) && hops <= 5 {
                push(
                    &mut buckets,
                    c,
                    K::LoggingCamp,
                    0.85 + (if flux >= 6.0 { 0.35 } else { 0.0 }) + on_road_f(0.35) + prox_bonus + jitter,
                );
            }
            if r_hops <= 1 && hops <= 3 && on_road {
                push(&mut buckets, c, K::KilnWorks, 0.85 + (if flux >= 4.0 { 0.25 } else { 0.0 }) + prox_bonus + jitter);
            }
            continue;
        }

        // Arable cells
        if near_road_network {
            push(
                &mut buckets,
                c,
                K::Farmstead,
                1.0 + on_road_f(0.4) + (if flux >= 5.0 { 0.25 } else { 0.0 }) + prox_bonus + jitter,
            );
        }
        if flux >= 8.0 && near_road_network {
            push(&mut buckets, c, K::Watermill, 1.1 + f64::min(0.4, flux / 40.0) + on_road_f(0.3) + prox_bonus + jitter);
        } else if flux < 4.0
            && slope < 0.03
            && near_road_network
            && (coast
                || biome == Biome::TemperateGrassland
                || biome == Biome::MediterraneanScrub
                || biome == Biome::TemperateDeciduousForest)
        {
            push(
                &mut buckets,
                c,
                K::Windmill,
                0.95 + (if coast { 0.3 } else { 0.0 }) + on_road_f(0.25) + prox_bonus + jitter,
            );
        }
        if r_hops <= 1 && hops <= 3 && on_road && rng.next() < 0.28 {
            push(&mut buckets, c, K::BreweryWinery, 0.85 + prox_bonus + jitter);
        }
        if r_hops <= 1 && hops <= 3 && flux >= 4.0 && rng.next() < 0.28 {
            push(&mut buckets, c, K::TanneryDyeworks, 0.88 + prox_bonus + jitter);
        }
        if r_hops <= 1 && hops <= 3 && on_road && rng.next() < 0.22 {
            push(&mut buckets, c, K::KilnWorks, 0.82 + prox_bonus + jitter);
        }
    }
    state.cells.rural_land_use = Some(land_use);
    // Quota allocation across categories
    let t = target_site_count;
    let quotas: Vec<(RuralSiteKind, f64)> = vec![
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
    ];
    let rural_sites: Vec<RuralSite> = routes_part.pinned_sites.clone();
    RuralEconomyIsTooClose { buckets, is_too_close, occupied_cells, quotas, rural_sites }
}
