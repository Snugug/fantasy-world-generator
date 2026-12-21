//! Canonical 49-layer studio registry (`StudioLayerId`) in exact draw order, `u64` visibility
//! bitmask helpers, and analytical SDF cartographic marker codepoints matching
//! `packages/tiles/src/sdf-atlas/`.

use crate::bakeoff_tiles::RANK_MARKER_CHARS;

/// Total number of studio map layers (raster + polygon + line + symbol = 49).
pub const STUDIO_LAYER_COUNT: usize = 49;

/// Analytical SDF volcano marker codepoints (`packages/tiles/src/sdf-atlas/render-rank-marker-glyph.ts`).
pub const VOLCANO_ACTIVE_CHAR: char = '\u{E004}';
pub const VOLCANO_DORMANT_CHAR: char = '\u{E005}';

/// Analytical SDF rural site marker codepoints indexed by `category - 40`:
/// `[40 agriculture, 41 orchard, 42 livestock, 43 mining/quarry, 44 rural industry]`.
pub const RURAL_SITE_MARKER_CHARS: [char; 5] = [
    '\u{E006}',
    '\u{E007}',
    '\u{E008}',
    '\u{E009}',
    '\u{E00A}',
];

/// Analytical SDF natural landmark marker codepoints indexed by `category - 60`:
/// `[60 peak, 61 forest, 62 lake, 63 waterfall]`.
pub const NATURAL_MARKER_CHARS: [char; 4] = [
    '\u{E020}',
    '\u{E021}',
    '\u{E022}',
    '\u{E023}',
];

/// All 15 analytical SDF cartographic marker codepoints (ranks, volcanoes, rural sites, landmarks).
pub const ALL_MARKER_CHARS: [char; 15] = [
    RANK_MARKER_CHARS[0],
    RANK_MARKER_CHARS[1],
    RANK_MARKER_CHARS[2],
    RANK_MARKER_CHARS[3],
    VOLCANO_ACTIVE_CHAR,
    VOLCANO_DORMANT_CHAR,
    RURAL_SITE_MARKER_CHARS[0],
    RURAL_SITE_MARKER_CHARS[1],
    RURAL_SITE_MARKER_CHARS[2],
    RURAL_SITE_MARKER_CHARS[3],
    RURAL_SITE_MARKER_CHARS[4],
    NATURAL_MARKER_CHARS[0],
    NATURAL_MARKER_CHARS[1],
    NATURAL_MARKER_CHARS[2],
    NATURAL_MARKER_CHARS[3],
];

/// Strongly-typed identifier for all 49 studio layers in exact bottom-to-top draw order.
#[repr(u8)]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum StudioLayerId {
    MapOcean = 0,
    Landmass = 1,
    HypsometricTint = 2,
    Biomes = 3,
    Polities = 4,
    Provinces = 5,
    Municipalities = 6,
    Religions = 7,
    Languages = 8,
    Cultures = 9,
    LandUse = 10,
    SeismicZones = 11,
    Terrain = 12,
    CityGround = 13,
    CityRailGround = 14,
    Lakes = 15,
    Rivers = 16,
    RiverWater = 17,
    RiverBars = 18,
    CityWater = 19,
    Waterfalls = 20,
    MunicipalityBorders = 21,
    ProvinceBorders = 22,
    Borders = 23,
    FaultLines = 24,
    CityStreets = 25,
    Routes = 26,
    CityRailTracks = 27,
    Rails = 28,
    RailServices = 29,
    Airships = 30,
    Teleportation = 31,
    Coastlines = 32,
    MapFrame = 33,
    CityWalls = 34,
    CityBuildings = 35,
    CityDetails = 36,
    CityRailDetails = 37,
    MunicipalityLabels = 38,
    ProvinceLabels = 39,
    NaturalLandmarks = 40,
    Volcanoes = 41,
    WaterfallLabels = 42,
    CountryLabels = 43,
    Cells = 44,
    CityLabels = 45,
    CityMicroLabels = 46,
    MinesQuarries = 47,
    RuralSites = 48,
}

impl StudioLayerId {
    pub const ALL: [StudioLayerId; STUDIO_LAYER_COUNT] = [
        Self::MapOcean, Self::Landmass, Self::HypsometricTint, Self::Biomes, Self::Polities,
        Self::Provinces, Self::Municipalities, Self::Religions, Self::Languages, Self::Cultures,
        Self::LandUse, Self::SeismicZones, Self::Terrain, Self::CityGround, Self::CityRailGround,
        Self::Lakes, Self::Rivers, Self::RiverWater, Self::RiverBars, Self::CityWater,
        Self::Waterfalls, Self::MunicipalityBorders, Self::ProvinceBorders, Self::Borders, Self::FaultLines,
        Self::CityStreets, Self::Routes, Self::CityRailTracks, Self::Rails, Self::RailServices,
        Self::Airships, Self::Teleportation, Self::Coastlines, Self::MapFrame, Self::CityWalls,
        Self::CityBuildings, Self::CityDetails, Self::CityRailDetails, Self::MunicipalityLabels, Self::ProvinceLabels,
        Self::NaturalLandmarks, Self::Volcanoes, Self::WaterfallLabels, Self::CountryLabels, Self::Cells,
        Self::CityLabels, Self::CityMicroLabels, Self::MinesQuarries, Self::RuralSites,
    ];

    #[inline]
    pub const fn index(self) -> usize {
        self as usize
    }

    #[inline]
    pub const fn bit(self) -> u64 {
        1u64 << (self as u32)
    }

    #[allow(clippy::should_implement_trait)]
    pub fn from_str(s: &str) -> Option<Self> {
        match s {
            "map-ocean" => Some(Self::MapOcean),
            "landmass" => Some(Self::Landmass),
            "hypsometric-tint" => Some(Self::HypsometricTint),
            "biomes" => Some(Self::Biomes),
            "polities" => Some(Self::Polities),
            "provinces" => Some(Self::Provinces),
            "municipalities" => Some(Self::Municipalities),
            "religions" => Some(Self::Religions),
            "languages" => Some(Self::Languages),
            "cultures" => Some(Self::Cultures),
            "land-use" => Some(Self::LandUse),
            "seismic-zones" => Some(Self::SeismicZones),
            "terrain" => Some(Self::Terrain),
            "city-ground" => Some(Self::CityGround),
            "city-rail-ground" => Some(Self::CityRailGround),
            "lakes" => Some(Self::Lakes),
            "rivers" => Some(Self::Rivers),
            "river-water" => Some(Self::RiverWater),
            "river-bars" => Some(Self::RiverBars),
            "city-water" => Some(Self::CityWater),
            "waterfalls" => Some(Self::Waterfalls),
            "municipality-borders" => Some(Self::MunicipalityBorders),
            "province-borders" => Some(Self::ProvinceBorders),
            "borders" => Some(Self::Borders),
            "fault-lines" => Some(Self::FaultLines),
            "city-streets" => Some(Self::CityStreets),
            "routes" => Some(Self::Routes),
            "city-rail-tracks" => Some(Self::CityRailTracks),
            "rails" => Some(Self::Rails),
            "rail-services" => Some(Self::RailServices),
            "airships" => Some(Self::Airships),
            "teleportation" => Some(Self::Teleportation),
            "coastlines" => Some(Self::Coastlines),
            "map-frame" => Some(Self::MapFrame),
            "city-walls" => Some(Self::CityWalls),
            "city-buildings" => Some(Self::CityBuildings),
            "city-details" => Some(Self::CityDetails),
            "city-rail-details" => Some(Self::CityRailDetails),
            "municipality-labels" => Some(Self::MunicipalityLabels),
            "province-labels" => Some(Self::ProvinceLabels),
            "natural-landmarks" => Some(Self::NaturalLandmarks),
            "volcanoes" => Some(Self::Volcanoes),
            "waterfall-labels" => Some(Self::WaterfallLabels),
            "country-labels" => Some(Self::CountryLabels),
            "cells" => Some(Self::Cells),
            "city-labels" => Some(Self::CityLabels),
            "city-micro-labels" => Some(Self::CityMicroLabels),
            "mines-quarries" => Some(Self::MinesQuarries),
            "rural-sites" => Some(Self::RuralSites),
            _ => None,
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::MapOcean => "map-ocean",
            Self::Landmass => "landmass",
            Self::HypsometricTint => "hypsometric-tint",
            Self::Biomes => "biomes",
            Self::Polities => "polities",
            Self::Provinces => "provinces",
            Self::Municipalities => "municipalities",
            Self::Religions => "religions",
            Self::Languages => "languages",
            Self::Cultures => "cultures",
            Self::LandUse => "land-use",
            Self::SeismicZones => "seismic-zones",
            Self::Terrain => "terrain",
            Self::CityGround => "city-ground",
            Self::CityRailGround => "city-rail-ground",
            Self::Lakes => "lakes",
            Self::Rivers => "rivers",
            Self::RiverWater => "river-water",
            Self::RiverBars => "river-bars",
            Self::CityWater => "city-water",
            Self::Waterfalls => "waterfalls",
            Self::MunicipalityBorders => "municipality-borders",
            Self::ProvinceBorders => "province-borders",
            Self::Borders => "borders",
            Self::FaultLines => "fault-lines",
            Self::CityStreets => "city-streets",
            Self::Routes => "routes",
            Self::CityRailTracks => "city-rail-tracks",
            Self::Rails => "rails",
            Self::RailServices => "rail-services",
            Self::Airships => "airships",
            Self::Teleportation => "teleportation",
            Self::Coastlines => "coastlines",
            Self::MapFrame => "map-frame",
            Self::CityWalls => "city-walls",
            Self::CityBuildings => "city-buildings",
            Self::CityDetails => "city-details",
            Self::CityRailDetails => "city-rail-details",
            Self::MunicipalityLabels => "municipality-labels",
            Self::ProvinceLabels => "province-labels",
            Self::NaturalLandmarks => "natural-landmarks",
            Self::Volcanoes => "volcanoes",
            Self::WaterfallLabels => "waterfall-labels",
            Self::CountryLabels => "country-labels",
            Self::Cells => "cells",
            Self::CityLabels => "city-labels",
            Self::CityMicroLabels => "city-micro-labels",
            Self::MinesQuarries => "mines-quarries",
            Self::RuralSites => "rural-sites",
        }
    }
}
