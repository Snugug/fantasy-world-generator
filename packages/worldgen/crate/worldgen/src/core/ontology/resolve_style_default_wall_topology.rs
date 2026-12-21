//! Resolve style default wall topology (`SettlementArchitecture`, `Ward`, `resolve_landmark_palimpsest_style`, `resolve_settlement_scale_band`) for ontology.

use super::compute_settlement_tech_level::{
    AdministrativeTier, ArchitectureLayeringMode, InstitutionKind, UrbanDensity, WardLandUse, WealthStratum,
};
use super::historical_architectural_styles::ArchitecturalStyle;
use crate::string_enum;
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct SettlementArchitecture {
    /// Dominant/newer/ruling visible architectural tradition.
    pub primary_style: ArchitecturalStyle,
    /// Older/conquered/precursor or secondary blended stratum; always !== primaryStyle when set.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub substrate_style: Option<ArchitecturalStyle>,
    /// Precursor, conquered, or secondary culture responsible for substrateStyle (when applicable).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub substrate_culture_id: Option<u32>,
    pub layering_mode: ArchitectureLayeringMode,
}

string_enum! {
    /// `WARD_CULTURE_TAGS`.
    pub enum WardCultureTag {
        ForeignQuarter = "foreign-quarter",
        CitadelEnclave = "citadel-enclave",
        OldTown = "old-town",
    }
}

/// `cultureTag` / `cultureId` are added after creation, so they come after `pinned`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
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
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub culture_tag: Option<WardCultureTag>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub culture_id: Option<u32>,
}

/// `CONQUEST_SUBSTRATE_KINDS`.
fn conquest_substrate_kinds_has(kind: InstitutionKind) -> bool {
    use InstitutionKind as K;
    matches!(
        kind,
        K::Market
            | K::Bathhouse
            | K::Waterworks
            | K::Theater
            | K::Tavern
            | K::Inn
            | K::Arena
            | K::Granary
            | K::Warehouse
            | K::Caravanserai
            | K::Guildhall
            | K::Manufactory
    )
}

/// `SYNCRETIC_SUBSTRATE_KINDS`.
fn syncretic_substrate_kinds_has(kind: InstitutionKind) -> bool {
    use InstitutionKind as K;
    matches!(kind, K::Market | K::Bathhouse | K::Theater | K::Caravanserai | K::Guildhall | K::Tavern)
}

/// Resolves the architectural style for a settlement landmark/institution under a palimpsest layering mode.
pub fn resolve_landmark_palimpsest_style(
    arch: &SettlementArchitecture,
    kind: InstitutionKind,
    ward: Option<&Ward>,
) -> ArchitecturalStyle {
    let Some(substrate) = arch.substrate_style else { return arch.primary_style };
    if arch.layering_mode == ArchitectureLayeringMode::Native || arch.layering_mode == ArchitectureLayeringMode::ReoccupiedRuin {
        return arch.primary_style;
    }
    let tag = ward.and_then(|w| w.culture_tag);
    if arch.layering_mode == ArchitectureLayeringMode::ConquestOverlay {
        if conquest_substrate_kinds_has(kind)
            && tag != Some(WardCultureTag::CitadelEnclave)
            && (ward.is_none() || tag == Some(WardCultureTag::OldTown) || ward.unwrap().enclosure_rank > 0)
        {
            return substrate;
        }
        return arch.primary_style;
    }
    if arch.layering_mode == ArchitectureLayeringMode::DualCity {
        if tag == Some(WardCultureTag::CitadelEnclave)
            || kind == InstitutionKind::Citadel
            || kind == InstitutionKind::Palace
            || kind == InstitutionKind::Chancellery
        {
            return arch.primary_style;
        }
        return substrate;
    }
    if syncretic_substrate_kinds_has(kind) {
        substrate
    } else {
        arch.primary_style
    }
}

string_enum! {
    pub enum WallTopology {
        Unwalled = "unwalled",
        RingWall = "ring-wall",
        WardWalls = "ward-walls",
        ConcentricRings = "concentric-rings",
    }
}

string_enum! {
    /// `SETTLEMENT_SCALE_BANDS`.
    pub enum SettlementScaleBand {
        Village = "village",
        Town = "town",
        City = "city",
        Metropolis = "metropolis",
    }
}

string_enum! {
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
    if matches!(style, S::Maya | S::Polynesian | S::HillsideBurrow | S::SylvanCanopy | S::NagaAmphibious) {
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
    resolve_seat_and_scale_wall_topology(style, scale_band, options)
}

fn resolve_seat_and_scale_wall_topology(
    style: ArchitecturalStyle,
    scale_band: SettlementScaleBand,
    options: WallTopologyOptions,
) -> WallTopology {
    use ArchitecturalStyle as S;
    use SettlementScaleBand as B;
    let has_seat_or_bluffs = (options.administrative_tier.is_some()
        && options.administrative_tier != Some(AdministrativeTier::None))
        || options.has_bluffs.unwrap_or(false);

    if style == S::SubterraneanHold {
        if scale_band == B::Town {
            return if has_seat_or_bluffs { WallTopology::RingWall } else { WallTopology::Unwalled };
        }
        return if scale_band == B::City { WallTopology::WardWalls } else { WallTopology::ConcentricRings };
    }

    if matches!(style, S::CentralMexican | S::Andean | S::SoutheastAsian | S::EastSouthernAfrican) {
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
        || matches!(style, S::SouthAsian | S::EasternSlavic | S::WestAfrican | S::MedievalEuropean)
    {
        return WallTopology::ConcentricRings;
    }
    WallTopology::WardWalls
}

/// `SACRED_LABELS`: [minor shrine, shrine/temple, major temple] per style.
pub fn sacred_labels(style: ArchitecturalStyle) -> [&'static str; 3] {
    use ArchitecturalStyle as S;
    match style {
        S::GrecoRoman => ["Household Lararium", "Peripteral Temple", "Capitoline Temple"],
        S::MedievalEuropean => ["Wayside Chapel", "Parish Church", "Cathedral"],
        S::NorseScandinavian => ["Hörgr Cairn", "Timber Hof", "Great Hof Sanctuary"],
        S::EasternSlavic => ["Wooden Chapel", "Timber Parish Church", "Sobor Cathedral"],
        S::IslamicPersianate => ["Neighborhood Masjid", "Mosque", "Friday Mosque"],
        S::EgyptianMesopotamian => ["Household Chapel", "Mudbrick Temple", "Ziggurat & Pylon Temple"],
        S::SouthAsian => ["Village Shrine", "Mandapa Temple", "Gopuram Temple"],
        S::SoutheastAsian => ["Spirit House", "Vihara", "Temple-Mountain"],
        S::EastAsian => ["Ancestral Shrine", "Courtyard Temple", "Pagoda Temple"],
        S::Nomadic => ["Ovoo Cairn", "Sacred Ger Shrine", "Khanate Monastic Temple"],
        S::WestAfrican => ["Ancestral Shrine", "Mud-Pillar Sanctuary", "Great Adobe Sanctuary"],
        S::EastSouthernAfrican => ["Lineage Altar", "Stone Shrine", "Conical Tower Sanctuary"],
        S::Mississippian => ["Ancestor Shrine", "Mound Sanctuary", "Platform Mound"],
        S::Puebloan => ["Clan Kiva", "Kiva", "Great Kiva"],
        S::CentralMexican => ["Calpulli Shrine", "Teocalli", "Huey Teocalli Twin-Pyramid"],
        S::Maya => ["Lineage Altar", "Stepped Shrine", "Triadic Pyramid"],
        S::Andean => ["Huaca Shrine", "Sun Shrine", "Coricancha & Ushnu"],
        S::Polynesian => ["Family Marae", "Village Marae", "Tapu Marae / Heiau"],
        S::SubterraneanHold => ["Delving Ancestor Cairn", "Rune Pillar Vault", "Ancestral Greatvault Temple"],
        S::HillsideBurrow => ["Hearth Shrine", "Garden Stone Circle", "Midsummer Green Sanctuary"],
        S::SylvanCanopy => ["Sapling Spirit Bough", "Glade Grove Shrine", "Heart-Tree Sanctuary"],
        S::XianxiaCelestial => ["Waystone Hermit Shrine", "Daoist Cliff Pavilions", "Celestial Jade Guan"],
        S::NagaAmphibious => ["Reef Lotus Shrine", "Tidal Pearl Temple", "Submerged Dragon-Palace Shrine"],
        S::CyclopeanPrimordial => ["Monolith Altar", "Obsidian Stepped Sanctuary", "Titan Brass Ziggurat"],
        S::InsectoidHive => ["Pheromone Cyst", "Resin Brood Chapel", "Queen Spire Cathedral"],
        S::LivingFlora => ["Seedling Bower", "Bloom Canopy Shrine", "World-Root Conservatory"],
        S::ClockworkAutomaton => ["Axiom Pylon", "Harmonic Calibration Hall", "Prime Clockwork Cathedral"],
    }
}
