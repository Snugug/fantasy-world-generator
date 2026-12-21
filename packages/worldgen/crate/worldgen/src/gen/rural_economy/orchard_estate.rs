//! Implements `describe_rural_site_orchard_estate` for rural economy.

use super::describe_rural_site::DescribeRuralSiteArgs;
use super::resolve_mine_deposit::SiteDescriptor;
use crate::core::{ArchitecturalStyle, Biome, TradeGood};

fn d(
    specialty: &'static str,
    technique: &'static str,
    good: TradeGood,
    suffixes: &'static [&'static str],
) -> SiteDescriptor {
    SiteDescriptor { specialty, technique, goods: vec![good], suffixes }
}

/// Describes an orchard or plantation estate based on biome, climate, and style.
pub fn describe_rural_site_orchard_estate(args: &DescribeRuralSiteArgs) -> SiteDescriptor {
    let DescribeRuralSiteArgs { biome, elev, roll, style, temp_c, .. } = *args;
    if biome == Biome::Desert {
        let is_date = roll < 0.62;
        return d(
            if is_date { "Dates" } else { "Pomegranates" },
            "Multi-tier shaded oasis grove",
            TradeGood::Fruit,
            if is_date { &["Palm Oasis", "Date Grove"] } else { &["Pomegranate Grove", "Oasis Gardens"] },
        );
    }
    if biome == Biome::TropicalRainforest || biome == Biome::TropicalSeasonalForest {
        if roll < 0.38 {
            return d("Black Pepper", "Understory tropical spice plantation", TradeGood::Spices, &["Spice Estate", "Pepper Groves"]);
        }
        if roll < 0.68 {
            return d("Cacao", "Shade-canopy cacao plantation", TradeGood::Spices, &["Cacao Estate", "Plantation"]);
        }
        return d("Citrus Fruit", "Irrigated tropical citrus orchard", TradeGood::Fruit, &["Citrus Groves", "Orchards"]);
    }
    if style == ArchitecturalStyle::EastAsian
        || style == ArchitecturalStyle::SouthAsian
        || style == ArchitecturalStyle::XianxiaCelestial
    {
        if elev >= 260.0 {
            let is_tea = roll < 0.65;
            return d(
                if is_tea { "Highland Tea" } else { "Mulberry Silk" },
                if is_tea { "Contoured hillside tea terraces" } else { "Terraced mulberry silk-grove" },
                if is_tea { TradeGood::Spices } else { TradeGood::Silk },
                if is_tea { &["Tea Terraces", "Tea Estate"] } else { &["Mulberry Grove", "Silk Estate"] },
            );
        }
        let is_silk = roll < 0.55;
        return d(
            if is_silk { "Mulberry Silk" } else { "Peaches & Plums" },
            if is_silk { "Irrigated lowland mulberry silk-grove" } else { "Walled courtyard fruit orchard" },
            if is_silk { TradeGood::Silk } else { TradeGood::Fruit },
            if is_silk { &["Mulberry Grove", "Silk Estate"] } else { &["Peach Orchards", "Fruit Groves"] },
        );
    }
    if biome == Biome::MediterraneanScrub
        || style == ArchitecturalStyle::GrecoRoman
        || style == ArchitecturalStyle::IslamicPersianate
    {
        let olive = roll < 0.52;
        return d(
            if olive { "Olive Oil" } else { "Wine Grapes" },
            if olive { "Dry-farmed terraced olive grove and press" } else { "Hillside stone-walled vineyard" },
            if olive { TradeGood::OliveOil } else { TradeGood::Wine },
            if olive { &["Olive Groves", "Olive Press"] } else { &["Vineyards", "Cellars"] },
        );
    }
    let wine = temp_c >= 10.5 && roll < 0.44;
    d(
        if wine { "Wine Grapes" } else { "Cider Apples" },
        if wine { "Trellised hillside vineyard" } else { "Traditional apple orchard and press" },
        if wine { TradeGood::Wine } else { TradeGood::Cider },
        if wine { &["Vineyards", "Cellars"] } else { &["Apple Orchards", "Cider Orchard"] },
    )
}
