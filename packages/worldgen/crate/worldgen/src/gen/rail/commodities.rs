//! Port of packages/generator/src/rail/commodities.ts.

use crate::core::{AdministrativeTier, Biome, WorldState, BIOMES};
use crate::gen::road_graph::{collect_settlement_hinterland, compute_dry_land_components};
use fmg_js::collections::js_map;
use fmg_js::JsMap;

/// `SettlementCommodityProfile.dominantCommodity`.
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

/// Evaluates each settlement's 2-ring Voronoi hinterland for primary bulk commodity output and flags
/// polity-level and continental-level commodity leaders. Keyed by settlement id in settlement order.
pub fn compute_settlement_commodity_profiles(
    state: &WorldState,
    land_comp_in: Option<&[i32]>,
) -> JsMap<u32, SettlementCommodityProfile> {
    let mesh = &state.mesh;
    let cells = &state.cells;
    let own;
    let land_comp: &[i32] = match land_comp_in {
        Some(l) => l,
        None => {
            own = compute_dry_land_components(state);
            &own
        }
    };
    let settlements = &state.settlements;
    let mut profiles: JsMap<u32, SettlementCommodityProfile> = js_map();

    for s in settlements {
        let c0 = s.cell_id as usize;
        let (ring, coastal_edges) = collect_settlement_hinterland(state, land_comp, c0);

        let mut grain_acc = 0.0;
        let mut timber_acc = 0.0;
        let mut mining_acc = 0.0;
        let mut livestock_acc = 0.0;
        let mut weight_sum = 0.0;

        for &c in ring.iter() {
            let w = if c == c0 { 2.2 } else { 1.0 };
            weight_sum += w;
            let c = c as usize;
            let biome = BIOMES[cells.biome_id[c] as usize];
            let elev = fmg_js::max(0.0, cells.elevation_meters[c] as f64);
            let temp = cells.temp_mean_c[c] as f64;
            let precip = cells.precip_mm[c] as f64;
            let flux = cells.runoff_flux[c] as f64;

            let mut max_diff = 0.0;
            let cs = mesh.cell_neighbor_offsets[c] as usize;
            let ce = mesh.cell_neighbor_offsets[c + 1] as usize;
            for k in cs..ce {
                let cnb = mesh.cell_neighbor_ids[k] as usize;
                if cells.elevation_meters[cnb] as f64 >= 0.0 {
                    max_diff = fmg_js::max(max_diff, (elev - cells.elevation_meters[cnb] as f64).abs());
                }
            }

            let biome_grain = match biome {
                Biome::TemperateGrassland => 1.0,
                Biome::TemperateDeciduousForest => 0.78,
                Biome::Savanna | Biome::MediterraneanScrub => 0.68,
                Biome::TropicalSeasonalForest => 0.65,
                _ => 0.08,
            };
            let flat_bonus = if elev < 380.0 && max_diff < 180.0 {
                1.0
            } else if elev < 650.0 {
                0.55
            } else {
                0.1
            };
            let climate_bonus =
                if temp >= 6.0 && temp <= 26.0 && (precip >= 360.0 || flux >= 10.0) { 1.0 } else { 0.35 };
            let alluvial_bonus = fmg_js::min(0.28, flux / 45.0);
            grain_acc += w * fmg_js::min(1.25, biome_grain * flat_bonus * climate_bonus + alluvial_bonus);

            let biome_timber = match biome {
                Biome::TemperateRainforest | Biome::BorealForest => 1.05,
                Biome::TemperateDeciduousForest | Biome::TropicalRainforest => 0.88,
                Biome::TropicalSeasonalForest => 0.72,
                _ => 0.0,
            };
            let log_drive_bonus = if biome_timber > 0.0 { fmg_js::min(0.25, flux / 50.0) } else { 0.0 };
            timber_acc += w * (biome_timber + log_drive_bonus);

            let elev_ore = if elev > 950.0 {
                1.05
            } else if elev > 550.0 {
                0.78
            } else if elev > 340.0 {
                0.35
            } else {
                0.0
            };
            let relief_ore = if max_diff > 340.0 {
                0.55
            } else if max_diff > 200.0 {
                0.32
            } else {
                0.0
            };
            mining_acc += w * fmg_js::min(1.25, elev_ore + relief_ore);

            let biome_pasture = match biome {
                Biome::Savanna | Biome::TemperateGrassland => 0.85,
                Biome::MediterraneanScrub => 0.75,
                Biome::Tundra => 0.35,
                _ => 0.12,
            };
            livestock_acc += w * biome_pasture;
        }

        let inv_w = 1.0 / fmg_js::max(1.0, weight_sum);
        let grain_score = grain_acc * inv_w;
        let timber_score = timber_acc * inv_w;
        let mining_score = mining_acc * inv_w;
        let livestock_score = livestock_acc * inv_w;
        let maritime_score =
            if coastal_edges > 0 { fmg_js::min(1.0, 0.55 + coastal_edges as f64 * 0.15) } else { 0.0 };

        let mut dominant_commodity = None;
        let top_val = fmg_js::max_n(&[grain_score, timber_score, mining_score]);
        if top_val >= 0.42 {
            dominant_commodity = Some(if mining_score == top_val {
                DominantCommodity::Mining
            } else if timber_score == top_val {
                DominantCommodity::Timber
            } else {
                DominantCommodity::Grain
            });
        }

        // `Map.set` on an existing key keeps its place and replaces the object.
        profiles.insert(
            s.id,
            SettlementCommodityProfile {
                settlement_id: s.id,
                grain_score,
                timber_score,
                mining_score,
                livestock_score,
                maritime_score,
                is_polity_top_grain: false,
                is_polity_top_timber: false,
                is_polity_top_mining: false,
                is_continental_top_producer: false,
                is_strategic_commodity_town: false,
                dominant_commodity,
            },
        );
    }

    // Polity-level #1 breadbasket, lumber, and mining producers (settlement indexes).
    let mut by_polity: JsMap<u32, Vec<usize>> = js_map();
    let mut by_comp: JsMap<i32, Vec<usize>> = js_map();
    for (si, s) in settlements.iter().enumerate() {
        if s.polity_id > 0 {
            by_polity.entry(s.polity_id).or_default().push(si);
        }
        let comp = land_comp[s.cell_id as usize];
        if comp >= 0 {
            by_comp.entry(comp).or_default().push(si);
        }
    }

    for p_list in by_polity.values() {
        if p_list.len() < 2 {
            continue;
        }
        let town_pool: Vec<usize> =
            p_list.iter().copied().filter(|&i| settlements[i].administrative_tier != AdministrativeTier::None).collect();
        let pool = if town_pool.len() >= 2 { &town_pool } else { p_list };
        let mut best_g: Option<u32> = None;
        let mut best_t: Option<u32> = None;
        let mut best_m: Option<u32> = None;
        for &i in pool {
            let id = settlements[i].id;
            let p = &profiles[&id];
            if p.grain_score >= 0.44 && best_g.map_or(true, |b| p.grain_score > profiles[&b].grain_score) {
                best_g = Some(id);
            }
            if p.timber_score >= 0.44 && best_t.map_or(true, |b| p.timber_score > profiles[&b].timber_score) {
                best_t = Some(id);
            }
            if p.mining_score >= 0.44 && best_m.map_or(true, |b| p.mining_score > profiles[&b].mining_score) {
                best_m = Some(id);
            }
        }
        if let Some(b) = best_g {
            profiles.get_mut(&b).unwrap().is_polity_top_grain = true;
        }
        if let Some(b) = best_t {
            profiles.get_mut(&b).unwrap().is_polity_top_timber = true;
        }
        if let Some(b) = best_m {
            profiles.get_mut(&b).unwrap().is_polity_top_mining = true;
        }
    }

    for c_list in by_comp.values() {
        if c_list.len() < 3 {
            continue;
        }
        let c_town_pool: Vec<usize> =
            c_list.iter().copied().filter(|&i| settlements[i].administrative_tier != AdministrativeTier::None).collect();
        let c_pool = if c_town_pool.len() >= 3 { &c_town_pool } else { c_list };
        let top_k = if c_list.len() >= 12 { 2 } else { 1 };
        let sorted_by = |min: f64, score: &dyn Fn(&SettlementCommodityProfile) -> f64| -> Vec<u32> {
            let mut ids: Vec<u32> = c_pool
                .iter()
                .map(|&i| settlements[i].id)
                .filter(|id| score(&profiles[id]) >= min)
                .collect();
            fmg_js::sort::v8_sort_copy(&mut ids, |a, b| score(&profiles[&b]) - score(&profiles[&a]));
            ids
        };
        let g_sorted = sorted_by(0.48, &|p| p.grain_score);
        let t_sorted = sorted_by(0.48, &|p| p.timber_score);
        let m_sorted = sorted_by(0.46, &|p| p.mining_score);
        let flagged: Vec<u32> = g_sorted
            .iter()
            .take(top_k)
            .chain(t_sorted.iter().take(top_k))
            .chain(m_sorted.iter().take(top_k))
            .copied()
            .collect();
        for id in flagged {
            profiles.get_mut(&id).unwrap().is_continental_top_producer = true;
        }
    }

    for p in profiles.values_mut() {
        p.is_strategic_commodity_town =
            p.is_polity_top_grain || p.is_polity_top_timber || p.is_polity_top_mining || p.is_continental_top_producer;
    }

    profiles
}
