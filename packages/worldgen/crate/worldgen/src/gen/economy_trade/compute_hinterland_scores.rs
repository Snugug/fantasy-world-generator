//! Compute hinterland scores (`GoodTonnes`, `SettlementGoods`, `compute_hinterland_scores`, `compute_base_populations`) for economy trade.

use crate::core::{create_prng, ArchitecturalStyle, Biome, TradeGood, WorldState, BIOMES};
use super::economy_tables::*;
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

#[derive(Default)]
struct HinterlandRingTallies {
    high_share: f64,
    salt_share: f64,
    wool_acc: f64,
    spice_share: f64,
    fruit_acc: f64,
    dairy_acc: f64,
    gem_veins: f64,
    med_cells: usize,
    wine_cells: usize,
    cider_cells: usize,
}

fn has_salt_water_neighbor(state: &WorldState, c: usize) -> bool {
    let mesh = &state.mesh;
    let cells = &state.cells;
    let cs = mesh.cell_neighbor_offsets[c] as usize;
    let ce = mesh.cell_neighbor_offsets[c + 1] as usize;
    for k in cs..ce {
        let nb = mesh.cell_neighbor_ids[k] as usize;
        if cells.waterbody_id[nb] == 0 || BIOMES[cells.biome_id[nb] as usize] == Biome::Lake {
            return true;
        }
    }
    false
}

fn tally_hinterland_ring(state: &WorldState, ring: &std::collections::BTreeSet<usize>, has_seismic: bool) -> HinterlandRingTallies {
    let cells = &state.cells;
    let mut t = HinterlandRingTallies::default();
    for &c in ring {
        let biome = BIOMES[cells.biome_id[c] as usize];
        let elev = cells.elevation_meters[c] as f64;
        let temp = cells.temp_mean_c.get(c).map_or(12.0, |&v| v as f64);
        let precip = cells.precip_mm.get(c).map_or(700.0, |&v| v as f64);
        let seismic = if has_seismic { cells.seismic_hazard.get(c).map_or(0.0, |&v| v as f64) } else { 0.0 };
        if elev > STONE_MIN_ELEVATION_M {
            t.high_share += 1.0;
        }
        if (seismic >= 110.0 && elev >= 500.0) || elev >= 1150.0 {
            t.gem_veins += 1.0;
        } else if elev >= 600.0
            && matches!(biome, Biome::TropicalRainforest | Biome::TropicalSeasonalForest | Biome::Savanna | Biome::Desert)
        {
            t.gem_veins += 0.55;
        }
        if is_salt_biome(biome) && has_salt_water_neighbor(state, c) {
            t.salt_share += 1.0;
        }
        t.wool_acc += wool_pasture(biome);
        t.dairy_acc += dairy_pasture_score(biome);
        if biome == Biome::Desert && cells.runoff_flux.get(c).map_or(0.0, |&v| v as f64) >= 4.0 {
            t.fruit_acc += 0.55;
        } else {
            t.fruit_acc += fruit_orchard_score(biome);
        }
        if is_spice_biome(biome) {
            t.spice_share += 1.0;
        }
        if biome == Biome::MediterraneanScrub
            || (temp >= 14.5 && precip <= 920.0 && biome != Biome::Desert && biome != Biome::Tundra)
        {
            t.med_cells += 1;
        }
        if biome == Biome::MediterraneanScrub
            || (temp >= 10.5
                && temp <= 24.5
                && precip <= 1250.0
                && !matches!(biome, Biome::Desert | Biome::Tundra | Biome::Alpine | Biome::BorealForest))
        {
            t.wine_cells += 1;
        }
        if (3.5..=15.5).contains(&temp)
            && matches!(
                biome,
                Biome::TemperateDeciduousForest | Biome::TemperateRainforest | Biome::BorealForest | Biome::TemperateGrassland
            )
        {
            t.cider_cells += 1;
        }
    }
    t
}

fn build_settlement_hinterland_scores(
    state: &WorldState,
    s: &crate::core::Settlement,
    p: &crate::gen::rail::SettlementCommodityProfile,
    t: &HinterlandRingTallies,
    n: f64,
    style: Option<ArchitecturalStyle>,
) -> HinterlandScores {
    let ore_score = p.mining_score;
    let gem_seed_roll = create_prng(s.city_seed ^ 0x51a7b9d3).next();
    let gems_score = if t.gem_veins > 0.0 && (t.gem_veins / n >= 0.12 || (ore_score >= 0.45 && gem_seed_roll < 0.35)) {
        f64::min(1.0, (t.gem_veins / n) * 1.15 * (0.5 + 0.5 * gem_seed_roll))
    } else {
        0.0
    };
    let olive_eligible = t.med_cells > 0
        || ((style == Some(ArchitecturalStyle::GrecoRoman) || style == Some(ArchitecturalStyle::IslamicPersianate))
            && state.cells.temp_mean_c.get(s.cell_id as usize).map_or(12.0, |&v| v as f64) >= 11.5);
    let wine_eligible = olive_eligible || (t.wine_cells as f64) >= f64::max(1.0, (n * 0.2).floor());
    let cider_eligible = (t.cider_cells as f64) >= f64::max(1.0, (n * 0.25).floor());
    let mut scores = [0.0f64; 22];
    scores[TradeGood::Grain as usize] = p.grain_score;
    scores[TradeGood::Timber as usize] = p.timber_score;
    scores[TradeGood::Ore as usize] = ore_score;
    scores[TradeGood::Gems as usize] = gems_score;
    scores[TradeGood::Livestock as usize] = p.livestock_score;
    scores[TradeGood::Dairy as usize] = t.dairy_acc / n;
    scores[TradeGood::Fruit as usize] = t.fruit_acc / n;
    scores[TradeGood::Fish as usize] = p.maritime_score;
    scores[TradeGood::Stone as usize] = ore_score * STONE_MINING_MULTIPLIER * (t.high_share / n);
    scores[TradeGood::Salt as usize] = t.salt_share / n;
    scores[TradeGood::Wool as usize] = WOOL_LIVESTOCK_FRACTION * (t.wool_acc / n);
    scores[TradeGood::Spices as usize] = t.spice_share / n;
    let food = f64::min(
        1.0,
        f64::max(
            0.0,
            FOOD_SCORE_WEIGHTS_GRAIN * p.grain_score
                + FOOD_SCORE_WEIGHTS_MARITIME * p.maritime_score
                + FOOD_SCORE_WEIGHTS_LIVESTOCK * p.livestock_score,
        ),
    );
    HinterlandScores { scores, food, olive_eligible, wine_eligible, cider_eligible }
}

/// Per settlement, the 0..1 hinterland score of each raw good and the food score.
pub fn compute_hinterland_scores(state: &WorldState) -> FxHashMap<u32, HinterlandScores> {
    let land_comp = compute_dry_land_components(state);
    let profiles = compute_settlement_commodity_profiles(state, Some(&land_comp));
    let mut culture_style_by_id: FxHashMap<u32, ArchitecturalStyle> = FxHashMap::default();
    for c in &state.cultures {
        culture_style_by_id.insert(c.id, c.architectural_style);
    }
    let has_seismic = state.cells.seismic_hazard.len() == state.mesh.cell_count as usize;
    let mut out = FxHashMap::default();

    for s in &state.settlements {
        let p = &profiles[&s.id];
        let (ring, _) = collect_settlement_hinterland(state, &land_comp, s.cell_id as usize);
        let n = f64::max(1.0, ring.len() as f64);
        let tallies = tally_hinterland_ring(state, &ring, has_seismic);
        let style = culture_style_by_id.get(&s.culture_id).copied();
        out.insert(s.id, build_settlement_hinterland_scores(state, s, p, &tallies, n, style));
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
        let pos = f64::min(
            1.0,
            POPULATION_FOOD_WEIGHT * hinterland[&s.id].food + POPULATION_SEED_WEIGHT * create_prng(s.city_seed).next(),
        );
        pop.insert(s.id, (lo + pos * (hi - lo)).round());
    }
    pop
}
