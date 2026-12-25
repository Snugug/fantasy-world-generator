//! Resolve mine deposit (`MineDepositInfo`, `SiteDescriptor`, `resolve_agrarian_regime`, `resolve_mine_deposit`) for rural economy.

use crate::core::{AgrarianRegime, ArchitecturalStyle, Biome, TradeGood};

/// `SALT_BIOMES`.
pub const SALT_BIOMES: &[Biome] = &[Biome::Desert, Biome::MediterraneanScrub, Biome::Savanna];

/// `FOREST_BIOMES`.
pub const FOREST_BIOMES: &[Biome] = &[
    Biome::BorealForest,
    Biome::TemperateRainforest,
    Biome::TemperateDeciduousForest,
    Biome::TropicalSeasonalForest,
    Biome::TropicalRainforest,
];

/// Minimum mean annual temperature (°C) for river-irrigated flooded wet-rice paddies.
pub const RICE_PADDY_RIVER_MIN_TEMP_C: f64 = 14.0;

/// Minimum mean annual temperature (°C) for rain-fed monsoon flooded wet-rice paddies.
pub const RICE_PADDY_MONSOON_MIN_TEMP_C: f64 = 16.0;

/// Minimum annual precipitation (mm) for rain-fed monsoon flooded wet-rice paddies without a river.
pub const RICE_PADDY_MONSOON_MIN_PRECIP_MM: f64 = 1350.0;

/// `resolveAgrarianRegime`.
pub fn resolve_agrarian_regime(
    style: ArchitecturalStyle,
    biome: Biome,
    temp_c: f64,
    precip_mm: f64,
    has_drawn_river: bool,
    slope_grade: f64,
) -> AgrarianRegime {
    use ArchitecturalStyle as S;
    let is_wet_rice_culture = matches!(style, S::EastAsian | S::SoutheastAsian | S::SouthAsian | S::NagaAmphibious);
    let wet_rice_ok = is_wet_rice_culture
        && !matches!(biome, Biome::Desert | Biome::Tundra | Biome::Alpine | Biome::Ice)
        && ((has_drawn_river && temp_c >= RICE_PADDY_RIVER_MIN_TEMP_C)
            || (precip_mm >= RICE_PADDY_MONSOON_MIN_PRECIP_MM && temp_c >= RICE_PADDY_MONSOON_MIN_TEMP_C));
    if wet_rice_ok {
        return if slope_grade >= 0.04 { AgrarianRegime::HillsideTerrace } else { AgrarianRegime::RicePaddy };
    }
    if !is_wet_rice_culture
        && temp_c >= 10.0
        && ((style == S::CentralMexican && (biome == Biome::Wetland || has_drawn_river))
            || (biome == Biome::Wetland && has_drawn_river))
    {
        return AgrarianRegime::ChinampaBeds;
    }
    if matches!(style, S::Andean | S::Puebloan | S::XianxiaCelestial | S::SubterraneanHold) || slope_grade >= 0.036 {
        return AgrarianRegime::HillsideTerrace;
    }
    if matches!(style, S::EgyptianMesopotamian | S::IslamicPersianate) || (biome == Biome::Desert && has_drawn_river) {
        return AgrarianRegime::IrrigatedBasin;
    }
    if style == S::Nomadic || biome == Biome::Tundra {
        return AgrarianRegime::PastoralSteppe;
    }
    if matches!(style, S::Maya | S::WestAfrican | S::Mississippian | S::Polynesian | S::SylvanCanopy | S::LivingFlora) {
        return AgrarianRegime::AgroforestryMilpa;
    }
    if matches!(style, S::GrecoRoman | S::EastAsian | S::ClockworkAutomaton) {
        return AgrarianRegime::CenturiatedGrid;
    }
    if style == S::HillsideBurrow || biome == Biome::TemperateRainforest {
        return AgrarianRegime::BocagePaddocks;
    }
    AgrarianRegime::OpenFieldStrips
}

/// `MineDepositInfo`.
#[derive(Clone, Debug)]
pub struct MineDepositInfo {
    pub specialty: &'static str,
    pub mine_title: &'static str,
    pub goods: Vec<TradeGood>,
    pub is_gem: bool,
    pub suffixes: &'static [&'static str],
}

fn gem(specialty: &'static str, mine_title: &'static str, suffixes: &'static [&'static str]) -> MineDepositInfo {
    MineDepositInfo { specialty, mine_title, goods: vec![TradeGood::Gems], is_gem: true, suffixes }
}

fn obsidian() -> MineDepositInfo {
    MineDepositInfo {
        specialty: "Obsidian",
        mine_title: "Obsidian Mine",
        goods: vec![TradeGood::Gems, TradeGood::Stone],
        is_gem: true,
        suffixes: &["Obsidian Mine", "Obsidian Pits"],
    }
}

fn ore(specialty: &'static str, mine_title: &'static str, suffixes: &'static [&'static str]) -> MineDepositInfo {
    MineDepositInfo { specialty, mine_title, goods: vec![TradeGood::Ore], is_gem: false, suffixes }
}

fn diamond() -> MineDepositInfo {
    gem("Diamond", "Diamond Mine", &["Diamond Mine", "Diamond Pipe"])
}
fn ruby() -> MineDepositInfo {
    gem("Ruby", "Ruby Mine", &["Ruby Mine", "Ruby Pits"])
}
fn sapphire() -> MineDepositInfo {
    gem("Sapphire", "Sapphire Mine", &["Sapphire Mine", "Sapphire Pits"])
}
fn emerald() -> MineDepositInfo {
    gem("Emerald", "Emerald Mine", &["Emerald Mine", "Emerald Pits"])
}
fn turquoise() -> MineDepositInfo {
    gem("Turquoise", "Turquoise Mine", &["Turquoise Mine", "Turquoise Pits"])
}
fn lapis() -> MineDepositInfo {
    gem("Lapis Lazuli", "Lapis Lazuli Mine", &["Lapis Mine", "Lapis Pits"])
}
fn opal() -> MineDepositInfo {
    gem("Opal", "Opal Mine", &["Opal Mine", "Opal Pits"])
}
fn topaz() -> MineDepositInfo {
    gem("Topaz", "Topaz Mine", &["Topaz Mine", "Topaz Pits"])
}
fn malachite() -> MineDepositInfo {
    gem("Malachite", "Malachite Mine", &["Malachite Mine", "Malachite Pits"])
}

/// The ground a rural site stands on: its height, temperature and seismicity, whether the world
/// has tectonics, and whether the site is on the coast.
#[derive(Clone, Copy)]
pub struct SiteGround {
    pub elev: f64,
    pub temp_c: f64,
    pub seismic: f64,
    pub has_tectonics: bool,
    pub on_coast: bool,
}

/// `resolveMineDeposit`.
pub fn resolve_mine_deposit(style: ArchitecturalStyle, biome: Biome, ground: SiteGround, roll: f64) -> MineDepositInfo {
    let SiteGround { elev, temp_c, seismic, has_tectonics, on_coast } = ground;
    let gem_threshold = if seismic >= 95.0 || elev >= 1100.0 {
        0.46
    } else if has_tectonics {
        0.40
    } else {
        0.32
    };
    if roll < gem_threshold {
        let g = roll / f64::max(0.01, gem_threshold);
        return gem_deposit(style, biome, temp_c, seismic, on_coast, g);
    }

    let m = (roll - gem_threshold) / f64::max(0.01, 1.0 - gem_threshold);
    ore_deposit(elev, seismic, has_tectonics, m)
}

/// The gem a mine works, by the gem roll `g` in [0, 1) and the region's culture and biome.
fn gem_deposit(style: ArchitecturalStyle, biome: Biome, temp_c: f64, seismic: f64, on_coast: bool, g: f64) -> MineDepositInfo {
    use ArchitecturalStyle as S;
    if (style == S::NorseScandinavian || style == S::EasternSlavic || biome == Biome::BorealForest)
        && (on_coast || temp_c < 9.5)
        && g < 0.22
    {
        return if g < 0.14 {
            gem("Amber", "Amber Mine", &["Amber Pits", "Amber Mine"])
        } else {
            gem("Malachite", "Malachite Mine", &["Malachite Mine", "Malachite Pits"])
        };
    }
    if biome == Biome::Desert || style == S::Puebloan || style == S::IslamicPersianate {
        return desert_gem(g);
    }
    if style == S::EastAsian || style == S::SoutheastAsian || style == S::Maya || style == S::CentralMexican {
        return east_asian_or_mesoamerican_gem(style, seismic, g);
    }
    if biome == Biome::TropicalRainforest
        || biome == Biome::TropicalSeasonalForest
        || biome == Biome::Savanna
        || style == S::SouthAsian
        || style == S::WestAfrican
        || style == S::EastSouthernAfrican
    {
        return tropical_gem(g);
    }
    common_gem(seismic, g)
}

/// Gems of deserts and the Puebloan and Persianate worlds.
fn desert_gem(g: f64) -> MineDepositInfo {
    if g < 0.24 {
        return turquoise();
    }
    if g < 0.46 {
        return lapis();
    }
    if g < 0.64 {
        return gem("Carnelian", "Carnelian Mine", &["Carnelian Mine", "Carnelian Pits"]);
    }
    if g < 0.80 {
        return gem("Peridot", "Peridot Mine", &["Peridot Mine", "Peridot Pits"]);
    }
    if g < 0.90 {
        return gem("Onyx", "Onyx Mine", &["Onyx Mine", "Onyx Pits"]);
    }
    diamond()
}

/// Gems of East and Southeast Asia and Mesoamerica.
fn east_asian_or_mesoamerican_gem(style: ArchitecturalStyle, seismic: f64, g: f64) -> MineDepositInfo {
    use ArchitecturalStyle as S;
    if g < 0.28 {
        return gem("Jade", "Jade Mine", &["Jade Mine", "Jade Quarry"]);
    }
    if g < 0.44 && (seismic >= 80.0 || style == S::Maya || style == S::CentralMexican) {
        return obsidian();
    }
    if g < 0.56 {
        return diamond();
    }
    if g < 0.68 {
        return ruby();
    }
    if g < 0.80 {
        return sapphire();
    }
    if g < 0.90 {
        return gem("Tourmaline", "Tourmaline Mine", &["Tourmaline Mine", "Tourmaline Pits"]);
    }
    emerald()
}

/// Gems of the tropics, South Asia and sub-Saharan Africa.
fn tropical_gem(g: f64) -> MineDepositInfo {
    if g < 0.24 {
        return diamond();
    }
    if g < 0.42 {
        return ruby();
    }
    if g < 0.60 {
        return sapphire();
    }
    if g < 0.74 {
        return emerald();
    }
    if g < 0.84 {
        return gem("Moonstone", "Moonstone Mine", &["Moonstone Mine", "Moonstone Pits"]);
    }
    if g < 0.92 {
        return opal();
    }
    topaz()
}

/// Gems found anywhere else.
fn common_gem(seismic: f64, g: f64) -> MineDepositInfo {
    if g < 0.14 {
        return diamond();
    }
    if g < 0.26 {
        return sapphire();
    }
    if g < 0.36 {
        return ruby();
    }
    if g < 0.46 {
        return turquoise();
    }
    if g < 0.56 {
        return emerald();
    }
    if g < 0.64 {
        return opal();
    }
    if g < 0.72 {
        return gem("Jade", "Jade Mine", &["Jade Mine", "Jade Pits"]);
    }
    if g < 0.78 {
        return topaz();
    }
    if g < 0.84 {
        return gem("Aquamarine", "Aquamarine Mine", &["Aquamarine Mine", "Aquamarine Pits"]);
    }
    if g < 0.89 {
        return gem("Amethyst", "Amethyst Mine", &["Amethyst Mine", "Amethyst Pits"]);
    }
    if g < 0.93 {
        return gem("Garnet", "Garnet Mine", &["Garnet Mine", "Garnet Pits"]);
    }
    if g < 0.97 {
        return malachite();
    }
    if seismic >= 90.0 { obsidian() } else { lapis() }
}

/// The ore a mine works, by the ore roll `m` in [0, 1).
fn ore_deposit(elev: f64, seismic: f64, has_tectonics: bool, m: f64) -> MineDepositInfo {
    if ((has_tectonics || elev >= 850.0) && m < 0.19) || m < 0.09 {
        return ore("Gold Ore", "Gold Mine", &["Gold Mine", "Gold Lode"]);
    }
    if (has_tectonics || elev >= 850.0) && m < 0.34 {
        return ore("Silver Ore", "Silver Mine", &["Silver Mine", "Silver Lode"]);
    }
    if m < 0.46 {
        return ore("Copper Ore", "Copper Mine", &["Copper Mine", "Copper Pits"]);
    }
    if m < 0.56 {
        return ore("Tin Ore", "Tin Mine", &["Tin Mine", "Tin Pits"]);
    }
    if elev < 980.0 && m < 0.70 {
        return ore("Coal", "Coal Mine", &["Coal Mine", "Coal Pits"]);
    }
    if m < 0.79 {
        return ore("Lead Ore", "Lead Mine", &["Lead Mine", "Lead Pits"]);
    }
    if seismic >= 105.0 && m < 0.85 {
        return ore("Cinnabar", "Cinnabar Mine", &["Cinnabar Mine", "Cinnabar Pits"]);
    }
    ore("Iron Ore", "Iron Mine", &["Iron Mine", "Iron Pits"])
}

/// `SiteDescriptor`.
#[derive(Clone, Debug)]
pub struct SiteDescriptor {
    pub specialty: &'static str,
    pub technique: &'static str,
    pub goods: Vec<TradeGood>,
    pub suffixes: &'static [&'static str],
}