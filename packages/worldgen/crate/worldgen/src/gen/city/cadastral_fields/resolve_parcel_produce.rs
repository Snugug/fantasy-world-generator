//! Each kind of ground has its own table of produce: `pick(roll, &[(below, produce), ...],
//! otherwise)` takes the first produce whose threshold the roll is below.

use super::bisect_convex_poly::{ParcelProduceContext, ParcelProduceInfo};
use super::parcel_produces::resolve_parcel_output_for_label;
use crate::core::{AgrarianRegime, ArchitecturalStyle as S, Biome as B, CityGroundKind, TradeGood as G};

fn info(label: &'static str, form: &'static str, fallback_good: Option<G>) -> ParcelProduceInfo {
    let (trade_good, produces) = resolve_parcel_output_for_label(label, fallback_good);
    ParcelProduceInfo {
        label,
        form,
        good: trade_good.or(fallback_good).unwrap_or(G::Grain),
        trade_good,
        produces,
        is_trellis: None,
    }
}

fn trellis(label: &'static str, form: &'static str, fallback_good: Option<G>) -> ParcelProduceInfo {
    let mut out = info(label, form, fallback_good);
    out.is_trellis = Some(true);
    out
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
            || ((10.5..=24.5).contains(&temp_c)
                && precip_mm <= 1250.0
                && biome != B::Desert
                && biome != B::Tundra
                && biome != B::Alpine
                && biome != B::BorealForest);
        Site { style, biome, temp_c, precip_mm, roll, is_med_or_olive_climate, is_wine_climate }
    }
}

/// The climate a parcel is farmed in: mean temperature and yearly precipitation.
#[derive(Clone, Copy)]
pub struct ParcelClimate {
    pub temp_c: f64,
    pub precip_mm: f64,
}

/// Resolves a historically, climatically, and culturally grounded single-crop, orchard,
/// vineyard, livestock, or market-garden label, parcel form, and primary `TradeGood`.
pub fn resolve_parcel_produce(
    kind: CityGroundKind,
    regime: AgrarianRegime,
    style: S,
    biome: B,
    climate: ParcelClimate,
    roll: f64,
    ctx: Option<&ParcelProduceContext>,
) -> ParcelProduceInfo {
    let ParcelClimate { temp_c, precip_mm } = climate;
    let site = Site::new(style, biome, temp_c, precip_mm, roll);
    match kind {
        CityGroundKind::Orchard => orchard_produce(&site),
        CityGroundKind::Pasture => pasture_produce(&site, ctx),
        CityGroundKind::Garden => garden_produce(&site),
        CityGroundKind::Paddy => paddy_produce(&site, regime),
        CityGroundKind::Terrace => terrace_produce(&site),
        CityGroundKind::QuarryPit => info("Stone Quarry", "Quarry", Some(G::Stone)),
        CityGroundKind::SaltPan => info("Salt Pans", "Saltworks", Some(G::Salt)),
        CityGroundKind::IndustrialYard => info("Craft Yard", "Industrial yard", Some(G::Metalware)),
        _ => field_produce(&site, regime),
    }
}

fn orchard_produce(s: &Site) -> ParcelProduceInfo {
    let (style, biome, roll) = (s.style, s.biome, s.roll);
    if biome == B::Desert {
        let date = info("Date Palm Grove", "Oasis orchard", Some(G::Fruit));
        let pomegranate = info("Pomegranate Grove", "Oasis orchard", Some(G::Fruit));
        return pick(roll, &[(0.56, date), (0.80, pomegranate)], info("Fig Orchard", "Oasis orchard", Some(G::Fruit)));
    }
    if biome == B::TropicalRainforest || biome == B::TropicalSeasonalForest {
        if style == S::Maya || style == S::CentralMexican {
            let cacao = info("Cacao Grove", "Shade grove", Some(G::Spices));
            return pick(roll, &[(0.50, cacao), (0.78, info("Avocado Orchard", "Orchard", Some(G::Fruit)))], info("Sapote Orchard", "Orchard", Some(G::Fruit)));
        }
        let options = [
            (0.34, info("Citrus Orchard", "Orchard", Some(G::Fruit))),
            (0.62, info("Mango Orchard", "Orchard", Some(G::Fruit))),
            (0.84, info("Pepper Grove", "Spice grove", Some(G::Spices))),
        ];
        return pick(roll, &options, info("Banana Grove", "Orchard", Some(G::Fruit)));
    }
    if style == S::EastAsian || style == S::SouthAsian || style == S::XianxiaCelestial {
        let options = [
            (0.34, trellis("Tea Plantation", "Tea terraces", Some(G::Spices))),
            (0.64, info("Mulberry Grove", "Silk grove", Some(G::RawSilk))),
            (0.84, info("Peach Orchard", "Orchard", Some(G::Fruit))),
        ];
        return pick(roll, &options, info("Persimmon Orchard", "Orchard", Some(G::Fruit)));
    }
    if s.is_med_or_olive_climate {
        let options = [
            (0.40, trellis("Wine Vineyard", "Vineyard", Some(G::Fruit))),
            (0.78, info("Olive Grove", "Olive orchard", Some(G::Fruit))),
            (0.90, info("Fig Orchard", "Orchard", Some(G::Fruit))),
        ];
        return pick(roll, &options, info("Almond Orchard", "Orchard", None));
    }
    let hops = trellis("Hop Yard", "Hop yard", None);
    if s.is_wine_climate {
        let options = [
            (0.34, trellis("Wine Vineyard", "Vineyard", Some(G::Fruit))),
            (0.60, info("Apple Orchard", "Orchard", Some(G::Fruit))),
            (0.76, info("Pear Orchard", "Orchard", Some(G::Fruit))),
            (0.88, info("Plum Orchard", "Orchard", Some(G::Fruit))),
        ];
        return pick(roll, &options, hops);
    }
    // Cool northern / boreal / high-latitude orchards (apple, sour-cherry, plum, hops)
    let options = [
        (0.38, info("Apple Orchard", "Orchard", Some(G::Fruit))),
        (0.64, info("Sour-Cherry Orchard", "Orchard", Some(G::Fruit))),
        (0.82, info("Plum Orchard", "Orchard", Some(G::Fruit))),
    ];
    pick(roll, &options, hops)
}

fn pasture_produce(s: &Site, ctx: Option<&ParcelProduceContext>) -> ParcelProduceInfo {
    let (style, biome, roll) = (s.style, s.biome, s.roll);
    if ctx.and_then(|c| c.is_draft_paddock).unwrap_or(false) {
        return pick(roll, &[(0.55, info("Oxen Paddock", "Draft paddock", Some(G::Livestock)))], info("Horse Paddock", "Draft paddock", Some(G::Livestock)));
    }
    if biome == B::Tundra {
        return info("Reindeer Range", "Pasture", Some(G::Livestock));
    }
    if style == S::Andean {
        return pick(roll, &[(0.55, info("Alpaca Pasture", "Highland pasture", Some(G::Wool)))], info("Llama Pasture", "Highland pasture", Some(G::Livestock)));
    }
    if biome == B::Alpine {
        let sheep = info("Mountain Sheep Pasture", "Upland pasture", Some(G::Wool));
        return pick(roll, &[(0.58, sheep)], info("Goat Pasture", "Upland pasture", Some(G::Dairy)));
    }
    if biome == B::Savanna || style == S::EastSouthernAfrican || style == S::WestAfrican {
        return pick(roll, &[(0.62, info("Cattle Range", "Grazing range", Some(G::Livestock)))], info("Goat Pasture", "Pasture", Some(G::Dairy)));
    }
    if biome == B::Desert {
        return pick(roll, &[(0.60, info("Camel Pasture", "Scrub pasture", Some(G::Livestock)))], info("Goat Pasture", "Scrub pasture", Some(G::Dairy)));
    }
    if style == S::Nomadic || biome == B::TemperateGrassland {
        let options = [(0.34, info("Horse Pasture", "Steppe pasture", Some(G::Livestock))), (0.68, info("Sheep Pasture", "Steppe pasture", Some(G::Wool)))];
        return pick(roll, &options, info("Cattle Pasture", "Steppe pasture", Some(G::Livestock)));
    }
    if ctx.and_then(|c| c.near_river).unwrap_or(false) {
        return pick(roll, &[(0.58, info("Dairy Pasture", "Water-meadow", Some(G::Dairy)))], info("Hay Meadow", "Water-meadow", None));
    }
    let options = [
        (0.40, info("Dairy Pasture", "Pasture", Some(G::Dairy))),
        (0.74, info("Sheep Pasture", "Pasture", Some(G::Wool))),
        (0.90, info("Cattle Pasture", "Pasture", Some(G::Livestock))),
    ];
    pick(roll, &options, info("Hay Meadow", "Meadow", None))
}

fn garden_produce(s: &Site) -> ParcelProduceInfo {
    let (style, biome, roll) = (s.style, s.biome, s.roll);
    let herbs = info("Herb Beds", "Herb garden", Some(G::Spices));
    if biome == B::TropicalRainforest || biome == B::TropicalSeasonalForest || style == S::Maya || style == S::CentralMexican {
        let options = [(0.45, info("Chili Plots", "Vegetable garden", Some(G::Spices))), (0.78, info("Squash Plots", "Vegetable garden", None))];
        return pick(roll, &options, herbs);
    }
    if style == S::EastAsian || style == S::SoutheastAsian {
        let options = [(0.45, info("Cabbage Beds", "Vegetable garden", None)), (0.78, info("Ginger Beds", "Herb garden", Some(G::Spices)))];
        return pick(roll, &options, info("Lotus Plots", "Garden plot", None));
    }
    let options = [
        (0.36, info("Vegetable Plots", "Vegetable garden", None)),
        (0.64, info("Cabbage Plots", "Vegetable garden", None)),
        (0.84, info("Root Crops", "Vegetable garden", None)),
    ];
    pick(roll, &options, herbs)
}

fn paddy_produce(s: &Site, regime: AgrarianRegime) -> ParcelProduceInfo {
    let roll = s.roll;
    if regime == AgrarianRegime::ChinampaBeds {
        let options = [(0.50, info("Maize", "Raised canal bed", Some(G::Grain))), (0.78, info("Amaranth", "Raised canal bed", Some(G::Grain)))];
        return pick(roll, &options, info("Squash", "Raised canal bed", None));
    }
    let options = [(0.62, info("Wet Rice", "Flooded paddy", Some(G::Grain))), (0.85, info("Glutinous Rice", "Flooded paddy", Some(G::Grain)))];
    pick(roll, &options, info("Taro", "Flooded paddy", None))
}

fn terrace_produce(s: &Site) -> ParcelProduceInfo {
    let (style, roll) = (s.style, s.roll);
    if style == S::Andean {
        let options = [(0.48, info("Potatoes", "Stone terrace", None)), (0.78, info("Quinoa", "Stone terrace", Some(G::Grain)))];
        return pick(roll, &options, info("Maize", "Stone terrace", Some(G::Grain)));
    }
    if style == S::EastAsian || style == S::SoutheastAsian || style == S::SouthAsian {
        let options = [
            (0.50, info("Terraced Rice", "Hillside terrace", Some(G::Grain))),
            (0.76, info("Millet", "Hillside terrace", Some(G::Grain))),
            (0.90, info("Tea", "Hillside terrace", Some(G::Spices))),
        ];
        return pick(roll, &options, info("Buckwheat", "Hillside terrace", Some(G::Grain)));
    }
    if s.is_med_or_olive_climate {
        let options = [
            (0.36, info("Durum Wheat", "Stone terrace", Some(G::Grain))),
            (0.64, trellis("Wine Vineyard", "Terraced vineyard", Some(G::Fruit))),
            (0.86, info("Olive Grove", "Olive terrace", Some(G::Fruit))),
        ];
        return pick(roll, &options, info("Barley", "Stone terrace", Some(G::Grain)));
    }
    let options = [
        (0.34, info("Rye", "Hillside terrace", Some(G::Grain))),
        (0.62, info("Oats", "Hillside terrace", Some(G::Grain))),
        (0.84, info("Barley", "Hillside terrace", Some(G::Grain))),
    ];
    pick(roll, &options, info("Fallow", "Hillside terrace", None))
}

/// Shifting cultivation: African millet and sorghum, Polynesian taro, else the Mesoamerican milpa.
fn milpa_produce(s: &Site, field_form: &'static str) -> ParcelProduceInfo {
    let (style, roll) = (s.style, s.roll);
    if style == S::WestAfrican || style == S::EastSouthernAfrican {
        let options = [(0.42, info("Millet", "Field clearing", Some(G::Grain))), (0.74, info("Sorghum", "Field clearing", Some(G::Grain)))];
        return pick(roll, &options, info("Yams", "Field clearing", None));
    }
    if style == S::Polynesian {
        return pick(roll, &[(0.55, info("Taro", "Garden clearing", None))], info("Sweet Potato", "Garden clearing", None));
    }
    // Mesoamerican Three Sisters milpa is historically genuine intercropping
    let options = [(0.62, info("Maize, Beans & Squash", field_form, Some(G::Grain))), (0.84, info("Cassava", field_form, None))];
    pick(roll, &options, info("Cotton", field_form, Some(G::Textiles)))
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
    let crop = |label: &'static str, good: Option<G>| info(label, field_form, good);
    let (style, roll) = (s.style, s.roll);
    if regime == AgrarianRegime::AgroforestryMilpa {
        return milpa_produce(s, field_form);
    }
    if regime == AgrarianRegime::IrrigatedBasin {
        let options = [(0.46, crop("Emmer Wheat", Some(G::Grain))), (0.74, crop("Barley", Some(G::Grain))), (0.88, crop("Sesame", None))];
        return pick(roll, &options, crop("Cotton", Some(G::Textiles)));
    }
    if s.is_med_or_olive_climate {
        let options = [(0.46, crop("Durum Wheat", Some(G::Grain))), (0.72, crop("Barley", Some(G::Grain))), (0.86, crop("Lentils", None))];
        return pick(roll, &options, crop("Fallow", None));
    }
    if style == S::EasternSlavic || style == S::NorseScandinavian || s.temp_c < 9.5 {
        let options = [
            (0.34, crop("Rye", Some(G::Grain))),
            (0.58, crop("Barley", Some(G::Grain))),
            (0.74, crop("Oats", Some(G::Grain))),
            (0.84, crop("Flax", Some(G::Textiles))),
            (0.92, crop("Buckwheat", Some(G::Grain))),
        ];
        return pick(roll, &options, crop("Fallow", None));
    }
    if s.precip_mm >= 1000.0 && roll > 0.78 && roll < 0.90 {
        return crop("Flax", Some(G::Textiles));
    }
    let options = [
        (0.34, crop("Winter Wheat", Some(G::Grain))),
        (0.56, crop("Barley", Some(G::Grain))),
        (0.70, crop("Oats", Some(G::Grain))),
        (0.80, crop("Field Peas", None)),
        (0.90, crop("Flax", Some(G::Textiles))),
    ];
    pick(roll, &options, crop("Fallow", None))
}
