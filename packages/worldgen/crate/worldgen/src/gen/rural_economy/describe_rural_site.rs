//! Port of packages/generator/src/rural-economy/describe-rural-site.ts.

use super::brewery_winery::describe_rural_site_brewery_winery;
use super::describe_rural_site_args::DescribeRuralSiteArgs;
use super::farmstead::describe_rural_site_farmstead;
use super::orchard_estate::describe_rural_site_orchard_estate;
use super::pastoral_ranch::describe_rural_site_pastoral_ranch;
use super::resolve_mine_deposit::{resolve_mine_deposit, SiteDescriptor};
use crate::core::{AgrarianRegime, ArchitecturalStyle, Biome, RuralSiteKind, TradeGood};

/// `describeRuralSite`.
#[allow(clippy::too_many_arguments)]
pub fn describe_rural_site(
    kind: RuralSiteKind,
    regime: AgrarianRegime,
    biome: Biome,
    style: ArchitecturalStyle,
    elev: f64,
    temp_c: f64,
    seismic: f64,
    on_coast: bool,
    has_tectonics: bool,
    roll: f64,
) -> SiteDescriptor {
    let args = DescribeRuralSiteArgs { kind, regime, biome, style, elev, temp_c, seismic, on_coast, has_tectonics, roll };
    match kind {
        RuralSiteKind::Farmstead => describe_rural_site_farmstead(&args),
        RuralSiteKind::OrchardEstate => describe_rural_site_orchard_estate(&args),
        RuralSiteKind::PastoralRanch => describe_rural_site_pastoral_ranch(&args),
        RuralSiteKind::Mine => describe_mine(&args),
        RuralSiteKind::Quarry => describe_quarry(&args),
        RuralSiteKind::Saltworks => describe_saltworks(&args),
        RuralSiteKind::LoggingCamp => describe_logging_camp(&args),
        RuralSiteKind::Watermill => describe_watermill(&args),
        RuralSiteKind::Windmill => describe_windmill(&args),
        RuralSiteKind::Smelter => describe_smelter(&args),
        RuralSiteKind::KilnWorks => describe_kiln_works(&args),
        RuralSiteKind::BreweryWinery => describe_rural_site_brewery_winery(&args),
        RuralSiteKind::TanneryDyeworks => describe_tannery_dyeworks(&args),
    }
}

/// Part of `describeRuralSite`: the case mine.
fn describe_mine(args: &DescribeRuralSiteArgs) -> SiteDescriptor {
    let DescribeRuralSiteArgs { style, biome, elev, temp_c, seismic, has_tectonics, on_coast, roll, .. } = *args;
    let dep = resolve_mine_deposit(style, biome, elev, temp_c, seismic, has_tectonics, on_coast, roll);
    SiteDescriptor {
        specialty: dep.specialty,
        technique: if dep.is_gem {
            if elev >= 900.0 {
                "Vein-following adit galleries and sorting tables"
            } else {
                "Alluvial and shaft gem workings with washing troughs"
            }
        } else if style == ArchitecturalStyle::SubterraneanHold {
            "Deep adit gallery and ore-stamping haulage"
        } else if elev >= 1000.0 {
            "Adit drift mine and gravity ore-washing"
        } else {
            "Timbered shaft mine and spoil heaps"
        },
        goods: dep.goods,
        suffixes: dep.suffixes,
    }
}

/// Part of `describeRuralSite`: the case quarry.
fn describe_quarry(args: &DescribeRuralSiteArgs) -> SiteDescriptor {
    let DescribeRuralSiteArgs { style, biome, elev, roll, .. } = *args;
    let stone = if elev >= 900.0 {
        if roll < 0.55 {
            "Granite"
        } else {
            "Roofing Slate"
        }
    } else if biome == Biome::MediterraneanScrub || style == ArchitecturalStyle::GrecoRoman {
        if roll < 0.55 {
            "Marble"
        } else {
            "Limestone"
        }
    } else {
        "Building Limestone"
    };
    let q_suffixes: &'static [&'static str] = match stone {
        "Marble" => &["Marble Quarry"],
        "Granite" => &["Granite Quarry"],
        "Roofing Slate" => &["Slate Quarry"],
        _ => &["Limestone Quarry", "Stone Quarry"],
    };
    SiteDescriptor {
        specialty: stone,
        technique: "Stepped bench quarrying and wedge splitting",
        goods: vec![TradeGood::Stone],
        suffixes: q_suffixes,
    }
}

/// Part of `describeRuralSite`: the case saltworks.
fn describe_saltworks(args: &DescribeRuralSiteArgs) -> SiteDescriptor {
    let DescribeRuralSiteArgs { on_coast, .. } = *args;
    SiteDescriptor {
        specialty: if on_coast { "Sea Salt" } else { "Brine Salt" },
        technique: if on_coast {
            "Tidal evaporation saltern pans"
        } else {
            "Saline-lake crystallizer pans and boiling house"
        },
        goods: vec![TradeGood::Salt],
        suffixes: if on_coast { &["Salt Pans", "Saltworks"] } else { &["Saltworks", "Brine Pans"] },
    }
}

/// Part of `describeRuralSite`: the case logging camp.
fn describe_logging_camp(args: &DescribeRuralSiteArgs) -> SiteDescriptor {
    let DescribeRuralSiteArgs { roll, .. } = *args;
    let is_charcoal = roll < 0.42;
    SiteDescriptor {
        specialty: if is_charcoal { "Charcoal" } else { "Structural Timber" },
        technique: if is_charcoal {
            "Coppiced woodland and earthen charcoal clamps"
        } else {
            "Selective felling, sawpits, and river rafting"
        },
        goods: vec![TradeGood::Timber],
        suffixes: if is_charcoal {
            &["Charcoal Woods", "Charcoal Works"]
        } else {
            &["Logging Camp", "Lumber Camp"]
        },
    }
}

/// Part of `describeRuralSite`: the case watermill.
fn describe_watermill(args: &DescribeRuralSiteArgs) -> SiteDescriptor {
    let DescribeRuralSiteArgs { biome, roll, .. } = *args;
    let is_wooded = super::resolve_mine_deposit::FOREST_BIOMES.contains(&biome);
    let is_arid_or_barren = matches!(biome, Biome::Desert | Biome::Tundra | Biome::Alpine | Biome::Ice);
    let fulling = roll < 0.24;
    let paper = !fulling && !is_arid_or_barren && roll < 0.48;
    let saw = !fulling && !paper && is_wooded && roll < 0.72;
    SiteDescriptor {
        specialty: if fulling {
            "Wool Cloth"
        } else if paper {
            "Fine Paper"
        } else if saw {
            "Sawn Lumber"
        } else {
            "Stone-Ground Flour"
        },
        technique: if fulling {
            "Millrace trip-hammers and tenter drying frames"
        } else if paper {
            "Water-driven rag-stamping hammers and drying lofts"
        } else if saw {
            "Water-driven reciprocating sawmill"
        } else {
            "Overshot millrace and buhrstone gristmill"
        },
        goods: vec![if fulling {
            TradeGood::Textiles
        } else if paper {
            TradeGood::Paper
        } else if saw {
            TradeGood::Timber
        } else {
            TradeGood::Grain
        }],
        suffixes: if fulling {
            &["Cloth Mill", "Wool Mill"]
        } else if paper {
            &["Paper Mill"]
        } else if saw {
            &["Sawmill", "Lumber Mill"]
        } else {
            &["Flour Mill", "Watermill"]
        },
    }
}

/// Part of `describeRuralSite`: the case windmill.
fn describe_windmill(args: &DescribeRuralSiteArgs) -> SiteDescriptor {
    let DescribeRuralSiteArgs { style, .. } = *args;
    SiteDescriptor {
        specialty: "Stone-Ground Flour",
        technique: if style == ArchitecturalStyle::IslamicPersianate {
            "Vertical-axis Persian panemone windmill"
        } else {
            "Ridge-sited post and tower grain windmill"
        },
        goods: vec![TradeGood::Grain],
        suffixes: &["Windmill", "Flour Windmill"],
    }
}

/// Part of `describeRuralSite`: the case smelter.
fn describe_smelter(args: &DescribeRuralSiteArgs) -> SiteDescriptor {
    let DescribeRuralSiteArgs { style, .. } = *args;
    SiteDescriptor {
        specialty: "Wrought Iron",
        technique: if style == ArchitecturalStyle::Andean {
            "Wind-draft huayrachina hill smelter"
        } else if style == ArchitecturalStyle::EastAsian {
            "Tatara clay-furnace ironworks"
        } else {
            "Charcoal-fired bloomery and trip-hammer forge"
        },
        goods: vec![TradeGood::Metalware],
        suffixes: &["Ironworks", "Smelter", "Foundry"],
    }
}

/// Part of `describeRuralSite`: the case kiln works.
fn describe_kiln_works(args: &DescribeRuralSiteArgs) -> SiteDescriptor {
    let DescribeRuralSiteArgs { style, roll, .. } = *args;
    let glass = roll < 0.22;
    let brick = !glass && roll < 0.62;
    SiteDescriptor {
        specialty: if glass {
            "Blown Glassware"
        } else if brick {
            "Fired Brick"
        } else {
            "Stoneware Pottery"
        },
        technique: if style == ArchitecturalStyle::EastAsian {
            "Hillside multi-chamber dragon kiln"
        } else if glass {
            "Wood-ash furnace and annealing lehr"
        } else {
            "Updraft clay-pit bottle kilns and drying sheds"
        },
        goods: vec![if glass { TradeGood::Glassware } else { TradeGood::Pottery }],
        suffixes: if glass {
            &["Glassworks"]
        } else if brick {
            &["Brickworks", "Brick Kilns"]
        } else {
            &["Pottery Kilns", "Potteries"]
        },
    }
}

/// Part of `describeRuralSite`: the case tannery / dyeworks.
fn describe_tannery_dyeworks(args: &DescribeRuralSiteArgs) -> SiteDescriptor {
    let DescribeRuralSiteArgs { roll, .. } = *args;
    let dye = roll < 0.35;
    SiteDescriptor {
        specialty: if dye { "Dyed Wool Cloth" } else { "Bark-Tanned Leather" },
        technique: if dye {
            "Downstream woad and madder dye vats with rinsing channel"
        } else {
            "Downstream lime-soaking pits, oak-bark vats, and drying lofts"
        },
        goods: vec![if dye { TradeGood::Textiles } else { TradeGood::Leatherwork }],
        suffixes: if dye { &["Dyeworks"] } else { &["Tannery"] },
    }
}
