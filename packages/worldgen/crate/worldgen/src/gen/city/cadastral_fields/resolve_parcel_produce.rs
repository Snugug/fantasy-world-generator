//! Port of packages/generator/src/city/cadastral-fields/resolve-parcel-produce.ts.
//!
//! Each kind of ground has its own table of produce: `pick(roll, &[(below, produce), ...],
//! otherwise)` takes the first produce whose threshold the roll is below.

use super::bisect_convex_poly::{ParcelProduceContext, ParcelProduceInfo};
use crate::core::{AgrarianRegime, ArchitecturalStyle as S, Biome as B, CityGroundKind, TradeGood as G};

const fn info(label: &'static str, form: &'static str, good: G) -> ParcelProduceInfo {
    ParcelProduceInfo { label, form, good, is_trellis: None }
}

const fn trellis(label: &'static str, form: &'static str, good: G) -> ParcelProduceInfo {
    ParcelProduceInfo { label, form, good, is_trellis: Some(true) }
}

/// The first produce whose threshold `roll` is below, else `otherwise`.
fn pick(roll: f64, options: &[(f64, ParcelProduceInfo)], otherwise: ParcelProduceInfo) -> ParcelProduceInfo {
    options.iter().find(|(below, _)| roll < *below).map_or(otherwise, |o| o.1)
}

/// Where the parcel lies: its builders' style, biome, climate and the roll choosing among the
/// produce that fits.
struct Site {
    style: S,
    biome: B,
    temp_c: f64,
    precip_mm: f64,
    roll: f64,
    is_med_or_olive_climate: bool,
    is_wine_climate: bool,
}

impl Site {
    fn new(style: S, biome: B, temp_c: f64, precip_mm: f64, roll: f64) -> Self {
        let is_med_or_olive_climate = biome == B::MediterraneanScrub
            || ((style == S::GrecoRoman || style == S::IslamicPersianate) && temp_c >= 11.5)
            || (temp_c >= 14.5 && precip_mm <= 920.0 && biome != B::Desert && biome != B::Tundra);
        let is_wine_climate = is_med_or_olive_climate
            || (temp_c >= 10.5
                && temp_c <= 24.5
                && precip_mm <= 1250.0
                && biome != B::Desert
                && biome != B::Tundra
                && biome != B::Alpine
                && biome != B::BorealForest);
        Site { style, biome, temp_c, precip_mm, roll, is_med_or_olive_climate, is_wine_climate }
    }
}

/// Resolves a historically, climatically, and culturally grounded single-crop, orchard,
/// vineyard, livestock, or market-garden label, parcel form, and primary `TradeGood`.
#[allow(clippy::too_many_arguments)]
pub fn resolve_parcel_produce(
    kind: CityGroundKind,
    regime: AgrarianRegime,
    style: S,
    biome: B,
    temp_c: f64,
    precip_mm: f64,
    roll: f64,
    ctx: Option<&ParcelProduceContext>,
) -> ParcelProduceInfo {
    let site = Site::new(style, biome, temp_c, precip_mm, roll);
    match kind {
        CityGroundKind::Orchard => orchard_produce(&site),
        CityGroundKind::Pasture => pasture_produce(&site, ctx),
        CityGroundKind::Garden => garden_produce(&site),
        CityGroundKind::Paddy => paddy_produce(&site, regime),
        CityGroundKind::Terrace => terrace_produce(&site),
        CityGroundKind::QuarryPit => info("Stone Quarry", "Quarry", G::Stone),
        CityGroundKind::SaltPan => info("Salt Pans", "Saltworks", G::Salt),
        CityGroundKind::IndustrialYard => info("Craft Yard", "Industrial yard", G::Metalware),
        _ => field_produce(&site, regime),
    }
}

fn orchard_produce(s: &Site) -> ParcelProduceInfo {
    let (style, biome, roll) = (s.style, s.biome, s.roll);
    if biome == B::Desert {
        let date = info("Date Palm Grove", "Oasis orchard", G::Fruit);
        let pomegranate = info("Pomegranate Grove", "Oasis orchard", G::Fruit);
        return pick(roll, &[(0.56, date), (0.80, pomegranate)], info("Fig Orchard", "Oasis orchard", G::Fruit));
    }
    if biome == B::TropicalRainforest || biome == B::TropicalSeasonalForest {
        if style == S::Maya || style == S::CentralMexican {
            let cacao = info("Cacao Grove", "Shade grove", G::Spices);
            return pick(roll, &[(0.50, cacao), (0.78, info("Avocado Orchard", "Orchard", G::Fruit))], info("Sapote Orchard", "Orchard", G::Fruit));
        }
        let options = [
            (0.34, info("Citrus Orchard", "Orchard", G::Fruit)),
            (0.62, info("Mango Orchard", "Orchard", G::Fruit)),
            (0.84, info("Pepper Grove", "Spice grove", G::Spices)),
        ];
        return pick(roll, &options, info("Banana Grove", "Orchard", G::Fruit));
    }
    if style == S::EastAsian || style == S::SouthAsian || style == S::XianxiaCelestial {
        let options = [
            (0.34, trellis("Tea Plantation", "Tea terraces", G::Spices)),
            (0.64, info("Mulberry Grove", "Silk grove", G::Textiles)),
            (0.84, info("Peach Orchard", "Orchard", G::Fruit)),
        ];
        return pick(roll, &options, info("Persimmon Orchard", "Orchard", G::Fruit));
    }
    if s.is_med_or_olive_climate {
        let options = [
            (0.40, trellis("Wine Vineyard", "Vineyard", G::Wine)),
            (0.78, info("Olive Grove", "Olive orchard", G::OliveOil)),
            (0.90, info("Fig Orchard", "Orchard", G::Fruit)),
        ];
        return pick(roll, &options, info("Almond Orchard", "Orchard", G::Fruit));
    }
    let hops = trellis("Hop Yard", "Hop yard", G::Spirits);
    if s.is_wine_climate {
        let options = [
            (0.34, trellis("Wine Vineyard", "Vineyard", G::Wine)),
            (0.60, info("Apple Orchard", "Orchard", G::Cider)),
            (0.76, info("Pear Orchard", "Orchard", G::Cider)),
            (0.88, info("Plum Orchard", "Orchard", G::Fruit)),
        ];
        return pick(roll, &options, hops);
    }
    // Cool northern / boreal / high-latitude orchards (apple, sour-cherry, plum, hops)
    let options = [
        (0.38, info("Apple Orchard", "Orchard", G::Cider)),
        (0.64, info("Sour-Cherry Orchard", "Orchard", G::Fruit)),
        (0.82, info("Plum Orchard", "Orchard", G::Fruit)),
    ];
    pick(roll, &options, hops)
}

fn pasture_produce(s: &Site, ctx: Option<&ParcelProduceContext>) -> ParcelProduceInfo {
    let (style, biome, roll) = (s.style, s.biome, s.roll);
    if ctx.and_then(|c| c.is_draft_paddock).unwrap_or(false) {
        return pick(roll, &[(0.55, info("Oxen Paddock", "Draft paddock", G::Livestock))], info("Horse Paddock", "Draft paddock", G::Livestock));
    }
    if biome == B::Tundra {
        return info("Reindeer Range", "Pasture", G::Livestock);
    }
    if style == S::Andean {
        return pick(roll, &[(0.55, info("Alpaca Pasture", "Highland pasture", G::Wool))], info("Llama Pasture", "Highland pasture", G::Livestock));
    }
    if biome == B::Alpine {
        let sheep = info("Mountain Sheep Pasture", "Upland pasture", G::Wool);
        return pick(roll, &[(0.58, sheep)], info("Goat Pasture", "Upland pasture", G::Dairy));
    }
    if biome == B::Savanna || style == S::EastSouthernAfrican || style == S::WestAfrican {
        return pick(roll, &[(0.62, info("Cattle Range", "Grazing range", G::Livestock))], info("Goat Pasture", "Pasture", G::Dairy));
    }
    if biome == B::Desert {
        return pick(roll, &[(0.60, info("Camel Pasture", "Scrub pasture", G::Livestock))], info("Goat Pasture", "Scrub pasture", G::Dairy));
    }
    if style == S::Nomadic || biome == B::TemperateGrassland {
        let options = [(0.34, info("Horse Pasture", "Steppe pasture", G::Livestock)), (0.68, info("Sheep Pasture", "Steppe pasture", G::Wool))];
        return pick(roll, &options, info("Cattle Pasture", "Steppe pasture", G::Livestock));
    }
    if ctx.and_then(|c| c.near_river).unwrap_or(false) {
        return pick(roll, &[(0.58, info("Dairy Pasture", "Water-meadow", G::Dairy))], info("Hay Meadow", "Water-meadow", G::Livestock));
    }
    let options = [
        (0.40, info("Dairy Pasture", "Pasture", G::Dairy)),
        (0.74, info("Sheep Pasture", "Pasture", G::Wool)),
        (0.90, info("Cattle Pasture", "Pasture", G::Livestock)),
    ];
    pick(roll, &options, info("Hay Meadow", "Meadow", G::Livestock))
}

fn garden_produce(s: &Site) -> ParcelProduceInfo {
    let (style, biome, roll) = (s.style, s.biome, s.roll);
    let herbs = info("Herb Beds", "Herb garden", G::Spices);
    if biome == B::TropicalRainforest || biome == B::TropicalSeasonalForest || style == S::Maya || style == S::CentralMexican {
        let options = [(0.45, info("Chili Plots", "Vegetable garden", G::Spices)), (0.78, info("Squash Plots", "Vegetable garden", G::Fruit))];
        return pick(roll, &options, herbs);
    }
    if style == S::EastAsian || style == S::SoutheastAsian {
        let options = [(0.45, info("Cabbage Beds", "Vegetable garden", G::Grain)), (0.78, info("Ginger Beds", "Herb garden", G::Spices))];
        return pick(roll, &options, info("Lotus Plots", "Garden plot", G::Spices));
    }
    let options = [
        (0.36, info("Vegetable Plots", "Vegetable garden", G::Grain)),
        (0.64, info("Cabbage Plots", "Vegetable garden", G::Grain)),
        (0.84, info("Root Crops", "Vegetable garden", G::Grain)),
    ];
    pick(roll, &options, herbs)
}

fn paddy_produce(s: &Site, regime: AgrarianRegime) -> ParcelProduceInfo {
    let roll = s.roll;
    if regime == AgrarianRegime::ChinampaBeds {
        let options = [(0.50, info("Maize", "Raised canal bed", G::Grain)), (0.78, info("Amaranth", "Raised canal bed", G::Grain))];
        return pick(roll, &options, info("Squash", "Raised canal bed", G::Fruit));
    }
    let options = [(0.62, info("Wet Rice", "Flooded paddy", G::Grain)), (0.85, info("Glutinous Rice", "Flooded paddy", G::Grain))];
    pick(roll, &options, info("Taro", "Flooded paddy", G::Grain))
}

fn terrace_produce(s: &Site) -> ParcelProduceInfo {
    let (style, roll) = (s.style, s.roll);
    if style == S::Andean {
        let options = [(0.48, info("Potatoes", "Stone terrace", G::Grain)), (0.78, info("Quinoa", "Stone terrace", G::Grain))];
        return pick(roll, &options, info("Maize", "Stone terrace", G::Grain));
    }
    if style == S::EastAsian || style == S::SoutheastAsian || style == S::SouthAsian {
        let options = [
            (0.50, info("Terraced Rice", "Hillside terrace", G::Grain)),
            (0.76, info("Millet", "Hillside terrace", G::Grain)),
            (0.90, info("Tea", "Hillside terrace", G::Spices)),
        ];
        return pick(roll, &options, info("Buckwheat", "Hillside terrace", G::Grain));
    }
    if s.is_med_or_olive_climate {
        let options = [
            (0.36, info("Durum Wheat", "Stone terrace", G::Grain)),
            (0.64, trellis("Wine Grapes", "Terraced vineyard", G::Wine)),
            (0.86, info("Olives", "Olive terrace", G::OliveOil)),
        ];
        return pick(roll, &options, info("Barley", "Stone terrace", G::Grain));
    }
    let options = [
        (0.34, info("Rye", "Hillside terrace", G::Grain)),
        (0.62, info("Oats", "Hillside terrace", G::Grain)),
        (0.84, info("Barley", "Hillside terrace", G::Grain)),
    ];
    pick(roll, &options, info("Fallow", "Hillside terrace", G::Livestock))
}

/// Shifting cultivation: African millet and sorghum, Polynesian taro, else the Mesoamerican milpa.
fn milpa_produce(s: &Site, field_form: &'static str) -> ParcelProduceInfo {
    let (style, roll) = (s.style, s.roll);
    if style == S::WestAfrican || style == S::EastSouthernAfrican {
        let options = [(0.42, info("Millet", "Field clearing", G::Grain)), (0.74, info("Sorghum", "Field clearing", G::Grain))];
        return pick(roll, &options, info("Yams", "Field clearing", G::Grain));
    }
    if style == S::Polynesian {
        return pick(roll, &[(0.55, info("Taro", "Garden clearing", G::Grain))], info("Sweet Potato", "Garden clearing", G::Grain));
    }
    // Mesoamerican Three Sisters milpa is historically genuine intercropping
    let options = [(0.62, info("Maize, Beans & Squash", field_form, G::Grain)), (0.84, info("Cassava", field_form, G::Grain))];
    pick(roll, &options, info("Cotton", field_form, G::Textiles))
}

/// Arable fields ('field').
fn field_produce(s: &Site, regime: AgrarianRegime) -> ParcelProduceInfo {
    let field_form = match regime {
        AgrarianRegime::CenturiatedGrid => "Surveyed field",
        AgrarianRegime::BocagePaddocks => "Hedged field",
        AgrarianRegime::IrrigatedBasin => "Irrigated basin",
        AgrarianRegime::AgroforestryMilpa => "Forest clearing",
        _ => "Open-field strip",
    };
    let crop = |label: &'static str, good: G| info(label, field_form, good);
    let (style, roll) = (s.style, s.roll);
    if regime == AgrarianRegime::AgroforestryMilpa {
        return milpa_produce(s, field_form);
    }
    if regime == AgrarianRegime::IrrigatedBasin {
        let options = [(0.46, crop("Emmer Wheat", G::Grain)), (0.74, crop("Barley", G::Grain)), (0.88, crop("Sesame", G::Spices))];
        return pick(roll, &options, crop("Cotton", G::Textiles));
    }
    if s.is_med_or_olive_climate {
        let options = [(0.46, crop("Durum Wheat", G::Grain)), (0.72, crop("Barley", G::Grain)), (0.86, crop("Lentils", G::Grain))];
        return pick(roll, &options, crop("Fallow", G::Livestock));
    }
    if style == S::EasternSlavic || style == S::NorseScandinavian || s.temp_c < 9.5 {
        let options = [
            (0.34, crop("Rye", G::Grain)),
            (0.58, crop("Barley", G::Grain)),
            (0.74, crop("Oats", G::Grain)),
            (0.84, crop("Flax", G::Textiles)),
            (0.92, crop("Buckwheat", G::Grain)),
        ];
        return pick(roll, &options, crop("Fallow", G::Livestock));
    }
    if s.precip_mm >= 1000.0 && roll > 0.78 && roll < 0.90 {
        return crop("Flax", G::Textiles);
    }
    let options = [
        (0.34, crop("Winter Wheat", G::Grain)),
        (0.56, crop("Barley", G::Grain)),
        (0.70, crop("Oats", G::Grain)),
        (0.80, crop("Field Peas", G::Grain)),
        (0.90, crop("Flax", G::Textiles)),
    ];
    pick(roll, &options, crop("Fallow", G::Livestock))
}
