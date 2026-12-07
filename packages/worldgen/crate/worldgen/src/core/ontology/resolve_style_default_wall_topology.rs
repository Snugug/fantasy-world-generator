//! Port of packages/core/src/ontology/resolve-style-default-wall-topology.ts.

use super::compute_settlement_tech_level::{ArchitectureLayeringMode, UrbanDensity, WardLandUse, WealthStratum};
use super::historical_architectural_styles::ArchitecturalStyle;
use fmg_js::js_string_enum;
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SettlementArchitecture {
    /// Dominant/newer/ruling visible architectural tradition.
    pub primary_style: ArchitecturalStyle,
    /// Older/conquered/precursor or secondary blended stratum; always !== primaryStyle when set.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub substrate_style: Option<ArchitecturalStyle>,
    /// Precursor, conquered, or secondary culture responsible for substrateStyle (when applicable).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub substrate_culture_id: Option<u32>,
    pub layering_mode: ArchitectureLayeringMode,
}

js_string_enum! {
    /// `WARD_CULTURE_TAGS`.
    pub enum WardCultureTag {
        ForeignQuarter = "foreign-quarter",
        CitadelEnclave = "citadel-enclave",
        OldTown = "old-town",
    }
}

/// `cultureTag` / `cultureId` are added after creation, so they come after `pinned`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Ward {
    pub id: String,
    pub name: String,
    pub land_use: WardLandUse,
    pub wealth: WealthStratum,
    pub density: UrbanDensity,
    pub enclosure_rank: u32,
    pub institution_ids: Vec<String>,
    pub pinned: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub culture_tag: Option<WardCultureTag>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub culture_id: Option<u32>,
}

js_string_enum! {
    pub enum WallTopology {
        Unwalled = "unwalled",
        RingWall = "ring-wall",
        WardWalls = "ward-walls",
        ConcentricRings = "concentric-rings",
    }
}

js_string_enum! {
    /// `SETTLEMENT_SCALE_BANDS`.
    pub enum SettlementScaleBand {
        Village = "village",
        Town = "town",
        City = "city",
        Metropolis = "metropolis",
    }
}

js_string_enum! {
    pub enum WallMaterial {
        None = "none",
        Palisade = "palisade",
        Earthwork = "earthwork",
        Mudbrick = "mudbrick",
        DryStone = "dry-stone",
        AshlarMasonry = "ashlar-masonry",
        RoomblockPerimeter = "roomblock-perimeter",
        ChitinResin = "chitin-resin",
        LivingThorn = "living-thorn",
        BrassLattice = "brass-lattice",
    }
}

/// `resolveSettlementScaleBand`: maps population and administrative tier into a coarse settlement
/// scale band.
pub fn resolve_settlement_scale_band(
    population: f64,
    administrative_tier: super::compute_settlement_tech_level::AdministrativeTier,
) -> SettlementScaleBand {
    use super::compute_settlement_tech_level::AdministrativeTier;
    if population >= 28_000.0 || (administrative_tier == AdministrativeTier::Capital && population >= 18_000.0) {
        return SettlementScaleBand::Metropolis;
    }
    if population >= 10_000.0
        || administrative_tier == AdministrativeTier::Provincial
        || administrative_tier == AdministrativeTier::Capital
    {
        return SettlementScaleBand::City;
    }
    if population >= 2_500.0 || administrative_tier == AdministrativeTier::Municipal {
        return SettlementScaleBand::Town;
    }
    SettlementScaleBand::Village
}
