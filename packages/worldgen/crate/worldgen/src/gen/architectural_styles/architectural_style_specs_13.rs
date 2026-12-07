//! Port of packages/generator/src/architectural-styles/architectural-style-specs-13.ts.
//!
//! The table literals are generated from the evaluated TS objects (every `ward` bias written out,
//! defaults included), in the TS order.

#![allow(clippy::approx_constant)]

use super::ward::*;
use crate::core::{
    ArchitecturalStyle, Biome, InstitutionDistribution, InstitutionKind, InstitutionScale, SettlementScaleBand,
    UrbanDensity, WallMaterial, WardLandUse, WealthStratum,
};

pub static ARCHITECTURAL_STYLE_SPECS_13: &[ArchitecturalStyleSpec] = &[
    ArchitecturalStyleSpec {
        style: ArchitecturalStyle::InsectoidHive,
        category: StyleCategory::Fantasy,
        display_name: "Insectoid Hive",
        street_pattern: StreetNetworkPattern::CellularHiveVoronoi,
        tile_anchor: TileAnchorRule {
            snap_axes_to_incoming_routes: true,
            conform_to_shoreline_and_rivers: ShorelineConformance::SetbackTerraces,
            contour_alignment: ContourAlignment::FollowContours,
            footprint_scale_multiplier: 0.8,
            has_subterranean_layer: true,
        },
        habitation_mode: HabitationMode::BioHive,
        kinship_structure: KinshipStructure::EusocialBrood,
        wall_material: WallMaterial::ChitinResin,
        inequality_modifier: 0.18,
        habitat_preference: HabitatPreference {
            preferred_biomes: &[Biome::Savanna, Biome::TropicalSeasonalForest, Biome::Desert, Biome::TemperateGrassland],
            elevation_preference: ElevationPreference::Any,
            coastal_affinity: 0.1,
            river_affinity: 0.35,
            forest_affinity: 0.3,
        },
        wards: &[
            ward(WardLandUse::Residential, "Hexagonal Worker Brood-Comb", SettlementScaleBand::Village, UrbanDensity::Dense, WealthStratum::Modest, biases(0.6, 0.0, 0.0, 0.0, 0.0, 0.0)),
            ward(WardLandUse::Agrarian, "Subsurface Fungus-Garden Galleries", SettlementScaleBand::Village, UrbanDensity::Moderate, WealthStratum::Modest, biases(-0.4, 0.0, 0.0, 0.5, -0.6, 0.0)),
            ward(WardLandUse::Civic, "Waggle-Dance Pheromone Plaza", SettlementScaleBand::Town, UrbanDensity::Moderate, WealthStratum::Affluent, biases(0.9, 1.0, 0.0, 0.0, 0.0, 0.0)),
            ward(WardLandUse::Commercial, "Resin & Amber Forager Gate", SettlementScaleBand::Town, UrbanDensity::Dense, WealthStratum::Affluent, biases(0.3, 0.0, 0.8, 0.0, 0.0, 0.95)),
            ward(WardLandUse::Military, "Mandible Soldier Rampart Ring", SettlementScaleBand::Town, UrbanDensity::Moderate, WealthStratum::Elite, biases(0.1, 0.0, 0.95, 0.0, 0.0, 0.0)),
            ward(WardLandUse::Sacred, "Queen Spire & Royal Brood Cathedral", SettlementScaleBand::City, UrbanDensity::Dense, WealthStratum::Elite, biases(1.0, 0.8, 0.0, 0.0, 0.9, 0.0)),
            ward(WardLandUse::Academic, "Pheromone Memory & Sun-Compass Vaults", SettlementScaleBand::City, UrbanDensity::Moderate, WealthStratum::Affluent, biases(0.6, 0.5, 0.0, 0.0, 0.0, 0.0)),
        ],
        signature_institutions: &[
            inst(InstitutionKind::Shrine, SettlementScaleBand::Village, InstitutionScale::Minor, InstitutionDistribution::Dispersed, None),
            inst(InstitutionKind::Granary, SettlementScaleBand::Village, InstitutionScale::Minor, InstitutionDistribution::Compound, None),
            inst(InstitutionKind::Market, SettlementScaleBand::Village, InstitutionScale::Minor, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::Plaza, SettlementScaleBand::Town, InstitutionScale::Standard, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::TownHall, SettlementScaleBand::Town, InstitutionScale::Standard, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::Temple, SettlementScaleBand::Town, InstitutionScale::Standard, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::Waterworks, SettlementScaleBand::Town, InstitutionScale::Standard, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::Citadel, SettlementScaleBand::Town, InstitutionScale::Standard, InstitutionDistribution::Compound, None),
            inst(InstitutionKind::Guardhouse, SettlementScaleBand::Town, InstitutionScale::Minor, InstitutionDistribution::Portal, None),
            inst(InstitutionKind::Barracks, SettlementScaleBand::City, InstitutionScale::Major, InstitutionDistribution::Compound, None),
            inst(InstitutionKind::Arena, SettlementScaleBand::City, InstitutionScale::Standard, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::Archive, SettlementScaleBand::City, InstitutionScale::Major, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::Observatory, SettlementScaleBand::City, InstitutionScale::Standard, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::Warehouse, SettlementScaleBand::City, InstitutionScale::Standard, InstitutionDistribution::Portal, None),
            inst(InstitutionKind::Temple, SettlementScaleBand::Metropolis, InstitutionScale::Monumental, InstitutionDistribution::Compound, None),
            inst(InstitutionKind::Palace, SettlementScaleBand::Metropolis, InstitutionScale::Monumental, InstitutionDistribution::Compound, None),
            inst(InstitutionKind::Parliament, SettlementScaleBand::Metropolis, InstitutionScale::Major, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::Racecourse, SettlementScaleBand::Metropolis, InstitutionScale::Major, InstitutionDistribution::Landmark, None),
        ],
        citations: &[
            "Turner, J.S. (2000) The Extended Organism: The Physiology of Animal-Built Structures (Macrotermes Mounds)",
            "Seeley, T.D. (2010) Honeybee Democracy & Hexagonal Comb Architecture",
            "Hölldobler, B. & Wilson, E.O. (2009) The Superorganism (Leafcutter Fungus-Garden Cities)",
        ],
    },
    ArchitecturalStyleSpec {
        style: ArchitecturalStyle::LivingFlora,
        category: StyleCategory::Fantasy,
        display_name: "Living Flora",
        street_pattern: StreetNetworkPattern::PhyllotacticVeinSpiral,
        tile_anchor: TileAnchorRule {
            snap_axes_to_incoming_routes: false,
            conform_to_shoreline_and_rivers: ShorelineConformance::SetbackTerraces,
            contour_alignment: ContourAlignment::FollowContours,
            footprint_scale_multiplier: 1.4,
            has_subterranean_layer: false,
        },
        habitation_mode: HabitationMode::LivingFlora,
        kinship_structure: KinshipStructure::Symbiotic,
        wall_material: WallMaterial::LivingThorn,
        inequality_modifier: -0.22,
        habitat_preference: HabitatPreference {
            preferred_biomes: &[Biome::TropicalRainforest, Biome::TemperateRainforest, Biome::TemperateDeciduousForest, Biome::Wetland],
            elevation_preference: ElevationPreference::Lowland,
            coastal_affinity: 0.3,
            river_affinity: 0.85,
            forest_affinity: 0.95,
        },
        wards: &[
            ward(WardLandUse::Residential, "Phyllotactic Petal-Grove Pods", SettlementScaleBand::Village, UrbanDensity::Sparse, WealthStratum::Modest, biases(0.6, 0.0, 0.0, 0.0, 0.0, 0.0)),
            ward(WardLandUse::Agrarian, "Nitrogen-Fixer & Nectar Glades", SettlementScaleBand::Village, UrbanDensity::Sparse, WealthStratum::Modest, biases(-0.7, 0.0, 0.0, 0.7, 0.0, 0.0)),
            ward(WardLandUse::Parkland, "Sun-Canopy Pollination Court", SettlementScaleBand::Town, UrbanDensity::Sparse, WealthStratum::Modest, biases(0.8, 0.9, 0.0, 0.0, 0.0, 0.0)),
            ward(WardLandUse::Sacred, "World-Root Conservatory Core", SettlementScaleBand::Town, UrbanDensity::Sparse, WealthStratum::Elite, biases(0.95, 1.0, 0.0, 0.6, 0.0, 0.0)),
            ward(WardLandUse::Commercial, "Seed, Sap & Nectar Exchange", SettlementScaleBand::Town, UrbanDensity::Moderate, WealthStratum::Affluent, biases(0.4, 0.85, 0.0, 0.7, 0.0, 0.0)),
            ward(WardLandUse::Academic, "Botanical Lore & Mycelial Synod", SettlementScaleBand::City, UrbanDensity::Sparse, WealthStratum::Affluent, biases(0.7, 0.6, 0.0, 0.0, 0.0, 0.0)),
            ward(WardLandUse::Military, "Ironwood Thorn-Bastion Perimeter", SettlementScaleBand::City, UrbanDensity::Moderate, WealthStratum::Modest, biases(-0.1, 0.0, 0.95, 0.0, 0.0, 0.0)),
        ],
        signature_institutions: &[
            inst(InstitutionKind::Shrine, SettlementScaleBand::Village, InstitutionScale::Minor, InstitutionDistribution::Dispersed, None),
            inst(InstitutionKind::Granary, SettlementScaleBand::Village, InstitutionScale::Minor, InstitutionDistribution::Compound, None),
            inst(InstitutionKind::Market, SettlementScaleBand::Village, InstitutionScale::Minor, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::Harbor, SettlementScaleBand::Village, InstitutionScale::Standard, InstitutionDistribution::Portal, Some(SiteCondition::CoastalOrRiver)),
            inst(InstitutionKind::Plaza, SettlementScaleBand::Town, InstitutionScale::Standard, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::TownHall, SettlementScaleBand::Town, InstitutionScale::Standard, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::Temple, SettlementScaleBand::Town, InstitutionScale::Standard, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::Waterworks, SettlementScaleBand::Town, InstitutionScale::Standard, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::Bathhouse, SettlementScaleBand::Town, InstitutionScale::Standard, InstitutionDistribution::Dispersed, None),
            inst(InstitutionKind::Guardhouse, SettlementScaleBand::Town, InstitutionScale::Minor, InstitutionDistribution::Dispersed, None),
            inst(InstitutionKind::Citadel, SettlementScaleBand::City, InstitutionScale::Major, InstitutionDistribution::Compound, None),
            inst(InstitutionKind::Observatory, SettlementScaleBand::City, InstitutionScale::Major, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::Garden, SettlementScaleBand::City, InstitutionScale::Major, InstitutionDistribution::Compound, None),
            inst(InstitutionKind::Library, SettlementScaleBand::City, InstitutionScale::Standard, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::Temple, SettlementScaleBand::Metropolis, InstitutionScale::Monumental, InstitutionDistribution::Compound, None),
            inst(InstitutionKind::Palace, SettlementScaleBand::Metropolis, InstitutionScale::Monumental, InstitutionDistribution::Compound, None),
            inst(InstitutionKind::Parliament, SettlementScaleBand::Metropolis, InstitutionScale::Major, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::University, SettlementScaleBand::Metropolis, InstitutionScale::Major, InstitutionDistribution::Clustered, None),
            inst(InstitutionKind::Racecourse, SettlementScaleBand::Metropolis, InstitutionScale::Major, InstitutionDistribution::Landmark, None),
        ],
        citations: &[
            "Prusinkiewicz, P. & Lindenmayer, A. (1990) The Algorithmic Beauty of Plants (Phyllotaxis & L-Systems)",
            "Vogel, S. (2012) The Life of a Leaf (Vascular Leaf-Vein Networks)",
            "Ludwig, F. et al. (2012) Living Architecture: Baubotanik & Khasi Living Root Bridges",
        ],
    },
];

pub static ARCHITECTURAL_STYLE_SPECS_14: &[ArchitecturalStyleSpec] = &[
    ArchitecturalStyleSpec {
        style: ArchitecturalStyle::ClockworkAutomaton,
        category: StyleCategory::Fantasy,
        display_name: "Clockwork Automaton",
        street_pattern: StreetNetworkPattern::GeometricGearLattice,
        tile_anchor: TileAnchorRule {
            snap_axes_to_incoming_routes: true,
            conform_to_shoreline_and_rivers: ShorelineConformance::QuaysAndBridges,
            contour_alignment: ContourAlignment::CutGrid,
            footprint_scale_multiplier: 1.05,
            has_subterranean_layer: true,
        },
        habitation_mode: HabitationMode::Surface,
        kinship_structure: KinshipStructure::Communal,
        wall_material: WallMaterial::BrassLattice,
        inequality_modifier: -0.35,
        habitat_preference: HabitatPreference {
            preferred_biomes: &[Biome::TemperateGrassland, Biome::Alpine, Biome::Desert, Biome::Tundra],
            elevation_preference: ElevationPreference::Any,
            coastal_affinity: 0.4,
            river_affinity: 0.7,
            forest_affinity: 0.1,
        },
        wards: &[
            ward(WardLandUse::Residential, "Tessellated Brass Chassis Quadrants", SettlementScaleBand::Village, UrbanDensity::Moderate, WealthStratum::Modest, biases(0.5, 0.0, 0.0, 0.0, 0.0, 0.0)),
            ward(WardLandUse::Artisanal, "Mainspring Gear & Hydraulic Ring", SettlementScaleBand::Village, UrbanDensity::Dense, WealthStratum::Modest, biases(0.2, 0.0, 0.0, 0.65, 0.0, 0.75)),
            ward(WardLandUse::Civic, "Central Gear-Hub & Prime Directive Core", SettlementScaleBand::Town, UrbanDensity::Moderate, WealthStratum::Modest, biases(1.0, 1.0, 0.0, 0.0, 0.0, 0.0)),
            ward(WardLandUse::Sacred, "Prime Clockwork Cathedral & Calibration Hub", SettlementScaleBand::Town, UrbanDensity::Moderate, WealthStratum::Modest, biases(1.0, 1.0, 0.0, 0.0, 0.0, 0.0)),
            ward(WardLandUse::Commercial, "Standardized Allocation & Barge-Lock Ward", SettlementScaleBand::Town, UrbanDensity::Dense, WealthStratum::Modest, biases(0.4, 0.8, 0.0, 0.7, 0.0, 0.9)),
            ward(WardLandUse::Military, "Interlocking Brass-Lattice Bastion Ring", SettlementScaleBand::Town, UrbanDensity::Moderate, WealthStratum::Modest, biases(0.2, 0.0, 0.95, 0.0, 0.0, 0.0)),
            ward(WardLandUse::Industrial, "Mainspring Foundry & Conduit Rings", SettlementScaleBand::City, UrbanDensity::Dense, WealthStratum::Modest, biases(-0.3, 0.0, 0.7, 0.75, -0.5, 0.0)),
            ward(WardLandUse::Academic, "Logic Engine & Astrometric Orrery Sector", SettlementScaleBand::City, UrbanDensity::Moderate, WealthStratum::Modest, biases(0.75, 0.7, 0.0, 0.0, 0.5, 0.0)),
        ],
        signature_institutions: &[
            inst(InstitutionKind::Shrine, SettlementScaleBand::Village, InstitutionScale::Minor, InstitutionDistribution::Dispersed, None),
            inst(InstitutionKind::Granary, SettlementScaleBand::Village, InstitutionScale::Minor, InstitutionDistribution::Compound, None),
            inst(InstitutionKind::Market, SettlementScaleBand::Village, InstitutionScale::Minor, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::Harbor, SettlementScaleBand::Village, InstitutionScale::Standard, InstitutionDistribution::Portal, Some(SiteCondition::CoastalOrRiver)),
            inst(InstitutionKind::Plaza, SettlementScaleBand::Town, InstitutionScale::Standard, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::TownHall, SettlementScaleBand::Town, InstitutionScale::Standard, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::Temple, SettlementScaleBand::Town, InstitutionScale::Standard, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::Waterworks, SettlementScaleBand::Town, InstitutionScale::Standard, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::Bathhouse, SettlementScaleBand::Town, InstitutionScale::Standard, InstitutionDistribution::Dispersed, None),
            inst(InstitutionKind::Citadel, SettlementScaleBand::Town, InstitutionScale::Standard, InstitutionDistribution::Compound, None),
            inst(InstitutionKind::Guardhouse, SettlementScaleBand::Town, InstitutionScale::Minor, InstitutionDistribution::Portal, None),
            inst(InstitutionKind::Manufactory, SettlementScaleBand::City, InstitutionScale::Major, InstitutionDistribution::Clustered, None),
            inst(InstitutionKind::Arena, SettlementScaleBand::City, InstitutionScale::Standard, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::Theater, SettlementScaleBand::City, InstitutionScale::Standard, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::Observatory, SettlementScaleBand::City, InstitutionScale::Major, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::Barracks, SettlementScaleBand::City, InstitutionScale::Standard, InstitutionDistribution::Compound, None),
            inst(InstitutionKind::Temple, SettlementScaleBand::Metropolis, InstitutionScale::Monumental, InstitutionDistribution::Compound, None),
            inst(InstitutionKind::Palace, SettlementScaleBand::Metropolis, InstitutionScale::Monumental, InstitutionDistribution::Compound, None),
            inst(InstitutionKind::Parliament, SettlementScaleBand::Metropolis, InstitutionScale::Major, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::University, SettlementScaleBand::Metropolis, InstitutionScale::Major, InstitutionDistribution::Compound, None),
            inst(InstitutionKind::Racecourse, SettlementScaleBand::Metropolis, InstitutionScale::Major, InstitutionDistribution::Landmark, None),
        ],
        citations: &[
            "Mayr, O. (1986) Authority, Liberty, & Automatic Machinery in Early Modern Europe",
            "Price, D.J. de S. (1974) Gears from the Greeks: The Antikythera Mechanism",
            "Mythic/Planar: Mechanus & Regulus Modron Clockwork Ring Cosmology (Grubb, J. 1987)",
        ],
    },
];

/// The tables spread into `ARCHITECTURAL_STYLE_SPECS`, in spread order (every style appears once).
const ARCHITECTURAL_STYLE_SPEC_TABLES: [&[ArchitecturalStyleSpec]; 14] = [
    super::architectural_style_specs_1::ARCHITECTURAL_STYLE_SPECS_1,
    super::architectural_style_specs_2::ARCHITECTURAL_STYLE_SPECS_2,
    super::architectural_style_specs_3::ARCHITECTURAL_STYLE_SPECS_3,
    super::architectural_style_specs_4::ARCHITECTURAL_STYLE_SPECS_4,
    super::architectural_style_specs_5::ARCHITECTURAL_STYLE_SPECS_5,
    super::architectural_style_specs_6::ARCHITECTURAL_STYLE_SPECS_6,
    super::architectural_style_specs_7::ARCHITECTURAL_STYLE_SPECS_7,
    super::architectural_style_specs_8::ARCHITECTURAL_STYLE_SPECS_8,
    super::architectural_style_specs_9::ARCHITECTURAL_STYLE_SPECS_9,
    super::architectural_style_specs_10::ARCHITECTURAL_STYLE_SPECS_10,
    super::architectural_style_specs_11::ARCHITECTURAL_STYLE_SPECS_11,
    super::architectural_style_specs_12::ARCHITECTURAL_STYLE_SPECS_12,
    ARCHITECTURAL_STYLE_SPECS_13,
    ARCHITECTURAL_STYLE_SPECS_14,
];

/// `ARCHITECTURAL_STYLE_SPECS[style]`.
pub fn architectural_style_specs(style: ArchitecturalStyle) -> &'static ArchitecturalStyleSpec {
    ARCHITECTURAL_STYLE_SPEC_TABLES
        .iter()
        .flat_map(|t| t.iter())
        .find(|s| s.style == style)
        .expect("every architectural style has a spec")
}
