//! Each settlement's hinterland scored for bulk commodities, and the leading producers flagged.

use crate::core::{AdministrativeTier, Biome, Settlement, WorldState, BIOMES};
use crate::gen::road_graph::{collect_settlement_hinterland, compute_dry_land_components};
use rustc_hash::FxHashMap;

/// The bulk commodity a settlement's hinterland mostly yields.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DominantCommodity {
    Grain,
    Timber,
    Mining,
}

#[derive(Clone, Debug, PartialEq)]
pub struct SettlementCommodityProfile {
    pub settlement_id: u32,
    pub grain_score: f64,
    pub timber_score: f64,
    pub mining_score: f64,
    pub livestock_score: f64,
    pub maritime_score: f64,
    pub is_polity_top_grain: bool,
    pub is_polity_top_timber: bool,
    pub is_polity_top_mining: bool,
    pub is_continental_top_producer: bool,
    pub is_strategic_commodity_town: bool,
    pub dominant_commodity: Option<DominantCommodity>,
}

/// The grain, timber, mining and livestock yield of hinterland cell `c`.
fn cell_scores(state: &WorldState, c: usize) -> [f64; 4] {
    let (mesh, cells) = (&state.mesh, &state.cells);
    let biome = BIOMES[cells.biome_id[c] as usize];
    let elev = f64::max(0.0, cells.elevation_meters[c] as f64);
    let (temp, precip, flux) = (cells.temp_mean_c[c] as f64, cells.precip_mm[c] as f64, cells.runoff_flux[c] as f64);
    let mut max_diff = 0.0;
    for k in mesh.cell_neighbor_offsets[c] as usize..mesh.cell_neighbor_offsets[c + 1] as usize {
        let nb = cells.elevation_meters[mesh.cell_neighbor_ids[k] as usize] as f64;
        if nb >= 0.0 {
            max_diff = f64::max(max_diff, (elev - nb).abs());
        }
    }
    let biome_grain = match biome {
        Biome::TemperateGrassland => 1.0,
        Biome::TemperateDeciduousForest => 0.78,
        Biome::Savanna | Biome::MediterraneanScrub => 0.68,
        Biome::TropicalSeasonalForest => 0.65,
        _ => 0.08,
    };
    let flat_bonus = if elev < 380.0 && max_diff < 180.0 { 1.0 } else if elev < 650.0 { 0.55 } else { 0.1 };
    let climate_bonus = if (6.0..=26.0).contains(&temp) && (precip >= 360.0 || flux >= 10.0) { 1.0 } else { 0.35 };
    let alluvial_bonus = f64::min(0.28, flux / 45.0);
    let biome_timber = match biome {
        Biome::TemperateRainforest | Biome::BorealForest => 1.05,
        Biome::TemperateDeciduousForest | Biome::TropicalRainforest => 0.88,
        Biome::TropicalSeasonalForest => 0.72,
        _ => 0.0,
    };
    let log_drive_bonus = if biome_timber > 0.0 { f64::min(0.25, flux / 50.0) } else { 0.0 };
    let elev_ore = if elev > 950.0 { 1.05 } else if elev > 550.0 { 0.78 } else if elev > 340.0 { 0.35 } else { 0.0 };
    let relief_ore = if max_diff > 340.0 { 0.55 } else if max_diff > 200.0 { 0.32 } else { 0.0 };
    let biome_pasture = match biome {
        Biome::Savanna | Biome::TemperateGrassland => 0.85,
        Biome::MediterraneanScrub => 0.75,
        Biome::Tundra => 0.35,
        _ => 0.12,
    };
    [
        f64::min(1.25, biome_grain * flat_bonus * climate_bonus + alluvial_bonus),
        biome_timber + log_drive_bonus,
        f64::min(1.25, elev_ore + relief_ore),
        biome_pasture,
    ]
}

/// The profile of the settlement in cell `c0`: its 2-ring hinterland's scores, the home cell
/// weighted 2.2, and its dominant commodity (flags unset).
fn hinterland_profile(state: &WorldState, land_comp: &[i32], settlement_id: u32, c0: usize) -> SettlementCommodityProfile {
    let (ring, coastal_edges) = collect_settlement_hinterland(state, land_comp, c0);
    let mut acc = [0.0f64; 4];
    let mut weight_sum = 0.0;
    for &c in ring.iter() {
        let w = if c == c0 { 2.2 } else { 1.0 };
        weight_sum += w;
        for (a, v) in acc.iter_mut().zip(cell_scores(state, c as usize)) {
            *a += w * v;
        }
    }
    let inv_w = 1.0 / f64::max(1.0, weight_sum);
    let [grain_score, timber_score, mining_score, livestock_score] = acc.map(|a| a * inv_w);
    let top_val = f64::max(f64::max(f64::max(f64::NEG_INFINITY, grain_score), timber_score), mining_score);
    let dominant_commodity = (top_val >= 0.42).then_some(if mining_score == top_val {
        DominantCommodity::Mining
    } else if timber_score == top_val {
        DominantCommodity::Timber
    } else {
        DominantCommodity::Grain
    });
    SettlementCommodityProfile {
        settlement_id,
        grain_score,
        timber_score,
        mining_score,
        livestock_score,
        maritime_score: if coastal_edges > 0 { f64::min(1.0, 0.55 + coastal_edges as f64 * 0.15) } else { 0.0 },
        is_polity_top_grain: false,
        is_polity_top_timber: false,
        is_polity_top_mining: false,
        is_continental_top_producer: false,
        is_strategic_commodity_town: false,
        dominant_commodity,
    }
}

/// Grain (0), timber (1) or mining (2) score of a profile.
fn score(p: &SettlementCommodityProfile, k: usize) -> f64 {
    [p.grain_score, p.timber_score, p.mining_score][k]
}

/// Settlements of `list` (indexes) that are towns, where there are at least `min` of them; else all.
fn town_pool(settlements: &[Settlement], list: &[usize], min: usize) -> Vec<usize> {
    let towns: Vec<usize> = list.iter().copied().filter(|&i| settlements[i].administrative_tier != AdministrativeTier::None).collect();
    if towns.len() >= min { towns } else { list.to_vec() }
}

/// Evaluates each settlement's 2-ring Voronoi hinterland for primary bulk commodity output and flags
/// polity-level and continental-level commodity leaders. Keyed by settlement id.
pub fn compute_settlement_commodity_profiles(state: &WorldState, land_comp_in: Option<&[i32]>) -> FxHashMap<u32, SettlementCommodityProfile> {
    let own;
    let land_comp: &[i32] = match land_comp_in {
        Some(l) => l,
        None => {
            own = compute_dry_land_components(state);
            &own
        }
    };
    let settlements = &state.settlements;
    let mut profiles: FxHashMap<u32, SettlementCommodityProfile> = FxHashMap::default();
    for s in settlements {
        profiles.insert(s.id, hinterland_profile(state, land_comp, s.id, s.cell_id as usize));
    }
    // Each group's flags are its own and only ever set: the order the groups are read in does not matter.
    let mut by_polity: FxHashMap<u32, Vec<usize>> = FxHashMap::default();
    let mut by_comp: FxHashMap<i32, Vec<usize>> = FxHashMap::default();
    for (si, s) in settlements.iter().enumerate() {
        if s.polity_id > 0 {
            by_polity.entry(s.polity_id).or_default().push(si);
        }
        let comp = land_comp[s.cell_id as usize];
        if comp >= 0 {
            by_comp.entry(comp).or_default().push(si);
        }
    }
    for list in by_polity.values().filter(|l| l.len() >= 2) {
        flag_polity_tops(&mut profiles, settlements, &town_pool(settlements, list, 2));
    }
    for list in by_comp.values().filter(|l| l.len() >= 3) {
        flag_continental_tops(&mut profiles, settlements, &town_pool(settlements, list, 3), if list.len() >= 12 { 2 } else { 1 });
    }
    for p in profiles.values_mut() {
        p.is_strategic_commodity_town = p.is_polity_top_grain || p.is_polity_top_timber || p.is_polity_top_mining || p.is_continental_top_producer;
    }
    profiles
}

/// The polity's #1 breadbasket, lumber and mining producers among `pool`.
fn flag_polity_tops(profiles: &mut FxHashMap<u32, SettlementCommodityProfile>, settlements: &[Settlement], pool: &[usize]) {
    for k in 0..3 {
        let mut best: Option<u32> = None;
        for id in pool.iter().map(|&i| settlements[i].id) {
            let v = score(&profiles[&id], k);
            if v >= 0.44 && best.is_none_or(|b| v > score(&profiles[&b], k)) {
                best = Some(id);
            }
        }
        if let Some(p) = best.map(|b| profiles.get_mut(&b).unwrap()) {
            *[&mut p.is_polity_top_grain, &mut p.is_polity_top_timber, &mut p.is_polity_top_mining][k] = true;
        }
    }
}

/// The landmass's leading `top_k` producers of each commodity among `pool`.
fn flag_continental_tops(profiles: &mut FxHashMap<u32, SettlementCommodityProfile>, settlements: &[Settlement], pool: &[usize], top_k: usize) {
    let mut flagged: Vec<u32> = Vec::new();
    for (k, min) in [(0, 0.48), (1, 0.48), (2, 0.46)] {
        // (score, place in the pool, id): the highest scores, the earlier in the pool among equals.
        let mut ids: Vec<(f64, usize, u32)> = pool
            .iter()
            .enumerate()
            .map(|(at, &i)| (score(&profiles[&settlements[i].id], k), at, settlements[i].id))
            .filter(|x| x.0 >= min)
            .collect();
        if ids.len() > top_k {
            ids.select_nth_unstable_by(top_k - 1, |a, b| b.0.total_cmp(&a.0).then(a.1.cmp(&b.1)));
            ids.truncate(top_k);
        }
        flagged.extend(ids.into_iter().map(|x| x.2));
    }
    for id in flagged {
        profiles.get_mut(&id).unwrap().is_continental_top_producer = true;
    }
}
