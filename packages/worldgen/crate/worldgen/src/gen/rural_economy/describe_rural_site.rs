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
        RuralSiteKind::Mine => {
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
        RuralSiteKind::Quarry => {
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
        RuralSiteKind::Saltworks => SiteDescriptor {
            specialty: if on_coast { "Sea Salt" } else { "Brine Salt" },
            technique: if on_coast {
                "Tidal evaporation saltern pans"
            } else {
                "Saline-lake crystallizer pans and boiling house"
            },
            goods: vec![TradeGood::Salt],
            suffixes: if on_coast { &["Salt Pans", "Saltworks"] } else { &["Saltworks", "Brine Pans"] },
        },
        RuralSiteKind::LoggingCamp => {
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
        RuralSiteKind::Watermill => {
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
        RuralSiteKind::Windmill => SiteDescriptor {
            specialty: "Stone-Ground Flour",
            technique: if style == ArchitecturalStyle::IslamicPersianate {
                "Vertical-axis Persian panemone windmill"
            } else {
                "Ridge-sited post and tower grain windmill"
            },
            goods: vec![TradeGood::Grain],
            suffixes: &["Windmill", "Flour Windmill"],
        },
        RuralSiteKind::Smelter => SiteDescriptor {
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
        },
        RuralSiteKind::KilnWorks => {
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
        RuralSiteKind::BreweryWinery => describe_rural_site_brewery_winery(&args),
        RuralSiteKind::TanneryDyeworks => {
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
    }
}
