//! Port of packages/generator/src/city/style-profiles/building-archetype.ts.

use crate::core::CityBuildingKind;
use fmg_js::js_string_enum;

js_string_enum! {
    pub enum BuildingArchetype {
        CourtyardInsula = "courtyard-insula",
        BurgageRibbon = "burgage-ribbon",
        TimberLonghouse = "timber-longhouse",
        SlavicIzba = "slavic-izba",
        MahallaCourtyard = "mahalla-courtyard",
        MudbrickCompound = "mudbrick-compound",
        MandapaBlock = "mandapa-block",
        StiltKampung = "stilt-kampung",
        SiheyuanWard = "siheyuan-ward",
        GerTent = "ger-tent",
        BancoCompound = "banco-compound",
        StoneKraal = "stone-kraal",
        MoundCabin = "mound-cabin",
        TerracedRoomblock = "terraced-roomblock",
        CalpulliCourtyard = "calpulli-courtyard",
        PatioGroup = "patio-group",
        KanchaCompound = "kancha-compound",
        HalePavilion = "hale-pavilion",
        VaultedHall = "vaulted-hall",
        TurfSmial = "turf-smial",
        CanopyDeck = "canopy-deck",
        CragPavilion = "crag-pavilion",
        LotusCourt = "lotus-court",
        CyclopeanMonolith = "cyclopean-monolith",
        HiveHex = "hive-hex",
        FloraPod = "flora-pod",
        ClockworkGear = "clockwork-gear",
    }
}

js_string_enum! {
    pub enum PlazaShape {
        Rect = "rect",
        Square = "square",
        Circle = "circle",
        Octagon = "octagon",
        Trapezoid = "trapezoid",
        Oval = "oval",
    }
}

js_string_enum! {
    pub enum WallShape {
        Octagon = "octagon",
        Organic = "organic",
        Semicircle = "semicircle",
        Rect = "rect",
        ConcentricCircle = "concentric-circle",
        Polygon = "polygon",
    }
}

js_string_enum! {
    pub enum SubsurfaceFlavor {
        None = "none",
        Kiva = "kiva",
        Delve = "delve",
        Burrow = "burrow",
        Brood = "brood",
        Conduit = "conduit",
    }
}

js_string_enum! {
    pub enum WaterworksFlavor {
        None = "none",
        Aqueduct = "aqueduct",
        Moat = "moat",
        Baray = "baray",
        Stepwell = "stepwell",
        Chinampa = "chinampa",
        Aguada = "aguada",
        Tidal = "tidal",
        Sap = "sap",
        Millpond = "millpond",
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct CityStyleProfile {
    pub archetype: BuildingArchetype,
    pub building_kind: CityBuildingKind,
    pub block_size_m: f64,
    pub arterial_width_m: f64,
    pub secondary_width_m: f64,
    pub alley_width_m: f64,
    pub bldg_min_w: f64,
    pub bldg_max_w: f64,
    pub bldg_min_d: f64,
    pub bldg_max_d: f64,
    pub courtyard_prob: f64,
    pub density_factor: f64,
    pub jitter: f64,
    pub plaza_shape: PlazaShape,
    pub wall_shape: WallShape,
    pub subsurface_flavor: SubsurfaceFlavor,
    pub waterworks_flavor: WaterworksFlavor,
    pub emit_urban_pad: bool,
}
