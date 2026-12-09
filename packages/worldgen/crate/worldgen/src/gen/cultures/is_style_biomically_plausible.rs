//! Port of packages/generator/src/cultures/is-style-biomically-plausible.ts.

use super::score_style_ecological_fit::score_style_ecological_fit;
use crate::core::{ArchitecturalStyle, ArchitecturalStyle as S, Biome, WorldState, BIOMES};

pub const DEG_TO_RAD: f64 = std::f64::consts::PI / 180.0;

/// `ANCIENT_MONUMENTAL_STYLES.has(style)`.
pub fn is_ancient_monumental_style(style: S) -> bool {
    matches!(style, S::GrecoRoman | S::EgyptianMesopotamian | S::Maya | S::Andean | S::CyclopeanPrimordial)
}

/// `STYLE_TO_NAMEBASE_IDS[style]`.
pub fn style_to_namebase_ids(style: S) -> &'static [&'static str] {
    match style {
        S::GrecoRoman => &["classical-greek", "classical-latin"],
        S::MedievalEuropean => &["medieval-romance", "old-germanic"],
        S::NorseScandinavian => &["old-norse"],
        S::EasternSlavic => &["old-east-slavic"],
        S::IslamicPersianate => &["classical-arabic", "classical-persian"],
        S::EgyptianMesopotamian => &["ancient-hebrew", "akkadian-sumerian", "ancient-egyptian"],
        S::SouthAsian => &["sanskrit"],
        S::SoutheastAsian => &["khmer-mon"],
        S::EastAsian => &["classical-chinese"],
        S::Nomadic => &["turko-mongolic"],
        S::WestAfrican => &["mande-yoruba"],
        S::EastSouthernAfrican => &["bantu-swahili"],
        S::Mississippian => &["muskogean-cahokian"],
        S::Puebloan => &["ancestral-puebloan"],
        S::CentralMexican => &["classical-nahuatl"],
        S::Maya => &["classic-mayan"],
        S::Andean => &["imperial-quechua"],
        S::Polynesian => &["proto-polynesian"],
        S::SubterraneanHold => &["khuzdul-dwarven", "goblinoid", "underdark-drow"],
        S::HillsideBurrow => &["shire-halfling"],
        S::SylvanCanopy => &["sylvan-elven", "high-elvish"],
        S::XianxiaCelestial => &["xianxia-immortal", "celestial-empyrean"],
        S::NagaAmphibious => &["abyssal-naga"],
        S::CyclopeanPrimordial => &["primordial-titan", "draconic", "black-orcish", "giant-jotun", "infernal-abyssal"],
        S::InsectoidHive => &["chitin-hive"],
        S::LivingFlora => &["verdant-flora"],
        S::ClockworkAutomaton => &["axiomatic-modron"],
    }
}

/// `FOREST_BIOMES.has(biome)`.
#[inline]
pub fn is_forest_biome(biome: Biome) -> bool {
    matches!(
        biome,
        Biome::TemperateDeciduousForest
            | Biome::TemperateRainforest
            | Biome::BorealForest
            | Biome::TropicalRainforest
            | Biome::TropicalSeasonalForest
    )
}

/// `HARD_BIOME_STYLES.has(style)`.
#[inline]
pub fn is_hard_biome_style(style: S) -> bool {
    matches!(
        style,
        S::SylvanCanopy | S::LivingFlora | S::SubterraneanHold | S::XianxiaCelestial | S::HillsideBurrow | S::NagaAmphibious | S::Polynesian
    )
}

/// `isStyleBiomicallyPlausible`.
pub fn is_style_biomically_plausible(
    style: S,
    elev: f64,
    biome: Biome,
    temp: f64,
    precip: f64,
    flux: f64,
    hood: &CellNeighborhood,
) -> bool {
    match style {
        S::SylvanCanopy => is_forest_biome(biome),
        S::LivingFlora => (is_forest_biome(biome) || biome == Biome::Wetland) && precip >= 600.0,
        S::SubterraneanHold | S::XianxiaCelestial => elev >= 450.0 || hood.max_relief >= 180.0 || biome == Biome::Alpine,
        S::HillsideBurrow => {
            (biome == Biome::TemperateDeciduousForest
                || biome == Biome::TemperateGrassland
                || biome == Biome::MediterraneanScrub
                || biome == Biome::TemperateRainforest)
                && elev < 900.0
                && temp >= 2.0
                && temp <= 24.0
        }
        S::NagaAmphibious => hood.ocean_neighbors > 0 || hood.lake_neighbors > 0 || biome == Biome::Wetland || flux >= 8.0,
        S::Polynesian => hood.ocean_neighbors > 0 && temp >= 10.0,
        _ => true,
    }
}

/// `adaptStyleToCellBiome`.
pub fn adapt_style_to_cell_biome(style: S, state: &WorldState, cell_id: i64, style_pool: &[S]) -> S {
    if !is_hard_biome_style(style) {
        return style;
    }
    if cell_id < 0 || cell_id >= state.mesh.cell_count as i64 {
        return style;
    }
    let c = cell_id as usize;
    let cells = &state.cells;
    let elev = cells.elevation_meters[c] as f64;
    let biome = BIOMES[cells.biome_id[c] as usize];
    let temp = cells.temp_mean_c[c] as f64;
    let precip = cells.precip_mm[c] as f64;
    let flux = cells.runoff_flux[c] as f64;
    let hood = inspect_cell_neighborhood(state, c);
    if is_style_biomically_plausible(style, elev, biome, temp, precip, flux, &hood) {
        return style;
    }
    let mut best_style = S::MedievalEuropean;
    let mut best_score = f64::NEG_INFINITY;
    for &cand in style_pool {
        if !is_style_biomically_plausible(cand, elev, biome, temp, precip, flux, &hood) {
            continue;
        }
        let mut score = score_style_ecological_fit(cand, elev, biome, temp, precip, flux, &hood);
        if is_hard_biome_style(cand) {
            score -= 0.45;
        }
        if score > best_score {
            best_score = score;
            best_style = cand;
        }
    }
    best_style
}

/// `EcologicalNiche`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EcologicalNiche {
    Mountain,
    Forest,
    CoastWetland,
    Arid,
    Grassland,
}

/// `NICHE_ORDER`.
pub const NICHE_ORDER: [EcologicalNiche; 5] = [
    EcologicalNiche::Mountain,
    EcologicalNiche::Forest,
    EcologicalNiche::CoastWetland,
    EcologicalNiche::Arid,
    EcologicalNiche::Grassland,
];

/// `CellNeighborhood`.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct CellNeighborhood {
    pub ocean_neighbors: u32,
    pub lake_neighbors: u32,
    pub land_neighbors: u32,
    pub max_relief: f64,
}

/// `countAdjacentOceanCells`.
pub fn count_adjacent_ocean_cells(state: &WorldState, c: usize) -> u32 {
    let mesh = &state.mesh;
    let cells = &state.cells;
    if (cells.elevation_meters[c] as f64) < 0.0 || cells.waterbody_id[c] >= 0 {
        return 0;
    }
    let mut count = 0;
    let s = mesh.cell_neighbor_offsets[c] as usize;
    let e = mesh.cell_neighbor_offsets[c + 1] as usize;
    for i in s..e {
        if cells.waterbody_id[mesh.cell_neighbor_ids[i] as usize] == 0 {
            count += 1;
        }
    }
    count
}

/// `inspectCellNeighborhood`.
pub fn inspect_cell_neighborhood(state: &WorldState, c: usize) -> CellNeighborhood {
    let mesh = &state.mesh;
    let cells = &state.cells;
    let elev = cells.elevation_meters[c] as f64;
    let s = mesh.cell_neighbor_offsets[c] as usize;
    let e = mesh.cell_neighbor_offsets[c + 1] as usize;
    let mut ocean_neighbors = 0;
    let mut lake_neighbors = 0;
    let mut land_neighbors = 0;
    let mut max_relief = 0.0;
    for i in s..e {
        let nb = mesh.cell_neighbor_ids[i] as usize;
        let wid = cells.waterbody_id[nb];
        if wid == 0 {
            ocean_neighbors += 1;
        } else if wid > 0 {
            lake_neighbors += 1;
        } else {
            land_neighbors += 1;
        }
        let nb_elev = fmg_js::max(0.0, cells.elevation_meters[nb] as f64);
        max_relief = fmg_js::max(max_relief, (elev - nb_elev).abs());
    }
    CellNeighborhood { ocean_neighbors, lake_neighbors, land_neighbors, max_relief }
}

/// `ANCIENT_MONUMENTAL_STYLES` (a Set; membership via `contains`).
pub const ANCIENT_MONUMENTAL_STYLES: &[ArchitecturalStyle] = &[
    ArchitecturalStyle::GrecoRoman,
    ArchitecturalStyle::EgyptianMesopotamian,
    ArchitecturalStyle::Maya,
    ArchitecturalStyle::Andean,
    ArchitecturalStyle::CyclopeanPrimordial,
];

/// `FOREST_BIOMES`, in Set insertion order.
pub const FOREST_BIOMES: &[Biome] = &[
    Biome::TemperateDeciduousForest,
    Biome::TemperateRainforest,
    Biome::BorealForest,
    Biome::TropicalRainforest,
    Biome::TropicalSeasonalForest,
];

/// `HARD_BIOME_STYLES`, in Set insertion order.
pub const HARD_BIOME_STYLES: &[ArchitecturalStyle] = &[
    ArchitecturalStyle::SylvanCanopy,
    ArchitecturalStyle::LivingFlora,
    ArchitecturalStyle::SubterraneanHold,
    ArchitecturalStyle::XianxiaCelestial,
    ArchitecturalStyle::HillsideBurrow,
    ArchitecturalStyle::NagaAmphibious,
    ArchitecturalStyle::Polynesian,
];
