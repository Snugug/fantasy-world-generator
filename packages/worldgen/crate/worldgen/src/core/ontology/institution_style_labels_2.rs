//! Port of packages/core/src/ontology/institution-style-labels-2.ts.

use super::compute_settlement_tech_level::{InstitutionKind, InstitutionScale};
use super::historical_architectural_styles::ArchitecturalStyle;
use super::institution_style_labels_1::INSTITUTION_STYLE_LABELS_1;
use super::resolve_style_default_wall_topology::sacred_labels;
use fmg_js::js_string_enum;

js_string_enum! {
    pub enum SettlementTerrainFeature {
        Bluffs = "bluffs",
        RiverCrossing = "river-crossing",
        Canals = "canals",
        Island = "island",
        Harbor = "harbor",
    }
}

/// `INSTITUTION_STYLE_LABELS_2`, in its key order.
pub const INSTITUTION_STYLE_LABELS_2: &[(InstitutionKind, &[(ArchitecturalStyle, &str)])] = &[
    (
        InstitutionKind::Mill,
        &[
            (ArchitecturalStyle::GrecoRoman, "Grain Mill"),
            (ArchitecturalStyle::MedievalEuropean, "Flour Mill"),
            (ArchitecturalStyle::NorseScandinavian, "Grain Mill"),
            (ArchitecturalStyle::EasternSlavic, "Flour Mill"),
            (ArchitecturalStyle::IslamicPersianate, "Grain Mill"),
            (ArchitecturalStyle::EgyptianMesopotamian, "Grain Mill"),
            (ArchitecturalStyle::SouthAsian, "Flour Mill"),
            (ArchitecturalStyle::SoutheastAsian, "Rice Mill"),
            (ArchitecturalStyle::EastAsian, "Grain Mill"),
            (ArchitecturalStyle::WestAfrican, "Grain Mill"),
            (ArchitecturalStyle::CentralMexican, "Maize Mill"),
            (ArchitecturalStyle::Andean, "Grain Mill"),
            (ArchitecturalStyle::HillsideBurrow, "Flour Mill"),
            (ArchitecturalStyle::SubterraneanHold, "Stamp Mill"),
            (ArchitecturalStyle::ClockworkAutomaton, "Geared Mill"),
        ],
    ),
    (
        InstitutionKind::Bakery,
        &[
            (ArchitecturalStyle::GrecoRoman, "Pistrinum Bakery"),
            (ArchitecturalStyle::MedievalEuropean, "Bakery"),
            (ArchitecturalStyle::NorseScandinavian, "Bakery"),
            (ArchitecturalStyle::EasternSlavic, "Pech Bakery"),
            (ArchitecturalStyle::IslamicPersianate, "Tannur Bakery"),
            (ArchitecturalStyle::EgyptianMesopotamian, "Bakery"),
            (ArchitecturalStyle::SouthAsian, "Tandoor Bakery"),
            (ArchitecturalStyle::EastAsian, "Bun Bakery"),
            (ArchitecturalStyle::WestAfrican, "Bakery"),
            (ArchitecturalStyle::CentralMexican, "Tortilla Bakery"),
            (ArchitecturalStyle::Puebloan, "Horno Bakery"),
            (ArchitecturalStyle::HillsideBurrow, "Shire Bakery"),
        ],
    ),
    (
        InstitutionKind::Brewery,
        &[
            (ArchitecturalStyle::GrecoRoman, "Winery"),
            (ArchitecturalStyle::MedievalEuropean, "Brewery"),
            (ArchitecturalStyle::NorseScandinavian, "Meadery"),
            (ArchitecturalStyle::EasternSlavic, "Kvass Brewery"),
            (ArchitecturalStyle::IslamicPersianate, "Coffee Roastery"),
            (ArchitecturalStyle::EgyptianMesopotamian, "Barley Brewery"),
            (ArchitecturalStyle::SouthAsian, "Brewery"),
            (ArchitecturalStyle::SoutheastAsian, "Rice-Wine Brewery"),
            (ArchitecturalStyle::EastAsian, "Sake Brewery"),
            (ArchitecturalStyle::Nomadic, "Koumiss Brewery"),
            (ArchitecturalStyle::WestAfrican, "Millet Brewery"),
            (ArchitecturalStyle::EastSouthernAfrican, "Sorghum Brewery"),
            (ArchitecturalStyle::CentralMexican, "Pulque Brewery"),
            (ArchitecturalStyle::Maya, "Balché Brewery"),
            (ArchitecturalStyle::Andean, "Chicha Brewery"),
            (ArchitecturalStyle::Polynesian, "Kava House"),
            (ArchitecturalStyle::HillsideBurrow, "Cider Press"),
            (ArchitecturalStyle::SubterraneanHold, "Ale Brewery"),
            (ArchitecturalStyle::LivingFlora, "Nectar Brewery"),
        ],
    ),
    (
        InstitutionKind::Smithy,
        &[
            (ArchitecturalStyle::GrecoRoman, "Blacksmith"),
            (ArchitecturalStyle::MedievalEuropean, "Blacksmith"),
            (ArchitecturalStyle::NorseScandinavian, "Blacksmith"),
            (ArchitecturalStyle::EasternSlavic, "Kuznitsa Blacksmith"),
            (ArchitecturalStyle::IslamicPersianate, "Steel Blacksmith"),
            (ArchitecturalStyle::SouthAsian, "Wootz Blacksmith"),
            (ArchitecturalStyle::EastAsian, "Tatara Foundry"),
            (ArchitecturalStyle::WestAfrican, "Iron Blacksmith"),
            (ArchitecturalStyle::EastSouthernAfrican, "Iron Blacksmith"),
            (ArchitecturalStyle::Andean, "Bronze Blacksmith"),
            (ArchitecturalStyle::SubterraneanHold, "Deep Forge"),
            (ArchitecturalStyle::ClockworkAutomaton, "Precision Foundry"),
        ],
    ),
    (
        InstitutionKind::Tannery,
        &[
            (ArchitecturalStyle::GrecoRoman, "Tannery"),
            (ArchitecturalStyle::MedievalEuropean, "Tannery"),
            (ArchitecturalStyle::NorseScandinavian, "Tannery"),
            (ArchitecturalStyle::EasternSlavic, "Kozhevenny Tannery"),
            (ArchitecturalStyle::IslamicPersianate, "Chouara Tannery"),
            (ArchitecturalStyle::EgyptianMesopotamian, "Tannery"),
            (ArchitecturalStyle::SouthAsian, "Tannery"),
            (ArchitecturalStyle::EastAsian, "Lacquer Workshop"),
            (ArchitecturalStyle::Nomadic, "Saddle Maker"),
            (ArchitecturalStyle::WestAfrican, "Tannery"),
            (ArchitecturalStyle::HillsideBurrow, "Tannery"),
        ],
    ),
    (
        InstitutionKind::Kiln,
        &[
            (ArchitecturalStyle::GrecoRoman, "Amphora Pottery"),
            (ArchitecturalStyle::MedievalEuropean, "Pottery Kilns"),
            (ArchitecturalStyle::NorseScandinavian, "Pottery Kilns"),
            (ArchitecturalStyle::EasternSlavic, "Goncharnaya Pottery"),
            (ArchitecturalStyle::IslamicPersianate, "Tile Kilns"),
            (ArchitecturalStyle::EgyptianMesopotamian, "Faience Pottery"),
            (ArchitecturalStyle::SouthAsian, "Terracotta Pottery"),
            (ArchitecturalStyle::SoutheastAsian, "Stoneware Pottery"),
            (ArchitecturalStyle::EastAsian, "Dragon Kiln Pottery"),
            (ArchitecturalStyle::WestAfrican, "Pottery Kilns"),
            (ArchitecturalStyle::Puebloan, "Pottery Kilns"),
            (ArchitecturalStyle::CentralMexican, "Ceramic Pottery"),
            (ArchitecturalStyle::Andean, "Ceramic Pottery"),
            (ArchitecturalStyle::SubterraneanHold, "Brick Kilns"),
            (ArchitecturalStyle::ClockworkAutomaton, "Ceramic Kilns"),
        ],
    ),
    (
        InstitutionKind::Distillery,
        &[
            (ArchitecturalStyle::GrecoRoman, "Cordial Distillery"),
            (ArchitecturalStyle::MedievalEuropean, "Distillery"),
            (ArchitecturalStyle::NorseScandinavian, "Aquavit Distillery"),
            (ArchitecturalStyle::EasternSlavic, "Vinokurnya Distillery"),
            (ArchitecturalStyle::IslamicPersianate, "Rosewater Distillery"),
            (ArchitecturalStyle::SouthAsian, "Arrack Distillery"),
            (ArchitecturalStyle::SoutheastAsian, "Rice-Spirit Distillery"),
            (ArchitecturalStyle::EastAsian, "Baijiu Distillery"),
            (ArchitecturalStyle::CentralMexican, "Agave Distillery"),
            (ArchitecturalStyle::Andean, "Pisco Distillery"),
            (ArchitecturalStyle::HillsideBurrow, "Brandy Distillery"),
            (ArchitecturalStyle::SubterraneanHold, "Distillery"),
        ],
    ),
    (
        InstitutionKind::Carpenter,
        &[
            (ArchitecturalStyle::GrecoRoman, "Carpenter"),
            (ArchitecturalStyle::MedievalEuropean, "Carpenter"),
            (ArchitecturalStyle::NorseScandinavian, "Carpenter"),
            (ArchitecturalStyle::EasternSlavic, "Plotnitskaya Carpenter"),
            (ArchitecturalStyle::IslamicPersianate, "Najjar Carpenter"),
            (ArchitecturalStyle::EgyptianMesopotamian, "Furniture Maker"),
            (ArchitecturalStyle::SouthAsian, "Woodcarver"),
            (ArchitecturalStyle::SoutheastAsian, "Teak Carpenter"),
            (ArchitecturalStyle::EastAsian, "Master Carpenter"),
            (ArchitecturalStyle::WestAfrican, "Woodcarver"),
            (ArchitecturalStyle::HillsideBurrow, "Furniture Maker"),
            (ArchitecturalStyle::SylvanCanopy, "Woodshaper"),
            (ArchitecturalStyle::ClockworkAutomaton, "Chassis Carpenter"),
        ],
    ),
    (
        InstitutionKind::Tailor,
        &[
            (ArchitecturalStyle::GrecoRoman, "Tailor"),
            (ArchitecturalStyle::MedievalEuropean, "Tailor"),
            (ArchitecturalStyle::NorseScandinavian, "Tailor"),
            (ArchitecturalStyle::EasternSlavic, "Portnoy Tailor"),
            (ArchitecturalStyle::IslamicPersianate, "Silk Tailor"),
            (ArchitecturalStyle::EgyptianMesopotamian, "Linen Tailor"),
            (ArchitecturalStyle::SouthAsian, "Weavers Tailor"),
            (ArchitecturalStyle::SoutheastAsian, "Silk Tailor"),
            (ArchitecturalStyle::EastAsian, "Brocade Tailor"),
            (ArchitecturalStyle::WestAfrican, "Cloth Tailor"),
            (ArchitecturalStyle::CentralMexican, "Cotton Tailor"),
            (ArchitecturalStyle::Andean, "Andean Tailor"),
            (ArchitecturalStyle::HillsideBurrow, "Woollen Tailor"),
        ],
    ),
    (
        InstitutionKind::Jeweler,
        &[
            (ArchitecturalStyle::GrecoRoman, "Jeweler"),
            (ArchitecturalStyle::MedievalEuropean, "Jeweler"),
            (ArchitecturalStyle::NorseScandinavian, "Silversmith Jeweler"),
            (ArchitecturalStyle::EasternSlavic, "Zolotar Jeweler"),
            (ArchitecturalStyle::IslamicPersianate, "Gem Jeweler"),
            (ArchitecturalStyle::EgyptianMesopotamian, "Goldsmith Jeweler"),
            (ArchitecturalStyle::SouthAsian, "Gem Jeweler"),
            (ArchitecturalStyle::SoutheastAsian, "Goldsmith Jeweler"),
            (ArchitecturalStyle::EastAsian, "Jade Jeweler"),
            (ArchitecturalStyle::WestAfrican, "Goldsmith Jeweler"),
            (ArchitecturalStyle::CentralMexican, "Lapidary Jeweler"),
            (ArchitecturalStyle::Andean, "Goldsmith Jeweler"),
            (ArchitecturalStyle::SubterraneanHold, "Master Jeweler"),
        ],
    ),
    (
        InstitutionKind::GeneralStore,
        &[
            (ArchitecturalStyle::GrecoRoman, "General Store"),
            (ArchitecturalStyle::MedievalEuropean, "General Store"),
            (ArchitecturalStyle::NorseScandinavian, "Trading Post"),
            (ArchitecturalStyle::EasternSlavic, "Lavka General Store"),
            (ArchitecturalStyle::IslamicPersianate, "Attar General Store"),
            (ArchitecturalStyle::EgyptianMesopotamian, "General Store"),
            (ArchitecturalStyle::SouthAsian, "Kirana General Store"),
            (ArchitecturalStyle::SoutheastAsian, "General Store"),
            (ArchitecturalStyle::EastAsian, "General Store"),
            (ArchitecturalStyle::WestAfrican, "General Store"),
            (ArchitecturalStyle::HillsideBurrow, "Village General Store"),
            (ArchitecturalStyle::ClockworkAutomaton, "Supply Store"),
        ],
    ),
    (
        InstitutionKind::Glassworks,
        &[
            (ArchitecturalStyle::GrecoRoman, "Glassworks"),
            (ArchitecturalStyle::MedievalEuropean, "Glassworks"),
            (ArchitecturalStyle::EasternSlavic, "Stekolnaya Glassworks"),
            (ArchitecturalStyle::IslamicPersianate, "Enamel Glassworks"),
            (ArchitecturalStyle::EgyptianMesopotamian, "Glassworks"),
            (ArchitecturalStyle::SouthAsian, "Glassworks"),
            (ArchitecturalStyle::EastAsian, "Liuli Glassworks"),
            (ArchitecturalStyle::SubterraneanHold, "Crystal Glassworks"),
            (ArchitecturalStyle::ClockworkAutomaton, "Lens Glassworks"),
        ],
    ),
    (
        InstitutionKind::Stonemason,
        &[
            (ArchitecturalStyle::GrecoRoman, "Marble Stonemason"),
            (ArchitecturalStyle::MedievalEuropean, "Stonemason"),
            (ArchitecturalStyle::EasternSlavic, "Kamenshchik Stonemason"),
            (ArchitecturalStyle::IslamicPersianate, "Stonecarver Stonemason"),
            (ArchitecturalStyle::EgyptianMesopotamian, "Stonemason"),
            (ArchitecturalStyle::SouthAsian, "Shilpi Stonemason"),
            (ArchitecturalStyle::EastAsian, "Stonecarver Stonemason"),
            (ArchitecturalStyle::Andean, "Ashlar Stonemason"),
            (ArchitecturalStyle::SubterraneanHold, "Master Stonemason"),
        ],
    ),
    (
        InstitutionKind::PaperMill,
        &[
            (ArchitecturalStyle::GrecoRoman, "Parchment Mill"),
            (ArchitecturalStyle::MedievalEuropean, "Paper Mill"),
            (ArchitecturalStyle::NorseScandinavian, "Paper Mill"),
            (ArchitecturalStyle::EasternSlavic, "Paper Mill"),
            (ArchitecturalStyle::IslamicPersianate, "Paper Mill"),
            (ArchitecturalStyle::EgyptianMesopotamian, "Papyrus Mill"),
            (ArchitecturalStyle::SouthAsian, "Paper Mill"),
            (ArchitecturalStyle::SoutheastAsian, "Paper Mill"),
            (ArchitecturalStyle::EastAsian, "Washi Paper Mill"),
            (ArchitecturalStyle::CentralMexican, "Amate Paper Mill"),
            (ArchitecturalStyle::HillsideBurrow, "Paper Mill"),
            (ArchitecturalStyle::ClockworkAutomaton, "Paper Mill"),
        ],
    ),
    (
        InstitutionKind::Manufactory,
        &[
            (ArchitecturalStyle::GrecoRoman, "Workshop Factory"),
            (ArchitecturalStyle::MedievalEuropean, "Factory"),
            (ArchitecturalStyle::NorseScandinavian, "Ironworks"),
            (ArchitecturalStyle::EasternSlavic, "Factory"),
            (ArchitecturalStyle::IslamicPersianate, "Craft Factory"),
            (ArchitecturalStyle::EastAsian, "Imperial Factory"),
            (ArchitecturalStyle::SubterraneanHold, "Deep Ironworks"),
            (ArchitecturalStyle::ClockworkAutomaton, "Clockwork Factory"),
        ],
    ),
    (
        InstitutionKind::Scriptorium,
        &[
            (ArchitecturalStyle::GrecoRoman, "Scribe Hall"),
            (ArchitecturalStyle::MedievalEuropean, "Printing House"),
            (ArchitecturalStyle::NorseScandinavian, "Scribe Hall"),
            (ArchitecturalStyle::EasternSlavic, "Printing House"),
            (ArchitecturalStyle::IslamicPersianate, "Bookmaker Hall"),
            (ArchitecturalStyle::EgyptianMesopotamian, "Scribe Hall"),
            (ArchitecturalStyle::SouthAsian, "Scribe Hall"),
            (ArchitecturalStyle::SoutheastAsian, "Scribe Hall"),
            (ArchitecturalStyle::EastAsian, "Printing House"),
            (ArchitecturalStyle::WestAfrican, "Scribe Hall"),
            (ArchitecturalStyle::CentralMexican, "Scribe Hall"),
            (ArchitecturalStyle::Maya, "Scribe Hall"),
            (ArchitecturalStyle::ClockworkAutomaton, "Printing House"),
        ],
    ),
];

/// `INSTITUTION_STYLE_LABELS[kind]?.[style]` (`{ ...LABELS_1, ...LABELS_2 }`: a kind in both takes
/// LABELS_2's table).
fn institution_style_label(kind: InstitutionKind, style: ArchitecturalStyle) -> Option<&'static str> {
    let find = |t: &'static [(InstitutionKind, &'static [(ArchitecturalStyle, &'static str)])]| {
        t.iter().find(|(k, _)| *k == kind).map(|(_, by)| *by)
    };
    let by_style = find(INSTITUTION_STYLE_LABELS_2).or_else(|| find(INSTITUTION_STYLE_LABELS_1))?;
    by_style.iter().find(|(s, _)| *s == style).map(|(_, l)| *l)
}

fn format_default_institution_kind(kind: InstitutionKind) -> String {
    match kind {
        InstitutionKind::Manufactory => return "Factory".to_string(),
        InstitutionKind::Scriptorium => return "Printing House".to_string(),
        _ => {}
    }
    kind.as_str()
        .split('-')
        .map(|part| {
            let mut c = part.chars();
            match c.next() {
                Some(f) => f.to_uppercase().collect::<String>() + c.as_str(),
                None => String::new(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// Resolves a canonical InstitutionKind to a culture- and scale-appropriate label.
/// `resolveInstitutionLabel(kind, style, scale = 'standard')`.
pub fn resolve_institution_label(kind: InstitutionKind, style: ArchitecturalStyle, scale: InstitutionScale) -> String {
    if kind == InstitutionKind::Shrine || kind == InstitutionKind::Temple {
        let triad = sacred_labels(style);
        if kind == InstitutionKind::Shrine {
            return (if scale == InstitutionScale::Minor { triad[0] } else { triad[1] }).to_string();
        }
        return (if scale == InstitutionScale::Major || scale == InstitutionScale::Monumental { triad[2] } else { triad[1] })
            .to_string();
    }
    if kind == InstitutionKind::RailStation && scale == InstitutionScale::Monumental {
        return "Central Station".to_string();
    }
    match institution_style_label(kind, style) {
        Some(l) => l.to_string(),
        None => format_default_institution_kind(kind),
    }
}
