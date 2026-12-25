//! Score style ecological fit helpers (`score_style_ecological_fit`, `score_regional_ecological_fit`) for cultures.

pub use super::culture_traits::{
    derive_culture_type, is_refugium_cell, resolve_namebase_by_id, select_namebase_id_for_style,
};
use super::is_style_biomically_plausible::{inspect_cell_neighborhood, is_forest_biome, CellNeighborhood};
use crate::core::{ArchitecturalStyle as S, Biome, WorldState, BIOMES};

/// What the style fits read of a site, beyond its raw climate.
struct SiteEcology<'a> {
    elev: f64,
    biome: Biome,
    temp: f64,
    precip: f64,
    flux: f64,
    hood: &'a CellNeighborhood,
    is_island: bool,
    is_mountain: bool,
    is_forest: bool,
    is_coast_or_wetland: bool,
    is_arid_or_savanna: bool,
    is_grassland: bool,
    is_lush_valley: bool,
}

/// `x` when `c` holds, else 0.
fn b(c: bool, x: f64) -> f64 {
    if c {
        x
    } else {
        0.0
    }
}

/// `scoreStyleEcologicalFit`.
pub fn score_style_ecological_fit(
    style: S,
    elev: f64,
    biome: Biome,
    temp: f64,
    precip: f64,
    flux: f64,
    hood: &CellNeighborhood,
) -> f64 {
    let ocean_neighbors = hood.ocean_neighbors;
    let land_neighbors = hood.land_neighbors;
    let max_relief = hood.max_relief;
    let is_arid_or_savanna = biome == Biome::Desert || biome == Biome::Savanna || biome == Biome::MediterraneanScrub;
    let site = SiteEcology {
        elev,
        biome,
        temp,
        precip,
        flux,
        hood,
        is_island: ocean_neighbors > 0 && land_neighbors <= 2,
        is_mountain: elev > 900.0 || max_relief > 260.0 || biome == Biome::Alpine,
        is_forest: is_forest_biome(biome),
        is_coast_or_wetland: ocean_neighbors > 0 || biome == Biome::Wetland,
        is_arid_or_savanna,
        is_grassland: biome == Biome::TemperateGrassland,
        is_lush_valley: elev < 450.0 && (5.0..=25.0).contains(&temp) && precip >= 450.0 && !is_arid_or_savanna,
    };

    match style {
        S::SubterraneanHold | S::XianxiaCelestial | S::Andean | S::CyclopeanPrimordial | S::EastSouthernAfrican => {
            site.highland_style_fit(style)
        }
        S::SylvanCanopy | S::LivingFlora | S::Maya | S::EasternSlavic | S::Mississippian => site.forest_style_fit(style),
        S::NagaAmphibious | S::Polynesian | S::NorseScandinavian | S::GrecoRoman | S::SoutheastAsian => {
            site.waterside_style_fit(style)
        }
        S::IslamicPersianate | S::EgyptianMesopotamian | S::WestAfrican | S::Puebloan | S::InsectoidHive | S::Nomadic => {
            site.dryland_style_fit(style)
        }
        S::MedievalEuropean | S::HillsideBurrow | S::SouthAsian | S::EastAsian | S::CentralMexican => {
            site.valley_style_fit(style)
        }
        S::ClockworkAutomaton => site.clockwork_style_fit(),
    }
}

impl SiteEcology<'_> {
    /// The styles of mountains and high country.
    fn highland_style_fit(&self, style: S) -> f64 {
        let &SiteEcology { elev, biome, temp, precip, is_mountain, is_coast_or_wetland, .. } = self;
        let (ocean_neighbors, max_relief) = (self.hood.ocean_neighbors, self.hood.max_relief);
        match style {
            S::SubterraneanHold => {
                (if is_mountain { 2.4 } else if elev > 600.0 { 1.1 } else { 0.1 }) + b(max_relief > 260.0, 0.6)
            }
            S::XianxiaCelestial => {
                (if is_mountain { 2.3 } else if elev > 600.0 { 1.0 } else { 0.1 }) + b(precip > 500.0, 0.5) + b(max_relief > 200.0, 0.3)
            }
            S::Andean => (if is_mountain { 2.3 } else if elev > 650.0 { 1.1 } else { 0.1 }) + b(elev > 1200.0, 0.6),
            S::CyclopeanPrimordial => {
                (if is_mountain { 2.1 } else { 0.2 })
                    + b(biome == Biome::Tundra || biome == Biome::Alpine, 0.7)
                    + b(ocean_neighbors > 0 && max_relief > 200.0, 0.5)
            }
            S::EastSouthernAfrican => {
                b(is_mountain, 1.8)
                    + b(is_coast_or_wetland && temp > 14.0, 1.7)
                    + b(biome == Biome::Savanna, 1.5)
                    + (if elev > 500.0 { 0.5 } else { 0.1 })
            }
            _ => unreachable!("not a highland style"),
        }
    }

    /// The styles of forest and woodland.
    fn forest_style_fit(&self, style: S) -> f64 {
        let &SiteEcology { elev, biome, temp, precip, flux, is_forest, .. } = self;
        match style {
            S::SylvanCanopy => {
                (if is_forest { 2.4 } else { 0.15 })
                    + b(biome == Biome::TemperateRainforest || biome == Biome::TemperateDeciduousForest, 0.5)
            }
            S::LivingFlora => {
                (if is_forest { 2.2 } else { 0.1 })
                    + b(biome == Biome::TropicalRainforest || biome == Biome::TemperateRainforest || biome == Biome::Wetland, 0.7)
                    + b(precip > 900.0, 0.4)
            }
            S::Maya => {
                (if is_forest { 2.0 } else { 0.15 })
                    + b((biome == Biome::TropicalRainforest || biome == Biome::TropicalSeasonalForest) && temp > 16.0, 0.9)
            }
            S::EasternSlavic => {
                (if is_forest { 2.0 } else { 0.25 })
                    + b((biome == Biome::BorealForest || biome == Biome::TemperateDeciduousForest) && temp < 14.0, 0.7)
                    + b(flux > 5.0, 0.3)
            }
            S::Mississippian => {
                (if is_forest { 1.9 } else { 0.25 }) + b(flux > 5.0 && elev < 450.0, 0.7) + b(biome == Biome::Wetland, 0.6)
            }
            _ => unreachable!("not a forest style"),
        }
    }

    /// The styles of coasts, islands and wetlands.
    fn waterside_style_fit(&self, style: S) -> f64 {
        let &SiteEcology { elev, biome, temp, precip, flux, is_island, is_coast_or_wetland, .. } = self;
        let ocean_neighbors = self.hood.ocean_neighbors;
        match style {
            S::NagaAmphibious => {
                (if is_coast_or_wetland { 2.1 } else { 0.1 }) + b(biome == Biome::Wetland, 1.1) + b(elev < 180.0 && flux > 6.0, 0.5)
            }
            S::Polynesian => (if ocean_neighbors > 0 { 2.0 } else { 0.05 }) + b(is_island, 1.0) + b(temp > 12.0, 0.4),
            S::NorseScandinavian => {
                (if ocean_neighbors > 0 { 1.9 } else { 0.15 })
                    + b(temp < 10.0, 0.9)
                    + b(biome == Biome::BorealForest || biome == Biome::Tundra, 0.4)
            }
            S::GrecoRoman => {
                (if ocean_neighbors > 0 { 1.9 } else { 0.25 })
                    + b(biome == Biome::MediterraneanScrub, 0.8)
                    + b((10.0..=23.0).contains(&temp), 0.4)
            }
            S::SoutheastAsian => {
                (if is_coast_or_wetland { 1.8 } else { 0.2 })
                    + b(temp > 18.0 && precip > 800.0, 0.9)
                    + b(biome == Biome::TropicalRainforest || biome == Biome::TropicalSeasonalForest, 0.4)
            }
            _ => unreachable!("not a waterside style"),
        }
    }

    /// The styles of deserts, savannas and open grassland.
    fn dryland_style_fit(&self, style: S) -> f64 {
        let &SiteEcology { elev, biome, temp, precip, flux, is_arid_or_savanna, is_grassland, .. } = self;
        let ocean_neighbors = self.hood.ocean_neighbors;
        match style {
            S::IslamicPersianate => {
                (if is_arid_or_savanna { 2.3 } else { 0.2 }) + b(biome == Biome::Desert || biome == Biome::MediterraneanScrub, 0.5)
            }
            S::EgyptianMesopotamian => {
                (if is_arid_or_savanna { 2.1 } else { 0.15 }) + b(flux > 4.0, 0.7) + b(elev < 400.0, 0.4)
            }
            S::WestAfrican => {
                (if is_arid_or_savanna { 2.1 } else { 0.15 })
                    + b(biome == Biome::Savanna || biome == Biome::TropicalSeasonalForest, 0.7)
                    + b(temp > 18.0, 0.3)
            }
            S::Puebloan => (if is_arid_or_savanna { 2.1 } else { 0.15 }) + b(elev > 400.0 && precip < 500.0, 0.8),
            S::InsectoidHive => {
                (if is_arid_or_savanna {
                    2.0
                } else if is_grassland {
                    1.9
                } else {
                    0.2
                }) + b(precip < 650.0, 0.4)
            }
            S::Nomadic => {
                (if is_grassland {
                    2.5
                } else if biome == Biome::Savanna || biome == Biome::Tundra {
                    1.5
                } else {
                    0.15
                }) + b(ocean_neighbors == 0, 0.4)
            }
            _ => unreachable!("not a dryland style"),
        }
    }

    /// The styles of mild, well-watered lowland.
    fn valley_style_fit(&self, style: S) -> f64 {
        let &SiteEcology { elev, temp, precip, flux, is_grassland, is_lush_valley, .. } = self;
        let (lake_neighbors, max_relief) = (self.hood.lake_neighbors, self.hood.max_relief);
        match style {
            S::MedievalEuropean => {
                (if is_lush_valley {
                    2.1
                } else if is_grassland {
                    1.9
                } else {
                    0.3
                }) + b((5.0..=18.0).contains(&temp), 0.5)
            }
            S::HillsideBurrow => {
                (if is_lush_valley { 2.3 } else { 0.2 }) + b((80.0..450.0).contains(&elev) && max_relief < 220.0, 0.6)
            }
            S::SouthAsian => (if is_lush_valley { 2.1 } else { 0.2 }) + b(temp > 17.0 && (flux > 4.0 || precip > 750.0), 0.7),
            S::EastAsian => (if is_lush_valley { 2.2 } else { 0.25 }) + b((8.0..=21.0).contains(&temp) && flux > 4.0, 0.6),
            S::CentralMexican => {
                (if is_lush_valley { 1.9 } else { 0.25 }) + b((200.0..=1100.0).contains(&elev), 0.6) + b(lake_neighbors > 0, 0.4)
            }
            _ => unreachable!("not a valley style"),
        }
    }

    /// Clockwork automata: flat mineral plateaus far from the sea.
    fn clockwork_style_fit(&self) -> f64 {
        let &SiteEcology { elev, hood, is_arid_or_savanna, is_grassland, .. } = self;
        let is_flat_plateau = (350.0..=1150.0).contains(&elev) && hood.max_relief <= 160.0;
        let is_mineral_interior = (is_arid_or_savanna || is_grassland) && hood.ocean_neighbors == 0;
        let is_geometric_nexus = hood.land_neighbors >= 6 && hood.ocean_neighbors == 0;
        (if is_flat_plateau {
            2.1
        } else if elev >= 250.0 && hood.max_relief <= 200.0 {
            1.1
        } else {
            0.15
        }) + b(is_mineral_interior, 0.65)
            + b(is_geometric_nexus, 0.35)
    }
}

/// `scoreRegionalEcologicalFit`.
pub fn score_regional_ecological_fit(
    state: &WorldState,
    style: S,
    center_cell: usize,
    dry_land_mask: &[u8],
    neighborhoods: &[Option<CellNeighborhood>],
) -> f64 {
    let mesh = &state.mesh;
    let cells = &state.cells;
    let mut sample_cells: Vec<usize> = vec![center_cell];
    let s = mesh.cell_neighbor_offsets[center_cell] as usize;
    let e = mesh.cell_neighbor_offsets[center_cell + 1] as usize;
    for i in s..e {
        let nb = mesh.cell_neighbor_ids[i] as usize;
        if dry_land_mask[nb] == 1 {
            sample_cells.push(nb);
        }
    }
    let mut sum = 0.0;
    for &c in &sample_cells {
        let hood = match neighborhoods[c] {
            Some(h) => h,
            None => inspect_cell_neighborhood(state, c),
        };
        sum += score_style_ecological_fit(
            style,
            cells.elevation_meters[c] as f64,
            BIOMES[cells.biome_id[c] as usize],
            cells.temp_mean_c[c] as f64,
            cells.precip_mm[c] as f64,
            cells.runoff_flux[c] as f64,
            &hood,
        );
    }
    sum / sample_cells.len() as f64
}
