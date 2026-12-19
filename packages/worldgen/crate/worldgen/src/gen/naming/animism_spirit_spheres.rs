//! Animism spirit spheres types (`SpiritNiche`, `AnimismSpiritSphere`, `SphereEpithets`, `PatronArchetype`) for naming.

use super::deity_epithets::SphereEpithet;

/// `niche` of an animist spirit sphere.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SpiritNiche {
    Riparian,
    Highland,
    Forest,
    Maritime,
    Arid,
    Tundra,
    Steppe,
    Universal,
}

#[derive(Clone, Copy, Debug)]
pub struct AnimismSpiritSphere {
    pub sphere: &'static str,
    pub epithets: &'static [&'static str],
    pub niche: SpiritNiche,
}

pub const ANIMISM_SPIRIT_SPHERES: &[AnimismSpiritSphere] = &[
    AnimismSpiritSphere {
        sphere: "Rivers & Springs",
        epithets: &["Voice of the Current", "Keeper of the Confluence", "Watcher of the Ford"],
        niche: SpiritNiche::Riparian,
    },
    AnimismSpiritSphere {
        sphere: "Peaks & Stone",
        epithets: &["Old Father of Crags", "Warden of the Ridge", "Breath of the Summit"],
        niche: SpiritNiche::Highland,
    },
    AnimismSpiritSphere {
        sphere: "Groves & Roots",
        epithets: &["Heart of the Canopy", "Keeper of the Deep Woods", "Mother of Sap"],
        niche: SpiritNiche::Forest,
    },
    AnimismSpiritSphere {
        sphere: "Tides & Shoals",
        epithets: &["Mistress of the Reef", "Whisper of the Undertow", "Keeper of the Salt-Mist"],
        niche: SpiritNiche::Maritime,
    },
    AnimismSpiritSphere {
        sphere: "Oases & Dunes",
        epithets: &["Keeper of the Wellspring", "Walker of the Salt-Flats", "Voice of the Mirage"],
        niche: SpiritNiche::Arid,
    },
    AnimismSpiritSphere {
        sphere: "Frost & Aurora",
        epithets: &["Keeper of the Hearth-Flame", "Watcher of the Thaw", "Shepherd of the White Wastes"],
        niche: SpiritNiche::Tundra,
    },
    AnimismSpiritSphere {
        sphere: "Sky & Thunder",
        epithets: &["Lord of the Open Sky", "Rider of the Storm", "Voice of the Tallgrass"],
        niche: SpiritNiche::Steppe,
    },
    AnimismSpiritSphere {
        sphere: "Winds & Sky",
        epithets: &["Rider of the Monsoon", "Shepherd of Clouds", "Voice of the Gale"],
        niche: SpiritNiche::Universal,
    },
    AnimismSpiritSphere {
        sphere: "Hearth & Soil",
        epithets: &["Keeper of the Furrow", "Spirit of the Warm Stone", "Guardian of the Loam"],
        niche: SpiritNiche::Universal,
    },
];

#[derive(Clone, Copy, Debug)]
pub struct SphereEpithets {
    pub sphere: &'static str,
    pub epithets: &'static [&'static str],
}

pub const VENERATION_ANCESTOR_SPHERES: &[SphereEpithets] = &[
    SphereEpithets {
        sphere: "First Founders",
        epithets: &["First of the Hearth", "Founder of the Line", "Bearer of the Old Oath"],
    },
    SphereEpithets {
        sphere: "Law & Memory",
        epithets: &["Keeper of the Ledger", "Voice of the Elders", "Witness of Covenants"],
    },
    SphereEpithets {
        sphere: "Craft & Heritage",
        epithets: &["Master of the First Loom", "Shaper of the Old Bronze", "Guide of Apprentices"],
    },
    SphereEpithets { sphere: "Valor & Shield", epithets: &["Warden of the March", "Shield of the Kin", "Bearer of the Banner"] },
    SphereEpithets {
        sphere: "Voyage & Return",
        epithets: &["Guide of the Diaspora", "Lantern of the Road Home", "Navigator of the Forebears"],
    },
];

#[derive(Clone, Copy, Debug)]
pub struct PatronArchetype {
    pub epithet: &'static str,
    pub sphere: &'static str,
    pub coastal: bool,
    pub highland: bool,
}

pub const PATRON_ARCHETYPES: &[PatronArchetype] = &[
    PatronArchetype { epithet: "The Slumbering Leviathan", sphere: "Tides & Deep Oaths", coastal: true, highland: false },
    PatronArchetype { epithet: "The Crowned Wyrm", sphere: "Flame & Tribute", coastal: false, highland: true },
    PatronArchetype { epithet: "The Undying Sovereign", sphere: "Throne & Eternal Law", coastal: false, highland: false },
    PatronArchetype { epithet: "The Bound Titan", sphere: "Stone & Endurance", coastal: false, highland: true },
    PatronArchetype { epithet: "The Amber Colossus", sphere: "Dominion & Fate", coastal: false, highland: false },
    PatronArchetype { epithet: "The Tide-Crowned Oracle", sphere: "Seas & Prophecy", coastal: true, highland: false },
    PatronArchetype { epithet: "The First Ascendant", sphere: "Power & Pilgrimage", coastal: false, highland: false },
];

pub const DISCIPLINE_MASTER_EPITHETS: &[&str] = &[
    "The First Awakened",
    "Keeper of the Quiet Axis",
    "Walker of the Seven Steps",
    "Founder of the Inner Lamp",
    "Master of the Still Meridian",
];

pub const DISCIPLINE_SPHERES: &[&str] =
    &["Stillness & Ascent", "Breath & Discipline", "Insight & Balance", "The Unbroken Path", "Inner Flame & Clarity"];

pub const COMMUNION_ASPECTS: &[SphereEpithet] = &[
    SphereEpithet { epithet: "The First Harmony", sphere: "Shared Mind & Consensus" },
    SphereEpithet { epithet: "The Linking Thread", sphere: "Echo & Bond" },
    SphereEpithet { epithet: "The Still Resonance", sphere: "Memory & Concord" },
    SphereEpithet { epithet: "The Listening Weave", sphere: "Unity & Vigilance" },
];

pub const MYSTERY_COVENANTS: &[SphereEpithet] = &[
    SphereEpithet { epithet: "Keeper of the Seventh Debt", sphere: "Secrets & Bargains" },
    SphereEpithet { epithet: "The Veiled Witness", sphere: "Hidden Oaths & Night" },
    SphereEpithet { epithet: "Warden of the Closed Door", sphere: "Riddles & Passage" },
    SphereEpithet { epithet: "The Salt-Ledger", sphere: "Contracts & Shadows" },
    SphereEpithet { epithet: "The Pale Hour", sphere: "Time & Forbidden Lore" },
];
