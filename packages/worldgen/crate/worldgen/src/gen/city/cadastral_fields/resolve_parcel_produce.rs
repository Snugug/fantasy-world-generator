//! Port of packages/generator/src/city/cadastral-fields/resolve-parcel-produce.ts.

use super::bisect_convex_poly::{ParcelProduceContext, ParcelProduceInfo};
use crate::core::{AgrarianRegime, ArchitecturalStyle, Biome, CityGroundKind, TradeGood};

const fn info(label: &'static str, form: &'static str, good: TradeGood) -> ParcelProduceInfo {
    ParcelProduceInfo { label, form, good, is_trellis: None }
}

const fn trellis(label: &'static str, form: &'static str, good: TradeGood) -> ParcelProduceInfo {
    ParcelProduceInfo { label, form, good, is_trellis: Some(true) }
}

/// Resolves a historically, climatically, and culturally grounded single-crop, orchard,
/// vineyard, livestock, or market-garden label, parcel form, and primary `TradeGood`.
#[allow(clippy::too_many_arguments)]
pub fn resolve_parcel_produce(
    kind: CityGroundKind,
    regime: AgrarianRegime,
    style: ArchitecturalStyle,
    biome: Biome,
    temp_c: f64,
    precip_mm: f64,
    roll: f64,
    ctx: Option<&ParcelProduceContext>,
) -> ParcelProduceInfo {
    use ArchitecturalStyle as S;
    use Biome as B;
    use TradeGood as G;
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

    if kind == CityGroundKind::Orchard {
        if biome == B::Desert {
            if roll < 0.56 {
                return info("Date Palm Grove", "Oasis orchard", G::Fruit);
            }
            if roll < 0.80 {
                return info("Pomegranate Grove", "Oasis orchard", G::Fruit);
            }
            return info("Fig Orchard", "Oasis orchard", G::Fruit);
        }
        if biome == B::TropicalRainforest || biome == B::TropicalSeasonalForest {
            if style == S::Maya || style == S::CentralMexican {
                if roll < 0.50 {
                    return info("Cacao Grove", "Shade grove", G::Spices);
                }
                if roll < 0.78 {
                    return info("Avocado Orchard", "Orchard", G::Fruit);
                }
                return info("Sapote Orchard", "Orchard", G::Fruit);
            }
            if roll < 0.34 {
                return info("Citrus Orchard", "Orchard", G::Fruit);
            }
            if roll < 0.62 {
                return info("Mango Orchard", "Orchard", G::Fruit);
            }
            if roll < 0.84 {
                return info("Pepper Grove", "Spice grove", G::Spices);
            }
            return info("Banana Grove", "Orchard", G::Fruit);
        }
        if style == S::EastAsian || style == S::SouthAsian || style == S::XianxiaCelestial {
            if roll < 0.34 {
                return trellis("Tea Plantation", "Tea terraces", G::Spices);
            }
            if roll < 0.64 {
                return info("Mulberry Grove", "Silk grove", G::Textiles);
            }
            if roll < 0.84 {
                return info("Peach Orchard", "Orchard", G::Fruit);
            }
            return info("Persimmon Orchard", "Orchard", G::Fruit);
        }
        if is_med_or_olive_climate {
            if roll < 0.40 {
                return trellis("Wine Vineyard", "Vineyard", G::Wine);
            }
            if roll < 0.78 {
                return info("Olive Grove", "Olive orchard", G::OliveOil);
            }
            if roll < 0.90 {
                return info("Fig Orchard", "Orchard", G::Fruit);
            }
            return info("Almond Orchard", "Orchard", G::Fruit);
        }
        if is_wine_climate {
            if roll < 0.34 {
                return trellis("Wine Vineyard", "Vineyard", G::Wine);
            }
            if roll < 0.60 {
                return info("Apple Orchard", "Orchard", G::Cider);
            }
            if roll < 0.76 {
                return info("Pear Orchard", "Orchard", G::Cider);
            }
            if roll < 0.88 {
                return info("Plum Orchard", "Orchard", G::Fruit);
            }
            return trellis("Hop Yard", "Hop yard", G::Spirits);
        }
        // Cool northern / boreal / high-latitude orchards (apple, sour-cherry, plum, hops)
        if roll < 0.38 {
            return info("Apple Orchard", "Orchard", G::Cider);
        }
        if roll < 0.64 {
            return info("Sour-Cherry Orchard", "Orchard", G::Fruit);
        }
        if roll < 0.82 {
            return info("Plum Orchard", "Orchard", G::Fruit);
        }
        return trellis("Hop Yard", "Hop yard", G::Spirits);
    }

    if kind == CityGroundKind::Pasture {
        if ctx.and_then(|c| c.is_draft_paddock).unwrap_or(false) {
            return if roll < 0.55 {
                info("Oxen Paddock", "Draft paddock", G::Livestock)
            } else {
                info("Horse Paddock", "Draft paddock", G::Livestock)
            };
        }
        if biome == B::Tundra {
            return info("Reindeer Range", "Pasture", G::Livestock);
        }
        if biome == B::Alpine || style == S::Andean {
            if style == S::Andean {
                return if roll < 0.55 {
                    info("Alpaca Pasture", "Highland pasture", G::Wool)
                } else {
                    info("Llama Pasture", "Highland pasture", G::Livestock)
                };
            }
            return if roll < 0.58 {
                info("Mountain Sheep Pasture", "Upland pasture", G::Wool)
            } else {
                info("Goat Pasture", "Upland pasture", G::Dairy)
            };
        }
        if biome == B::Savanna || style == S::EastSouthernAfrican || style == S::WestAfrican {
            return if roll < 0.62 {
                info("Cattle Range", "Grazing range", G::Livestock)
            } else {
                info("Goat Pasture", "Pasture", G::Dairy)
            };
        }
        if biome == B::Desert {
            return if roll < 0.60 {
                info("Camel Pasture", "Scrub pasture", G::Livestock)
            } else {
                info("Goat Pasture", "Scrub pasture", G::Dairy)
            };
        }
        if style == S::Nomadic || biome == B::TemperateGrassland {
            if roll < 0.34 {
                return info("Horse Pasture", "Steppe pasture", G::Livestock);
            }
            if roll < 0.68 {
                return info("Sheep Pasture", "Steppe pasture", G::Wool);
            }
            return info("Cattle Pasture", "Steppe pasture", G::Livestock);
        }
        if ctx.and_then(|c| c.near_river).unwrap_or(false) {
            return if roll < 0.58 {
                info("Dairy Pasture", "Water-meadow", G::Dairy)
            } else {
                info("Hay Meadow", "Water-meadow", G::Livestock)
            };
        }
        if roll < 0.40 {
            return info("Dairy Pasture", "Pasture", G::Dairy);
        }
        if roll < 0.74 {
            return info("Sheep Pasture", "Pasture", G::Wool);
        }
        if roll < 0.90 {
            return info("Cattle Pasture", "Pasture", G::Livestock);
        }
        return info("Hay Meadow", "Meadow", G::Livestock);
    }

    if kind == CityGroundKind::Garden {
        if biome == B::TropicalRainforest
            || biome == B::TropicalSeasonalForest
            || style == S::Maya
            || style == S::CentralMexican
        {
            if roll < 0.45 {
                return info("Chili Plots", "Vegetable garden", G::Spices);
            }
            if roll < 0.78 {
                return info("Squash Plots", "Vegetable garden", G::Fruit);
            }
            return info("Herb Beds", "Herb garden", G::Spices);
        }
        if style == S::EastAsian || style == S::SoutheastAsian {
            if roll < 0.45 {
                return info("Cabbage Beds", "Vegetable garden", G::Grain);
            }
            if roll < 0.78 {
                return info("Ginger Beds", "Herb garden", G::Spices);
            }
            return info("Lotus Plots", "Garden plot", G::Spices);
        }
        if roll < 0.36 {
            return info("Vegetable Plots", "Vegetable garden", G::Grain);
        }
        if roll < 0.64 {
            return info("Cabbage Plots", "Vegetable garden", G::Grain);
        }
        if roll < 0.84 {
            return info("Root Crops", "Vegetable garden", G::Grain);
        }
        return info("Herb Beds", "Herb garden", G::Spices);
    }

    if kind == CityGroundKind::Paddy {
        if regime == AgrarianRegime::ChinampaBeds {
            if roll < 0.50 {
                return info("Maize", "Raised canal bed", G::Grain);
            }
            if roll < 0.78 {
                return info("Amaranth", "Raised canal bed", G::Grain);
            }
            return info("Squash", "Raised canal bed", G::Fruit);
        }
        if roll < 0.62 {
            return info("Wet Rice", "Flooded paddy", G::Grain);
        }
        if roll < 0.85 {
            return info("Glutinous Rice", "Flooded paddy", G::Grain);
        }
        return info("Taro", "Flooded paddy", G::Grain);
    }

    if kind == CityGroundKind::Terrace {
        if style == S::Andean {
            if roll < 0.48 {
                return info("Potatoes", "Stone terrace", G::Grain);
            }
            if roll < 0.78 {
                return info("Quinoa", "Stone terrace", G::Grain);
            }
            return info("Maize", "Stone terrace", G::Grain);
        }
        if style == S::EastAsian || style == S::SoutheastAsian || style == S::SouthAsian {
            if roll < 0.50 {
                return info("Terraced Rice", "Hillside terrace", G::Grain);
            }
            if roll < 0.76 {
                return info("Millet", "Hillside terrace", G::Grain);
            }
            if roll < 0.90 {
                return info("Tea", "Hillside terrace", G::Spices);
            }
            return info("Buckwheat", "Hillside terrace", G::Grain);
        }
        if is_med_or_olive_climate {
            if roll < 0.36 {
                return info("Durum Wheat", "Stone terrace", G::Grain);
            }
            if roll < 0.64 {
                return trellis("Wine Grapes", "Terraced vineyard", G::Wine);
            }
            if roll < 0.86 {
                return info("Olives", "Olive terrace", G::OliveOil);
            }
            return info("Barley", "Stone terrace", G::Grain);
        }
        if roll < 0.34 {
            return info("Rye", "Hillside terrace", G::Grain);
        }
        if roll < 0.62 {
            return info("Oats", "Hillside terrace", G::Grain);
        }
        if roll < 0.84 {
            return info("Barley", "Hillside terrace", G::Grain);
        }
        return info("Fallow", "Hillside terrace", G::Livestock);
    }

    if kind == CityGroundKind::QuarryPit {
        return info("Stone Quarry", "Quarry", G::Stone);
    }
    if kind == CityGroundKind::SaltPan {
        return info("Salt Pans", "Saltworks", G::Salt);
    }
    if kind == CityGroundKind::IndustrialYard {
        return info("Craft Yard", "Industrial yard", G::Metalware);
    }

    // Arable fields ('field')
    let field_form = match regime {
        AgrarianRegime::CenturiatedGrid => "Surveyed field",
        AgrarianRegime::BocagePaddocks => "Hedged field",
        AgrarianRegime::IrrigatedBasin => "Irrigated basin",
        AgrarianRegime::AgroforestryMilpa => "Forest clearing",
        _ => "Open-field strip",
    };

    if regime == AgrarianRegime::AgroforestryMilpa {
        if style == S::WestAfrican || style == S::EastSouthernAfrican {
            if roll < 0.42 {
                return info("Millet", "Field clearing", G::Grain);
            }
            if roll < 0.74 {
                return info("Sorghum", "Field clearing", G::Grain);
            }
            return info("Yams", "Field clearing", G::Grain);
        }
        if style == S::Polynesian {
            return if roll < 0.55 {
                info("Taro", "Garden clearing", G::Grain)
            } else {
                info("Sweet Potato", "Garden clearing", G::Grain)
            };
        }
        // Mesoamerican Three Sisters milpa is historically genuine intercropping
        if roll < 0.62 {
            return info("Maize, Beans & Squash", field_form, G::Grain);
        }
        if roll < 0.84 {
            return info("Cassava", field_form, G::Grain);
        }
        return info("Cotton", field_form, G::Textiles);
    }
    if regime == AgrarianRegime::IrrigatedBasin {
        if roll < 0.46 {
            return info("Emmer Wheat", field_form, G::Grain);
        }
        if roll < 0.74 {
            return info("Barley", field_form, G::Grain);
        }
        if roll < 0.88 {
            return info("Sesame", field_form, G::Spices);
        }
        return info("Cotton", field_form, G::Textiles);
    }
    if is_med_or_olive_climate {
        if roll < 0.46 {
            return info("Durum Wheat", field_form, G::Grain);
        }
        if roll < 0.72 {
            return info("Barley", field_form, G::Grain);
        }
        if roll < 0.86 {
            return info("Lentils", field_form, G::Grain);
        }
        return info("Fallow", field_form, G::Livestock);
    }
    if style == S::EasternSlavic || style == S::NorseScandinavian || temp_c < 9.5 {
        if roll < 0.34 {
            return info("Rye", field_form, G::Grain);
        }
        if roll < 0.58 {
            return info("Barley", field_form, G::Grain);
        }
        if roll < 0.74 {
            return info("Oats", field_form, G::Grain);
        }
        if roll < 0.84 {
            return info("Flax", field_form, G::Textiles);
        }
        if roll < 0.92 {
            return info("Buckwheat", field_form, G::Grain);
        }
        return info("Fallow", field_form, G::Livestock);
    }
    if precip_mm >= 1000.0 && roll > 0.78 && roll < 0.90 {
        return info("Flax", field_form, G::Textiles);
    }
    if roll < 0.34 {
        return info("Winter Wheat", field_form, G::Grain);
    }
    if roll < 0.56 {
        return info("Barley", field_form, G::Grain);
    }
    if roll < 0.70 {
        return info("Oats", field_form, G::Grain);
    }
    if roll < 0.80 {
        return info("Field Peas", field_form, G::Grain);
    }
    if roll < 0.90 {
        return info("Flax", field_form, G::Textiles);
    }
    info("Fallow", field_form, G::Livestock)
}
