//! Port of packages/generator/src/economy-trade/compute-hinterland-scores.ts.

use crate::core::{
    create_prng, AdministrativeTier, ArchitecturalStyle, Biome, TradeGood, TradeGoodCategory, WorldState, BIOMES,
    TRADE_GOODS, TRADE_GOOD_SPECS,
};
use crate::gen::rail::compute_settlement_commodity_profiles;
use crate::gen::road_graph::{collect_settlement_hinterland, compute_dry_land_components};
use fmg_js::JsObject;
use rustc_hash::FxHashMap;

/// `GoodTonnes = Partial<Record<TradeGood, number>>`: a plain JS object whose keys come in insertion
/// order, which is observable once it is spread into `Settlement.economy`. Values are kept by
/// `TradeGood as usize`; `order` holds the keys in insertion order.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct GoodTonnes {
    vals: [f64; 22],
    present: u32,
    order: Vec<TradeGood>,
}

impl GoodTonnes {
    pub fn new() -> Self {
        Self::default()
    }

    /// `o[g]` (`None` = `undefined`).
    #[inline]
    pub fn get(&self, g: TradeGood) -> Option<f64> {
        if self.present & (1 << g as u32) != 0 {
            Some(self.vals[g as usize])
        } else {
            None
        }
    }

    /// `o[g] ?? 0`.
    #[inline]
    pub fn get_or0(&self, g: TradeGood) -> f64 {
        self.get(g).unwrap_or(0.0)
    }

    /// `o[g] = v` (a new key goes last).
    #[inline]
    pub fn set(&mut self, g: TradeGood, v: f64) {
        if self.present & (1 << g as u32) == 0 {
            self.present |= 1 << g as u32;
            self.order.push(g);
        }
        self.vals[g as usize] = v;
    }

    pub fn len(&self) -> usize {
        self.order.len()
    }

    pub fn is_empty(&self) -> bool {
        self.order.is_empty()
    }

    /// Entries in JS key order.
    pub fn iter(&self) -> impl Iterator<Item = (TradeGood, f64)> + '_ {
        self.order.iter().map(move |&g| (g, self.vals[g as usize]))
    }

    /// `{ ...o }` as a plain JS object.
    pub fn to_js_object(&self) -> JsObject<f64> {
        let mut o = JsObject::new();
        for (g, v) in self.iter() {
            o.insert(g.as_str(), v);
        }
        o
    }
}

/// `SettlementGoods`.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct SettlementGoods {
    pub production: GoodTonnes,
    pub demand: GoodTonnes,
    pub surplus_deficit: GoodTonnes,
}

/// `BASE_POPULATION_RANGE[tier]`.
pub fn base_population_range(tier: AdministrativeTier) -> [f64; 2] {
    match tier {
        AdministrativeTier::Capital => [22_000.0, 85_000.0],
        AdministrativeTier::Provincial => [8_000.0, 24_000.0],
        AdministrativeTier::Municipal => [2_200.0, 9_000.0],
        AdministrativeTier::None => [250.0, 2_100.0],
    }
}

pub const POPULATION_FOOD_WEIGHT: f64 = 0.7;

pub const POPULATION_SEED_WEIGHT: f64 = 0.3;

/// `FOOD_SCORE_WEIGHTS`.
pub const FOOD_SCORE_WEIGHTS_GRAIN: f64 = 0.75;
pub const FOOD_SCORE_WEIGHTS_MARITIME: f64 = 0.25;
pub const FOOD_SCORE_WEIGHTS_LIVESTOCK: f64 = 0.1;

/// `DEMAND_TONNES_PER_CAPITA`, indexed by `TradeGood as usize`.
pub const DEMAND_TONNES_PER_CAPITA: [f64; 22] = [
    0.25, 0.02, 0.03, 0.0004, 0.0004, 0.005, 0.15, 0.05, 0.01, 0.00012, 0.004, 0.0002, 0.003, 0.004, 0.006, 0.002, 0.01,
    0.0002, 0.0002, 0.00015, 0.0005, 0.0002,
];

/// `STAPLE_GOODS.has(g)`.
pub fn is_staple_good(g: TradeGood) -> bool {
    matches!(g, TradeGood::Grain | TradeGood::Fish | TradeGood::Salt | TradeGood::Timber)
}

pub const PROSPERITY_DEMAND_BASE: f64 = 0.5;

pub const DEFAULT_PROSPERITY: f64 = 0.5;

pub const HINTERLAND_LABOUR_CAP: f64 = 6_000.0;

/// `RAW_YIELD_TONNES_PER_WORKER`, indexed by `TradeGood as usize`.
pub const RAW_YIELD_TONNES_PER_WORKER: [f64; 22] = [
    0.6, 0.15, 0.08, 0.0016, 0.002, 0.05, 0.4, 0.15, 0.06, 0.0018, 0.02, 0.003, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0,
    0.0, 0.0,
];

pub const STONE_MINING_MULTIPLIER: f64 = 1.5;

pub const STONE_MIN_ELEVATION_M: f64 = 300.0;

pub const WOOL_LIVESTOCK_FRACTION: f64 = 0.3;

/// `SALT_BIOMES.has(b)`.
pub fn is_salt_biome(b: Biome) -> bool {
    matches!(b, Biome::Desert | Biome::MediterraneanScrub | Biome::Savanna)
}

/// `WOOL_BIOMES.has(b)`.
pub fn is_wool_biome(b: Biome) -> bool {
    matches!(b, Biome::TemperateGrassland | Biome::Tundra | Biome::Alpine)
}

/// `SPICE_BIOMES.has(b)`.
pub fn is_spice_biome(b: Biome) -> bool {
    matches!(b, Biome::TropicalRainforest | Biome::TropicalSeasonalForest)
}

/// `WOOL_PASTURE[biome] ?? 0`.
fn wool_pasture(b: Biome) -> f64 {
    match b {
        Biome::TemperateGrassland => 0.85,
        Biome::Tundra => 0.35,
        Biome::Alpine => 0.12,
        _ => 0.0,
    }
}

/// `FRUIT_ORCHARD_SCORE[biome] ?? 0`.
fn fruit_orchard_score(b: Biome) -> f64 {
    match b {
        Biome::MediterraneanScrub => 0.92,
        Biome::TemperateDeciduousForest => 0.62,
        Biome::TemperateRainforest => 0.46,
        Biome::TropicalSeasonalForest => 0.78,
        Biome::TropicalRainforest => 0.65,
        Biome::Savanna => 0.22,
        _ => 0.0,
    }
}

/// `DAIRY_PASTURE_SCORE[biome] ?? 0`.
fn dairy_pasture_score(b: Biome) -> f64 {
    match b {
        Biome::TemperateGrassland => 0.88,
        Biome::TemperateDeciduousForest => 0.56,
        Biome::TemperateRainforest => 0.62,
        Biome::MediterraneanScrub => 0.42,
        Biome::Savanna => 0.48,
        Biome::Alpine => 0.52,
        Biome::Wetland => 0.34,
        Biome::Tundra => 0.18,
        _ => 0.0,
    }
}

/// `WORKSHOP_SHARE[tier]`.
pub fn workshop_share(tier: AdministrativeTier) -> f64 {
    match tier {
        AdministrativeTier::None => 0.0,
        AdministrativeTier::Municipal => 0.1,
        AdministrativeTier::Provincial => 0.12,
        AdministrativeTier::Capital => 0.15,
    }
}

pub const TONNES_PER_WORKSHOP_WORKER: f64 = (1.5 * 10.0) / 7.0;

pub const INPUT_TONNES_PER_OUTPUT: f64 = 1.5;

/// `MANUFACTURED_GOODS`: `TRADE_GOODS` whose category is manufactured, in order.
pub fn manufactured_goods() -> impl Iterator<Item = TradeGood> {
    TRADE_GOODS.iter().copied().filter(|&g| TRADE_GOOD_SPECS[g as usize].category == TradeGoodCategory::Manufactured)
}

/// `MANUFACTURED_GOODS.length`.
pub const MANUFACTURED_GOODS_LEN: usize = 10;

/// `RAW_GOODS`: `TRADE_GOODS` whose category is raw, in order.
pub fn raw_goods() -> impl Iterator<Item = TradeGood> {
    TRADE_GOODS.iter().copied().filter(|&g| TRADE_GOOD_SPECS[g as usize].category == TradeGoodCategory::Raw)
}

/// `HinterlandScores`. `scores` is indexed by `TradeGood as usize`; only the raw goods are set, and
/// every reader reads `scores[g] ?? 0` for raw goods, so absent entries are 0.
#[derive(Clone, Debug)]
pub struct HinterlandScores {
    pub scores: [f64; 22],
    pub food: f64,
    pub olive_eligible: bool,
    pub wine_eligible: bool,
    pub cider_eligible: bool,
}

/// Per settlement, the 0..1 hinterland score of each raw good and the food score.
pub fn compute_hinterland_scores(state: &WorldState) -> FxHashMap<u32, HinterlandScores> {
    let mesh = &state.mesh;
    let cells = &state.cells;
    let land_comp = compute_dry_land_components(state);
    let profiles = compute_settlement_commodity_profiles(state, Some(&land_comp));
    let mut culture_style_by_id: FxHashMap<u32, ArchitecturalStyle> = FxHashMap::default();
    for c in &state.cultures {
        culture_style_by_id.insert(c.id, c.architectural_style);
    }
    let mut out = FxHashMap::default();

    for s in &state.settlements {
        let p = &profiles[&s.id];
        let (ring, _) = collect_settlement_hinterland(state, &land_comp, s.cell_id as usize);
        let n = fmg_js::max(1.0, ring.len() as f64);
        let mut high_share = 0.0;
        let mut salt_share = 0.0;
        let mut wool_acc = 0.0;
        let mut spice_share = 0.0;
        let mut fruit_acc = 0.0;
        let mut dairy_acc = 0.0;
        let mut gem_veins = 0.0;
        let mut med_cells = 0.0;
        let mut wine_cells = 0.0;
        let mut cider_cells = 0.0;
        let has_seismic = cells.seismic_hazard.len() == mesh.cell_count as usize;
        let style = culture_style_by_id.get(&s.culture_id).copied();
        for &c in ring.iter() {
            let c = c as usize;
            let biome = BIOMES[cells.biome_id[c] as usize];
            let elev = cells.elevation_meters[c] as f64;
            let temp = cells.temp_mean_c.get(c).map_or(12.0, |&v| v as f64);
            let precip = cells.precip_mm.get(c).map_or(700.0, |&v| v as f64);
            let seismic = if has_seismic { cells.seismic_hazard.get(c).map_or(0.0, |&v| v as f64) } else { 0.0 };
            if elev > STONE_MIN_ELEVATION_M {
                high_share += 1.0;
            }
            if (seismic >= 110.0 && elev >= 500.0) || elev >= 1150.0 {
                gem_veins += 1.0;
            } else if elev >= 600.0
                && (biome == Biome::TropicalRainforest
                    || biome == Biome::TropicalSeasonalForest
                    || biome == Biome::Savanna
                    || biome == Biome::Desert)
            {
                gem_veins += 0.55;
            }
            if is_salt_biome(biome) {
                let mut wet = false;
                let cs = mesh.cell_neighbor_offsets[c] as usize;
                let ce = mesh.cell_neighbor_offsets[c + 1] as usize;
                let mut k = cs;
                while k < ce && !wet {
                    let nb = mesh.cell_neighbor_ids[k] as usize;
                    wet = cells.waterbody_id[nb] == 0 || BIOMES[cells.biome_id[nb] as usize] == Biome::Lake;
                    k += 1;
                }
                if wet {
                    salt_share += 1.0;
                }
            }
            wool_acc += wool_pasture(biome);
            dairy_acc += dairy_pasture_score(biome);
            if biome == Biome::Desert && cells.runoff_flux.get(c).map_or(0.0, |&v| v as f64) >= 4.0 {
                fruit_acc += 0.55;
            } else {
                fruit_acc += fruit_orchard_score(biome);
            }
            if is_spice_biome(biome) {
                spice_share += 1.0;
            }
            if biome == Biome::MediterraneanScrub
                || (temp >= 14.5 && precip <= 920.0 && biome != Biome::Desert && biome != Biome::Tundra)
            {
                med_cells += 1.0;
            }
            if biome == Biome::MediterraneanScrub
                || (temp >= 10.5
                    && temp <= 24.5
                    && precip <= 1250.0
                    && biome != Biome::Desert
                    && biome != Biome::Tundra
                    && biome != Biome::Alpine
                    && biome != Biome::BorealForest)
            {
                wine_cells += 1.0;
            }
            if (3.5..=15.5).contains(&temp)
                && (biome == Biome::TemperateDeciduousForest
                    || biome == Biome::TemperateRainforest
                    || biome == Biome::BorealForest
                    || biome == Biome::TemperateGrassland)
            {
                cider_cells += 1.0;
            }
        }
        let ore_score = p.mining_score;
        let gem_seed_roll = create_prng(((s.city_seed ^ 0x51a7b9d3) as u32) as f64).next();
        let gems_score = if gem_veins > 0.0 && (gem_veins / n >= 0.12 || (ore_score >= 0.45 && gem_seed_roll < 0.35)) {
            fmg_js::min(1.0, (gem_veins / n) * 1.15 * (0.5 + 0.5 * gem_seed_roll))
        } else {
            0.0
        };
        let olive_eligible = med_cells > 0.0
            || ((style == Some(ArchitecturalStyle::GrecoRoman) || style == Some(ArchitecturalStyle::IslamicPersianate))
                && cells.temp_mean_c.get(s.cell_id as usize).map_or(12.0, |&v| v as f64) >= 11.5);
        let wine_eligible = olive_eligible || wine_cells >= fmg_js::max(1.0, (n * 0.2).floor());
        let cider_eligible = cider_cells >= fmg_js::max(1.0, (n * 0.25).floor());
        let mut scores = [0.0f64; 22];
        scores[TradeGood::Grain as usize] = p.grain_score;
        scores[TradeGood::Timber as usize] = p.timber_score;
        scores[TradeGood::Ore as usize] = ore_score;
        scores[TradeGood::Gems as usize] = gems_score;
        scores[TradeGood::Livestock as usize] = p.livestock_score;
        scores[TradeGood::Dairy as usize] = dairy_acc / n;
        scores[TradeGood::Fruit as usize] = fruit_acc / n;
        scores[TradeGood::Fish as usize] = p.maritime_score;
        scores[TradeGood::Stone as usize] = ore_score * STONE_MINING_MULTIPLIER * (high_share / n);
        scores[TradeGood::Salt as usize] = salt_share / n;
        scores[TradeGood::Wool as usize] = WOOL_LIVESTOCK_FRACTION * (wool_acc / n);
        scores[TradeGood::Spices as usize] = spice_share / n;
        let food = fmg_js::min(
            1.0,
            fmg_js::max(
                0.0,
                FOOD_SCORE_WEIGHTS_GRAIN * p.grain_score
                    + FOOD_SCORE_WEIGHTS_MARITIME * p.maritime_score
                    + FOOD_SCORE_WEIGHTS_LIVESTOCK * p.livestock_score,
            ),
        );
        out.insert(s.id, HinterlandScores { scores, food, olive_eligible, wine_eligible, cider_eligible });
    }
    out
}

/// Base population before any road exists. Pinned settlements keep theirs.
pub fn compute_base_populations(state: &WorldState, hinterland: &FxHashMap<u32, HinterlandScores>) -> FxHashMap<u32, f64> {
    let mut pop = FxHashMap::default();
    for s in &state.settlements {
        if s.pinned {
            pop.insert(s.id, s.population);
            continue;
        }
        let [lo, hi] = base_population_range(s.administrative_tier);
        let pos = fmg_js::min(
            1.0,
            POPULATION_FOOD_WEIGHT * hinterland[&s.id].food + POPULATION_SEED_WEIGHT * create_prng(s.city_seed as f64).next(),
        );
        pop.insert(s.id, fmg_js::round(lo + pos * (hi - lo)));
    }
    pop
}
