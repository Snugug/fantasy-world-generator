//! Implements `describe_rural_site_brewery_winery` for rural economy.

use super::describe_rural_site::DescribeRuralSiteArgs;
use super::resolve_mine_deposit::SiteDescriptor;
use crate::core::{ArchitecturalStyle, Biome, TradeGood};

/// Describes a brewery or winery site based on climate and style.
pub fn describe_rural_site_brewery_winery(args: &DescribeRuralSiteArgs) -> SiteDescriptor {
    let DescribeRuralSiteArgs { biome, roll, style, temp_c, .. } = *args;
    if style == ArchitecturalStyle::GrecoRoman || biome == Biome::MediterraneanScrub || (temp_c >= 11.0 && roll < 0.45) {
        return SiteDescriptor {
            specialty: "Estate Wine",
            technique: "Gravity-fed stone winepress and hillside cellars",
            goods: vec![TradeGood::Wine],
            suffixes: &["Winery", "Wine Cellars"],
        };
    }
    if style == ArchitecturalStyle::EastAsian {
        return SiteDescriptor {
            specialty: "Rice Sake",
            technique: "Timber kura koji-room and winter fermentation vats",
            goods: vec![TradeGood::Spirits],
            suffixes: &["Sake Brewery"],
        };
    }
    if style == ArchitecturalStyle::Andean {
        return SiteDescriptor {
            specialty: "Maize Chicha",
            technique: "Hearth-boiled courtyard fermentation jars",
            goods: vec![TradeGood::Spirits],
            suffixes: &["Chicha Brewery"],
        };
    }
    let is_cider = temp_c >= 4.0 && temp_c < 15.0 && roll < 0.45;
    if is_cider {
        return SiteDescriptor {
            specialty: "Pressed Cider",
            technique: "Stone apple-crushing mill, screw press, and oak casks",
            goods: vec![TradeGood::Cider],
            suffixes: &["Cider Mill", "Cider Press"],
        };
    }
    if style == ArchitecturalStyle::NorseScandinavian {
        return SiteDescriptor {
            specialty: "Honey Mead",
            technique: "Spring-fed fermentation vats and cool cellars",
            goods: vec![TradeGood::Spirits],
            suffixes: &["Meadery"],
        };
    }
    SiteDescriptor {
        specialty: "Malted Ale",
        technique: "Spring-fed malthouse, copper mash-tun, and cool cellars",
        goods: vec![TradeGood::Spirits],
        suffixes: &["Brewery"],
    }
}
