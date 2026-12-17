//! Deity epithets, dualist pairs, pantheon spheres and lesser-deity templates (the naming tables
//! `generate_deity_set` draws from).

pub const MONOTHEISM_EPITHETS: &[&str] = &[
    "The Eternal One",
    "Maker of All",
    "The Undivided Light",
    "Sovereign of Heaven & Earth",
    "The All-Seeing",
    "First & Last",
];

pub const PANTHEISM_EPITHETS: &[&str] =
    &["The World-Soul", "Spirit of All Things", "The Living Cosmos", "Breath of Nature", "The Boundless Whole"];

/// `{ sphere, epithet }`.
#[derive(Clone, Copy, Debug)]
pub struct SphereEpithet {
    pub sphere: &'static str,
    pub epithet: &'static str,
}

pub const DUALISM_PAIRS: &[[SphereEpithet; 2]] = &[
    [
        SphereEpithet { sphere: "Light & Order", epithet: "Lord of the Dawn" },
        SphereEpithet { sphere: "Dark & Chaos", epithet: "Keeper of the Abyss" },
    ],
    [
        SphereEpithet { sphere: "Sky & Truth", epithet: "The Radiant Arbiter" },
        SphereEpithet { sphere: "Earth & Mystery", epithet: "The Hidden Weaver" },
    ],
    [
        SphereEpithet { sphere: "Creation & Flame", epithet: "The Flame-Bringer" },
        SphereEpithet { sphere: "Decay & Ash", epithet: "The Ash-Reaper" },
    ],
    [
        SphereEpithet { sphere: "Solar Law", epithet: "Warden of Day" },
        SphereEpithet { sphere: "Lunar Tide", epithet: "Warden of Night" },
    ],
];

pub const SUPREME_POLYTHEISM_EPITHETS: &[&str] = &[
    "Sovereign of the Firmament",
    "Crown of the Heavens",
    "First Among the Gods",
    "High Arbiter of Fate",
    "Warden of the High Throne",
];

pub const SUPREME_POLYTHEISM_SPHERES: &[&str] =
    &["Sky, Sovereignty & Fate", "Heavens & Cosmic Order", "Crown, Thunder & Destiny"];

pub const PANTHEON_SPHERES: &[&str] = &[
    "Seas & Storms",
    "Harvest & Hearth",
    "Forge & Earth",
    "Sun & Law",
    "Hunt & Wilds",
    "Moon & Memory",
    "Trade & Roads",
    "Lore & Stars",
];

#[derive(Clone, Copy, Debug)]
pub struct SphereTemplate {
    pub names: &'static [&'static str],
    pub epithets: &'static [&'static str],
}

/// `LESSER_DEITY_TEMPLATES[sphere]`.
pub fn lesser_deity_template(sphere: &str) -> Option<SphereTemplate> {
    Some(match sphere {
        "Seas & Storms" => SphereTemplate {
            names: &["The Salt Sovereign", "The Gale-Strider", "The Deep Mother", "The Tempest Stag"],
            epithets: &["Lord of Tempest & Tide", "Watcher of the Shoals", "Mistress of the Monsoon"],
        },
        "Harvest & Hearth" => SphereTemplate {
            names: &["The Golden Sheaf", "The Hearth-Keeper", "The Green Mother", "The Amber Sickle"],
            epithets: &["Lady of Grain & Ember", "Patron of Granaries", "Keeper of the Warm Fire"],
        },
        "Forge & Earth" => SphereTemplate {
            names: &["The Iron Anvil", "The Deep Smith", "The Stone Shaper", "The Copper Hammer"],
            epithets: &["Master of Ore & Kiln", "Warden of the Mountain Roots", "Patron of Masons"],
        },
        "Sun & Law" => SphereTemplate {
            names: &["The Radiant Scales", "The Dawn Arbiter", "The Brazen Spear", "The Sun-Judge"],
            epithets: &["Herald of Noon & Oaths", "Keeper of Just Measure", "Light of the High Court"],
        },
        "Hunt & Wilds" => SphereTemplate {
            names: &["The Silver Stag", "The Thorn Hound", "The Arrow-Swift", "The Forest Stalker"],
            epithets: &["Tracker of the Deep Woods", "Lady of the Bough & Bow", "Warden of Untamed Beasts"],
        },
        "Moon & Memory" => SphereTemplate {
            names: &["The Pale Crescent", "The Night Weaver", "The Silver Lantern", "The Dreaming Owl"],
            epithets: &["Keeper of Forgotten Names", "Watcher of Sleep & Tides", "Mistress of Quiet Hours"],
        },
        "Trade & Roads" => SphereTemplate {
            names: &["The Brass Compass", "The Wayfarer", "The Coin-Bearer", "The Crossroads Fox"],
            epithets: &["Patron of Caravans & Ports", "Warden of Milestones", "Keeper of Fair Bargains"],
        },
        "Lore & Stars" => SphereTemplate {
            names: &["The Starlit Owl", "The Astrolabe", "The Chronicler", "The Ink-Feather"],
            epithets: &["Weaver of Constellations", "Keeper of Scrolls & Signs", "Guide of Scholars"],
        },
        _ => return None,
    })
}
