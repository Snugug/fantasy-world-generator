//! Port of packages/generator/src/architectural-styles/ward.ts.
//!
//! The spec tables are static data: strings are `&'static str`, arrays `&'static [T]`, and `ward` /
//! `inst` are `const fn`s so the tables are built at compile time.

use crate::core::{
    AdministrativeTier, ArchitecturalStyle, Biome, InstitutionDistribution, InstitutionDomain, InstitutionKind,
    InstitutionScale, ManmadeWaterFeature, SettlementScaleBand, SettlementTerrainFeature, UrbanDensity, WallMaterial,
    WardLandUse, WealthStratum, FANTASY_ARCHITECTURAL_STYLES,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StreetNetworkPattern {
    OrthogonalGrid,
    CardinalWardGrid,
    RadialBurgage,
    CulDeSacTree,
    ProcessionalAxial,
    MandalaConcentric,
    PolycentricCauseway,
    ShorelineRibbon,
    SeasonalRingCamp,
    TerracedContour,
    SubterraneanArterial,
    ArborealCanopyWeb,
    CragBridgeNetwork,
    AmphibiousCanalRings,
    CellularHiveVoronoi,
    PhyllotacticVeinSpiral,
    GeometricGearLattice,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ShorelineConformance {
    QuaysAndBridges,
    StraddleWater,
    SetbackTerraces,
    KampungStilts,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ContourAlignment {
    CutGrid,
    FollowContours,
    IntoCliffFace,
    SummitClusters,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TileAnchorRule {
    /// Whether primary avenues and gates lock onto incoming (lon, lat) route crossings on boundaryPolygon.
    pub snap_axes_to_incoming_routes: bool,
    pub conform_to_shoreline_and_rivers: ShorelineConformance,
    pub contour_alignment: ContourAlignment,
    /// Parcel/building footprint multiplier relative to standard human urban scale (1.0).
    pub footprint_scale_multiplier: f64,
    /// Whether subsurface delves, galleries, or kiva/burrow chambers extend beneath terrain contours.
    pub has_subterranean_layer: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HabitationMode {
    Surface,
    Subterranean,
    Burrow,
    Canopy,
    Amphibious,
    MobileCamp,
    BioHive,
    LivingFlora,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum KinshipStructure {
    Nuclear,
    ExtendedClan,
    Communal,
    EusocialBrood,
    Symbiotic,
}

/// `HabitatPreference.elevationPreference`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ElevationPreference {
    Lowland,
    Highland,
    Any,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct HabitatPreference {
    pub preferred_biomes: &'static [Biome],
    pub elevation_preference: ElevationPreference,
    pub coastal_affinity: f64,
    pub river_affinity: f64,
    pub forest_affinity: f64,
}

/// `WardSpatialScoring`: biases in [-1, 1].
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct WardSpatialScoring {
    /// Center vs. fringe preference (+1 = urban core, -1 = outer fringe).
    pub center_bias: f64,
    /// Adjacency to the style's primary plaza/forum/ritual ground.
    pub plaza_bias: f64,
    /// Proximity to fortification perimeter or settlement boundary edge.
    pub wall_edge_bias: f64,
    /// Proximity to coastline, rivers, canals, or tidal basins.
    pub water_bias: f64,
    /// Preference for high relief, bluffs, crags, or subterranean depth (-1).
    pub elevation_bias: f64,
    /// Alignment with incoming overland or water route corridors.
    pub route_approach_bias: f64,
}

/// `WardPlacementRule extends WardSpatialScoring`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct WardPlacementRule {
    pub land_use: WardLandUse,
    pub name_template: &'static str,
    pub min_scale_band: SettlementScaleBand,
    pub density: UrbanDensity,
    pub typical_wealth: WealthStratum,
    pub center_bias: f64,
    pub plaza_bias: f64,
    pub wall_edge_bias: f64,
    pub water_bias: f64,
    pub elevation_bias: f64,
    pub route_approach_bias: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SiteCondition {
    CoastalOrRiver,
    WetlandOrCanal,
    AridOrBluffs,
    CaravanCrossroads,
    CapitalOnly,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SignatureInstitutionRule {
    pub kind: InstitutionKind,
    pub domain: InstitutionDomain,
    pub min_scale_band: SettlementScaleBand,
    pub default_scale: InstitutionScale,
    pub distribution: InstitutionDistribution,
    pub site_condition: Option<SiteCondition>,
}

/// `ArchitecturalStyleSpec.category`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StyleCategory {
    Historical,
    Fantasy,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ArchitecturalStyleSpec {
    pub style: ArchitecturalStyle,
    pub category: StyleCategory,
    pub display_name: &'static str,
    pub street_pattern: StreetNetworkPattern,
    pub tile_anchor: TileAnchorRule,
    pub habitation_mode: HabitationMode,
    pub kinship_structure: KinshipStructure,
    pub wall_material: WallMaterial,
    pub inequality_modifier: f64,
    pub habitat_preference: HabitatPreference,
    pub wards: &'static [WardPlacementRule],
    pub signature_institutions: &'static [SignatureInstitutionRule],
    pub citations: &'static [&'static str],
}

#[derive(Clone, Debug)]
pub struct SignatureInstitutionContext<'a> {
    pub scale_band: SettlementScaleBand,
    pub terrain_features: &'a [SettlementTerrainFeature],
    pub water_features: &'a [ManmadeWaterFeature],
    pub biome: Biome,
    pub administrative_tier: Option<AdministrativeTier>,
}

/// `SCALE_BAND_RANK[band]`.
pub const fn scale_band_rank(band: SettlementScaleBand) -> u32 {
    match band {
        SettlementScaleBand::Village => 0,
        SettlementScaleBand::Town => 1,
        SettlementScaleBand::City => 2,
        SettlementScaleBand::Metropolis => 3,
    }
}

/// `INSTITUTION_DOMAIN_BY_KIND[kind]`.
const fn institution_domain_by_kind(kind: InstitutionKind) -> InstitutionDomain {
    use InstitutionKind as K;
    match kind {
        K::Palace | K::Parliament | K::TownHall | K::Chancellery | K::Courthouse | K::Treasury | K::Mint | K::Embassy
        | K::Prison | K::Granary | K::Park | K::Garden | K::Plaza | K::Racecourse | K::Arena | K::Theater
        | K::Bathhouse | K::Waterworks => InstitutionDomain::Civic,
        K::Guardhouse | K::Barracks | K::Armory | K::NavalYard | K::Citadel => InstitutionDomain::Military,
        K::Shrine | K::Temple | K::Monastery | K::Necropolis => InstitutionDomain::Religious,
        K::School | K::Scriptorium | K::Library | K::Archive | K::Academy | K::University | K::Observatory
        | K::ArcaneSpire => InstitutionDomain::Education,
        K::Market | K::Guildhall | K::Bank | K::CustomsHouse | K::Warehouse | K::Caravanserai | K::Harbor | K::Tavern
        | K::Inn | K::Manufactory | K::Mill | K::Bakery | K::Brewery | K::Distillery | K::Smithy | K::Tannery
        | K::Kiln | K::Carpenter | K::Tailor | K::Jeweler | K::GeneralStore | K::Glassworks | K::Stonemason
        | K::PaperMill | K::RailStation | K::Skyport | K::TeleportationCircle => InstitutionDomain::Commercial,
    }
}

/// `FANTASY_STYLE_SET.has(style)`.
pub fn fantasy_style_set_has(style: ArchitecturalStyle) -> bool {
    FANTASY_ARCHITECTURAL_STYLES.contains(&style)
}

/// The `biases` argument of `ward` with every bias given (absent biases are 0 in the TS).
pub const fn biases(
    center_bias: f64,
    plaza_bias: f64,
    wall_edge_bias: f64,
    water_bias: f64,
    elevation_bias: f64,
    route_approach_bias: f64,
) -> WardSpatialScoring {
    WardSpatialScoring { center_bias, plaza_bias, wall_edge_bias, water_bias, elevation_bias, route_approach_bias }
}

pub const fn ward(
    land_use: WardLandUse,
    name_template: &'static str,
    min_scale_band: SettlementScaleBand,
    density: UrbanDensity,
    typical_wealth: WealthStratum,
    b: WardSpatialScoring,
) -> WardPlacementRule {
    WardPlacementRule {
        land_use,
        name_template,
        min_scale_band,
        density,
        typical_wealth,
        center_bias: b.center_bias,
        plaza_bias: b.plaza_bias,
        wall_edge_bias: b.wall_edge_bias,
        water_bias: b.water_bias,
        elevation_bias: b.elevation_bias,
        route_approach_bias: b.route_approach_bias,
    }
}

pub const fn inst(
    kind: InstitutionKind,
    min_scale_band: SettlementScaleBand,
    default_scale: InstitutionScale,
    distribution: InstitutionDistribution,
    site_condition: Option<SiteCondition>,
) -> SignatureInstitutionRule {
    SignatureInstitutionRule {
        kind,
        domain: institution_domain_by_kind(kind),
        min_scale_band,
        default_scale,
        distribution,
        site_condition,
    }
}

pub fn is_scale_at_least(current: SettlementScaleBand, minimum: SettlementScaleBand) -> bool {
    scale_band_rank(current) >= scale_band_rank(minimum)
}
