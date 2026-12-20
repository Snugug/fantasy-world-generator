//! Implements `describe_rural_site_pastoral_ranch` for rural economy.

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

/// Describes a pastoral ranch site based on biome, elevation, and style.
pub fn describe_rural_site_pastoral_ranch(args: &DescribeRuralSiteArgs) -> SiteDescriptor {
    let DescribeRuralSiteArgs { biome, elev, roll, style, .. } = *args;
    if biome == Biome::Tundra {
        return d(
            "Venison, Hides",
            "Subarctic seasonal lichen herding",
            TradeGood::Livestock,
            &["Reindeer Camp", "Reindeer Corrals", "Reindeer Herds"],
        );
    }
    if elev >= 750.0 || biome == Biome::Alpine {
        let is_alpaca = style == ArchitecturalStyle::Andean;
        return d(
            if is_alpaca { "Alpaca Wool" } else { "Wool, Mutton" },
            "Transhumance summer upland pastures",
            TradeGood::Wool,
            if is_alpaca { &["Alpaca Ranch", "Alpaca Pastures"] } else { &["Sheep Farm", "Sheep Pastures", "Wool Farm"] },
        );
    }
    if biome == Biome::Savanna
        || style == ArchitecturalStyle::EastSouthernAfrican
        || style == ArchitecturalStyle::WestAfrican
    {
        let is_african = style == ArchitecturalStyle::EastSouthernAfrican || style == ArchitecturalStyle::WestAfrican;
        return d(
            "Beef, Hides",
            "Enclosed savanna grazing range",
            TradeGood::Livestock,
            if is_african {
                &["Kraal", "Cattle Range", "Stockyards"]
            } else {
                &["Cattle Range", "Cattle Ranch", "Stockyards"]
            },
        );
    }
    if style == ArchitecturalStyle::Nomadic || biome == Biome::TemperateGrassland {
        return steppe_ranch(roll);
    }
    if roll < 0.52 {
        return d(
            "Milk, Cheese",
            "Enclosed meadow dairying and creamery",
            TradeGood::Dairy,
            &["Dairy Farm", "Creamery", "Dairy Pastures"],
        );
    }
    d("Wool, Mutton", "Enclosed upland sheep grazing", TradeGood::Wool, &["Sheep Farm", "Sheep Pastures", "Wool Farm"])
}

/// Open steppe: horse studs, wool flocks or range cattle.
fn steppe_ranch(roll: f64) -> SiteDescriptor {
    if roll < 0.36 {
        return d(
            "Horses",
            "Open-steppe horse breeding and grazing",
            TradeGood::Livestock,
            &["Stud Farm", "Horse Ranch", "Horse Pastures"],
        );
    }
    if roll < 0.68 {
        return d(
            "Wool, Mutton",
            "Extensive open-steppe wool flocks",
            TradeGood::Wool,
            &["Sheep Farm", "Sheep Pastures", "Wool Farm"],
        );
    }
    d(
        "Beef, Hides",
        "Open-range steppe cattle grazing",
        TradeGood::Livestock,
        &["Cattle Ranch", "Stockyards", "Cattle Pastures"],
    )
}
