//! Port of packages/generator/src/rural-economy/b.ts.

use super::cell_precompute::{precompute_rural_cells, CellPrecompute};
use super::default_radius_meters_for::coarse_cluster_hash;
use super::generate_rural_economy_args::GenerateRuralEconomyArgs;
use super::resolve_mine_deposit::{resolve_agrarian_regime, FOREST_BIOMES, SALT_BIOMES};
use super::routes::RuralEconomyRoutes;
use crate::core::{
    create_prng, derive_seed, AgrarianRegime, ArchitecturalStyle, Biome, GeoBounds, Prng, RuralLandUseKind, BIOMES,
    PIN_RURAL_LAND_USE,
};
use fmg_js::max;
use rustc_hash::FxHashMap;

/// Part of `generateRuralEconomy`: the values `ruralEconomyB` creates. Maps keep indexes into
/// `state.cultures` / `state.namebases` / `state.settlements` (lookups only).
pub struct RuralEconomyB {
    pub b: GeoBounds,
    pub counts: Vec<u16>,
    pub culture_by_id: FxHashMap<u32, usize>,
    pub default_nb: Option<usize>,
    pub flow_angle: Vec<f32>,
    pub has_seismic: bool,
    pub has_tectonics: bool,
    pub hop_dist: Vec<u8>,
    pub is_settlement_cell: Vec<u8>,
    pub namebase_by_id: FxHashMap<String, usize>,
    pub nearest_sett_id: Vec<i32>,
    pub on_land_route: Vec<u8>,
    pub rng: Prng,
    pub seed: u32,
    pub slope_grade: Vec<f32>,
    pub smoothed: Vec<u8>,
    /// Indexes into `state.settlements`, sorted by id.
    pub sorted_settlements: Vec<usize>,
    pub touches_coast: Vec<u8>,
    pub touches_salt_lake: Vec<u8>,
}

const fn code(k: RuralLandUseKind) -> u8 {
    k as u8
}

/// Part of `generateRuralEconomy`: `seed`, `rng`, `cultureById`, `namebaseById`, `settlementById`,
/// `defaultNb` and what goes with them.
pub fn rural_economy_b(args: &mut GenerateRuralEconomyArgs, routes_part: &RuralEconomyRoutes) -> RuralEconomyB {
    let state = &mut *args.state;
    let n = routes_part.n;
    let mut land_use = state.cells.rural_land_use.take().expect("ruralLandUse");
    let (mesh, cells, settlements) = (&state.mesh, &state.cells, &state.settlements);
    let seed = derive_seed(state.meta.world_seed as f64, "rural-economy:v1");
    let rng = create_prng(seed);
    let culture_by_id: FxHashMap<u32, usize> =
        state.cultures.iter().enumerate().map(|(i, c)| (c.id, i)).collect();
    let namebase_by_id: FxHashMap<String, usize> =
        state.namebases.iter().enumerate().map(|(i, nb)| (nb.id.clone(), i)).collect();
    let settlement_by_id: FxHashMap<u32, usize> =
        settlements.iter().enumerate().map(|(i, s)| (s.id, i)).collect();
    let default_nb = (!state.namebases.is_empty()).then_some(0);
    let b = state.meta.bounds.clone();
    let CellPrecompute {
        on_land_route,
        hop_dist,
        nearest_sett_id,
        is_settlement_cell,
        sorted_settlements,
        slope_grade,
        touches_coast,
        touches_salt_lake,
        flow_angle,
    } = precompute_rural_cells(state, n);
    let has_tectonics = !state.tectonic_plates.is_empty();
    let has_seismic = cells.seismic_hazard.len() == n;
    // 4. Classify cell-level macro rural land use
    let cluster_freq = max(0.75, fmg_js::min(6.5, 36.0 / max(1.0, b.max_lon - b.min_lon)));
    use RuralLandUseKind as L;
    for c in 0..n {
        if (cells.pinned_mask[c] & PIN_RURAL_LAND_USE) != 0 {
            continue;
        }
        let elev = cells.elevation_meters[c] as f64;
        if elev < 0.0 || cells.waterbody_id[c] != -1 {
            land_use[c] = code(L::None);
            continue;
        }

        let hops = hop_dist[c];
        let biome = BIOMES[cells.biome_id[c] as usize];
        if biome == Biome::Ice || biome == Biome::Ocean || biome == Biome::Lake {
            land_use[c] = code(L::None);
            continue;
        }

        let temp = cells.temp_mean_c[c] as f64;
        let precip = cells.precip_mm[c] as f64;
        let flux = cells.runoff_flux[c] as f64;
        let slope = slope_grade[c] as f64;
        let seismic = if has_seismic { cells.seismic_hazard[c] as f64 } else { 0.0 };
        let on_road = on_land_route[c] == 1;
        let coast = touches_coast[c] == 1;
        let salt_lake = touches_salt_lake[c] == 1;

        let culture = culture_by_id.get(&(cells.culture_id[c] as u32)).map(|&i| &state.cultures[i]);
        let style: ArchitecturalStyle =
            culture.map(|c| c.architectural_style).unwrap_or(ArchitecturalStyle::MedievalEuropean);
        let sett = if nearest_sett_id[c] >= 0 {
            settlement_by_id.get(&(nearest_sett_id[c] as u32)).map(|&i| &settlements[i])
        } else {
            None
        };
        let pop_reach_bonus: u8 = match sett {
            Some(s) if s.population >= 18_000.0 => 2,
            Some(s) if s.population >= 5_000.0 => 1,
            _ => 0,
        };
        let eff_hops = hops as i32 - if on_road { 1 } else { 0 };
        let polity = cells.polity_id[c];

        // Beyond settled reach: only high-value nomadic steppe grazing or rich mineral mountains
        if hops > 8 + pop_reach_bonus {
            if (style == ArchitecturalStyle::Nomadic || biome == Biome::TemperateGrassland || biome == Biome::Savanna)
                && hops <= 11
                && polity > 0
            {
                land_use[c] = code(L::Pasture);
            } else {
                land_use[c] = code(L::None);
            }
            continue;
        }

        let cluster = coarse_cluster_hash(mesh.cell_lon[c] as f64, mesh.cell_lat[c] as f64, seed as f64, cluster_freq);
        let regime = resolve_agrarian_regime(style, biome, precip, flux, slope);

        // A. Extractive (saltworks strictly require ocean coast or SaltwaterLake!)
        let is_salt_coast = (coast || salt_lake) && SALT_BIOMES.contains(&biome) && hops <= 6 && cluster > 0.56;
        let is_mineral_upland = hops <= 9
            && ((elev >= 720.0 && slope >= 0.042)
                || (elev >= 480.0 && seismic >= 115.0 && slope >= 0.025)
                || (elev >= 1200.0 && biome == Biome::Alpine && hops <= 6));
        let is_quarry_hillside = hops <= 5 && elev >= 200.0 && elev < 640.0 && slope >= 0.010 && cluster > 0.56;
        if is_salt_coast || (is_mineral_upland && cluster > 0.34) || is_quarry_hillside {
            land_use[c] = code(L::MiningQuarry);
            continue;
        }

        // B. Desert: only habitable along river corridors / oases
        if biome == Biome::Desert {
            if flux >= 5.0 && hops <= 6 {
                land_use[c] =
                    if cluster < 0.28 && hops <= 3 { code(L::Orchard) } else { code(L::ArableIrrigated) };
            } else if flux >= 2.0 && hops <= 4 {
                land_use[c] = code(L::Pasture);
            } else {
                land_use[c] = code(L::None);
            }
            continue;
        }

        // C. Tundra & Alpine: seasonal pastoralism only
        if biome == Biome::Tundra || biome == Biome::Alpine {
            land_use[c] = if hops <= 5 { code(L::Pasture) } else { code(L::None) };
            continue;
        }

        // D. Orchards, vineyards, olive groves, tea terraces, spice plantations
        let orchard_favored = (biome == Biome::MediterraneanScrub && hops <= 5 && cluster < 0.34)
            || ((biome == Biome::TemperateDeciduousForest || biome == Biome::TemperateRainforest)
                && hops >= 1
                && hops <= 3
                && temp >= 10.5
                && cluster < 0.17)
            || ((biome == Biome::TropicalSeasonalForest || biome == Biome::TropicalRainforest)
                && hops <= 4
                && cluster < 0.26)
            || ((style == ArchitecturalStyle::EastAsian
                || style == ArchitecturalStyle::SouthAsian
                || style == ArchitecturalStyle::XianxiaCelestial)
                && elev >= 240.0
                && elev <= 1150.0
                && precip >= 850.0
                && hops <= 5
                && cluster < 0.30);

        if orchard_favored {
            land_use[c] = code(L::Orchard);
            continue;
        }

        // E. Arable cultivation
        let arable_reach = (if flux >= 6.0 { 6 } else { 4 }) + pop_reach_bonus as i32;
        let arable_suitable = temp >= 5.5
            && elev < 1450.0
            && (precip >= 340.0 || flux >= 5.0)
            && (style != ArchitecturalStyle::Nomadic || hops <= 2 || flux >= 8.0);

        if arable_suitable && eff_hops <= arable_reach {
            if FOREST_BIOMES.contains(&biome) && hops >= 3 && (slope >= 0.04 || cluster > 0.62) {
                land_use[c] = code(L::Forestry);
            } else if (biome == Biome::TemperateGrassland || biome == Biome::Savanna)
                && hops >= 3
                && flux < 5.0
                && cluster > 0.56
            {
                land_use[c] = code(L::Pasture);
            } else if regime == AgrarianRegime::RicePaddy || regime == AgrarianRegime::ChinampaBeds {
                land_use[c] = code(L::ArablePaddy);
            } else if regime == AgrarianRegime::HillsideTerrace {
                land_use[c] = code(L::ArableTerrace);
            } else if regime == AgrarianRegime::IrrigatedBasin {
                land_use[c] = code(L::ArableIrrigated);
            } else {
                land_use[c] = code(L::ArableStrips);
            }
            continue;
        }

        // F. Managed forestry & charcoal woods
        if FOREST_BIOMES.contains(&biome) && hops <= 6 + pop_reach_bonus {
            land_use[c] = code(L::Forestry);
            continue;
        }

        // G. Outer ring grazing pastures & rangeland
        if (biome == Biome::TemperateGrassland
            || biome == Biome::Savanna
            || biome == Biome::MediterraneanScrub
            || biome == Biome::Wetland)
            && hops <= 7 + pop_reach_bonus
        {
            land_use[c] = code(L::Pasture);
            continue;
        }

        land_use[c] = code(L::None);
    }
    // 5. Light 1-pass majority smoothing over non-pinned rural cells to eliminate single-cell speckles
    let smoothed = land_use.to_vec();
    let counts = vec![0u16; 9];
    state.cells.rural_land_use = Some(land_use);
    RuralEconomyB {
        b,
        counts,
        culture_by_id,
        default_nb,
        flow_angle,
        has_seismic,
        has_tectonics,
        hop_dist,
        is_settlement_cell,
        namebase_by_id,
        nearest_sett_id,
        on_land_route,
        rng,
        seed,
        slope_grade,
        smoothed,
        sorted_settlements,
        touches_coast,
        touches_salt_lake,
    }
}
