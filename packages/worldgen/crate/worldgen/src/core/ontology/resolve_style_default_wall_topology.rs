//! Port of packages/core/src/ontology/resolve-style-default-wall-topology.ts.

use super::compute_settlement_tech_level::{
    AdministrativeTier, ArchitectureLayeringMode, UrbanDensity, WardLandUse, WealthStratum,
};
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

/// `resolveSettlementScaleBand(population, administrativeTier = 'none')`.
pub fn resolve_settlement_scale_band(population: f64, administrative_tier: AdministrativeTier) -> SettlementScaleBand {
    use AdministrativeTier as T;
    if population >= 28_000.0 || (administrative_tier == T::Capital && population >= 18_000.0) {
        return SettlementScaleBand::Metropolis;
    }
    if population >= 10_000.0 || administrative_tier == T::Provincial || administrative_tier == T::Capital {
        return SettlementScaleBand::City;
    }
    if population >= 2_500.0 || administrative_tier == T::Municipal {
        return SettlementScaleBand::Town;
    }
    SettlementScaleBand::Village
}

/// The `options` of `resolveStyleDefaultWallTopology` (`{}` is all `None`).
#[derive(Clone, Copy, Debug, Default)]
pub struct WallTopologyOptions {
    pub administrative_tier: Option<AdministrativeTier>,
    pub inequality: Option<f64>,
    pub has_bluffs: Option<bool>,
}

/// Resolves default settlement fortification topology from style, scale band, and site traits.
pub fn resolve_style_default_wall_topology(
    style: ArchitecturalStyle,
    scale_band: SettlementScaleBand,
    options: WallTopologyOptions,
) -> WallTopology {
    use ArchitecturalStyle as S;
    use SettlementScaleBand as B;
    if scale_band == B::Village {
        return WallTopology::Unwalled;
    }
    if style == S::ClockworkAutomaton {
        return if scale_band == B::Town { WallTopology::RingWall } else { WallTopology::ConcentricRings };
    }
    if style == S::Maya
        || style == S::Polynesian
        || style == S::HillsideBurrow
        || style == S::SylvanCanopy
        || style == S::NagaAmphibious
    {
        return WallTopology::Unwalled;
    }
    if style == S::LivingFlora {
        return if scale_band == B::Town { WallTopology::Unwalled } else { WallTopology::RingWall };
    }
    if style == S::XianxiaCelestial {
        return if scale_band == B::Town { WallTopology::Unwalled } else { WallTopology::WardWalls };
    }
    if style == S::CyclopeanPrimordial {
        return if scale_band == B::Town { WallTopology::RingWall } else { WallTopology::ConcentricRings };
    }
    if style == S::InsectoidHive {
        if scale_band == B::Town {
            return WallTopology::RingWall;
        }
        return if scale_band == B::City { WallTopology::WardWalls } else { WallTopology::ConcentricRings };
    }
    if style == S::Nomadic {
        return if (scale_band == B::City || scale_band == B::Metropolis)
            && options.administrative_tier == Some(AdministrativeTier::Capital)
        {
            WallTopology::WardWalls
        } else {
            WallTopology::Unwalled
        };
    }
    if style == S::Puebloan {
        return WallTopology::RingWall;
    }

    let has_seat_or_bluffs = (options.administrative_tier.is_some()
        && options.administrative_tier != Some(AdministrativeTier::None))
        || options.has_bluffs.unwrap_or(false);

    if style == S::SubterraneanHold {
        if scale_band == B::Town {
            return if has_seat_or_bluffs { WallTopology::RingWall } else { WallTopology::Unwalled };
        }
        return if scale_band == B::City { WallTopology::WardWalls } else { WallTopology::ConcentricRings };
    }

    if style == S::CentralMexican || style == S::Andean || style == S::SoutheastAsian || style == S::EastSouthernAfrican {
        if scale_band == B::Town {
            return if style == S::Andean && options.has_bluffs.unwrap_or(false) {
                WallTopology::WardWalls
            } else {
                WallTopology::Unwalled
            };
        }
        if scale_band == B::City {
            return WallTopology::WardWalls;
        }
        return if style == S::SoutheastAsian && options.inequality.unwrap_or(0.0) > 0.58 {
            WallTopology::ConcentricRings
        } else {
            WallTopology::WardWalls
        };
    }

    if style == S::Mississippian || style == S::NorseScandinavian {
        return if scale_band == B::Town && !has_seat_or_bluffs { WallTopology::Unwalled } else { WallTopology::RingWall };
    }

    if scale_band == B::Town {
        return if has_seat_or_bluffs { WallTopology::RingWall } else { WallTopology::Unwalled };
    }
    if scale_band == B::City {
        return if style == S::GrecoRoman || style == S::MedievalEuropean {
            WallTopology::RingWall
        } else {
            WallTopology::WardWalls
        };
    }
    if options.inequality.unwrap_or(0.0) > 0.55
        || style == S::SouthAsian
        || style == S::EasternSlavic
        || style == S::WestAfrican
        || style == S::MedievalEuropean
    {
        return WallTopology::ConcentricRings;
    }
    WallTopology::WardWalls
}
