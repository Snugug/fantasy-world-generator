//! Implements `describe_rural_site_farmstead` for rural economy.

use super::describe_rural_site::DescribeRuralSiteArgs;
use super::resolve_mine_deposit::SiteDescriptor;
use crate::core::{AgrarianRegime, ArchitecturalStyle, TradeGood};

fn grain(specialty: &'static str, technique: &'static str, suffixes: &'static [&'static str]) -> SiteDescriptor {
    SiteDescriptor { specialty, technique, goods: vec![TradeGood::Grain], suffixes }
}

/// Describes a farmstead site based on agrarian regime, climate, and style.
pub fn describe_rural_site_farmstead(args: &DescribeRuralSiteArgs) -> SiteDescriptor {
    let DescribeRuralSiteArgs { regime, roll, style, temp_c, .. } = *args;
    if regime == AgrarianRegime::RicePaddy {
        return grain("Wet Rice", "Bunded monsoon paddy basins", &["Paddies", "Rice Terraces", "Basin"]);
    }
    if regime == AgrarianRegime::ChinampaBeds {
        return grain("Maize", "Canal-laced raised chinampa beds", &["Chinampas", "Causeway", "Beds"]);
    }
    if regime == AgrarianRegime::HillsideTerrace {
        return terrace_farmstead(style, roll);
    }
    if regime == AgrarianRegime::IrrigatedBasin {
        return grain(
            if roll < 0.58 { "Emmer Wheat" } else { "Barley" },
            if style == ArchitecturalStyle::IslamicPersianate {
                "Qanat-fed irrigated basins"
            } else {
                "Floodplain canal basins"
            },
            &["Farm", "Basin Farm", "Estate"],
        );
    }
    if regime == AgrarianRegime::AgroforestryMilpa {
        return grain(
            if temp_c >= 20.0 {
                if roll < 0.55 { "Cassava" } else { "Yams" }
            } else {
                "Maize"
            },
            "Forest-garden milpa agroforestry",
            &["Farm", "Clearings"],
        );
    }
    if regime == AgrarianRegime::CenturiatedGrid {
        return grain(
            if roll < 0.62 { "Durum Wheat" } else { "Spelt" },
            "Surveyed centuriated estates",
            &["Villa", "Farm", "Estate"],
        );
    }
    if regime == AgrarianRegime::BocagePaddocks {
        return grain(if roll < 0.5 { "Oats" } else { "Rye" }, "Hedged bocage enclosures", &["Farm", "Farmstead"]);
    }
    open_field_farmstead(temp_c, roll)
}

/// Hillside terraces: Andean andenes grow potatoes or quinoa, others barley or rye.
fn terrace_farmstead(style: ArchitecturalStyle, roll: f64) -> SiteDescriptor {
    let andean = style == ArchitecturalStyle::Andean;
    grain(
        if andean {
            if roll < 0.55 { "Potatoes" } else { "Quinoa" }
        } else if roll < 0.55 {
            "Barley"
        } else {
            "Rye"
        },
        if andean { "Stone-revetted highland andenes" } else { "Contour hillside stone terraces" },
        &["Terraces", "Hill Farm"],
    )
}

/// Open-field strips: rye or barley where it is cold, wheat or barley elsewhere.
fn open_field_farmstead(temp_c: f64, roll: f64) -> SiteDescriptor {
    grain(
        if temp_c < 10.0 {
            if roll < 0.55 { "Rye" } else { "Barley" }
        } else if roll < 0.55 {
            "Wheat"
        } else {
            "Barley"
        },
        "Open-field ox-plough strips",
        &["Farm", "Farmstead"],
    )
}
