//! Port of packages/generator/src/namebases/clone-namebase.ts.
//!
//! The built-in namebases are static `NamebaseDef`s (their string unions kept as their JS strings);
//! `clone_namebase` builds the world-state `Namebase` exactly as the TS clone does.

use super::default_namebases_1::DEFAULT_NAMEBASES_1;
use super::default_namebases_2::DEFAULT_NAMEBASES_2;
use super::default_namebases_3::DEFAULT_NAMEBASES_3;
use super::default_namebases_4::DEFAULT_NAMEBASES_4;
use super::default_namebases_5::DEFAULT_NAMEBASES_5;
use super::default_namebases_6::DEFAULT_NAMEBASES_6;
use crate::core::{ArchitecturalStyle, Namebase, PolityRegime, StateSuffixRule};
use fmg_js::JsObject;

/// A built-in `StateSuffixRule`.
#[derive(Clone, Copy, Debug)]
pub struct StateSuffixRuleDef {
    pub suffix: &'static str,
    pub weight: Option<f64>,
    pub regimes: Option<&'static [&'static str]>,
}

/// A built-in `Namebase` (`regimeTitles` in its literal key order; a `None` title list is an
/// `undefined` value).
#[derive(Clone, Copy, Debug)]
pub struct NamebaseDef {
    pub id: &'static str,
    pub name: &'static str,
    pub architectural_style_hint: Option<&'static str>,
    pub words: &'static [&'static str],
    pub min_length: u32,
    pub max_length: u32,
    pub repeatable_letters: &'static str,
    pub state_suffix_rules: &'static [StateSuffixRuleDef],
    pub regime_titles: &'static [(&'static str, Option<&'static [&'static str]>)],
    pub pinned: Option<bool>,
}

/// `DEFAULT_NAMEBASES` = `[...DEFAULT_NAMEBASES_1, ..., ...DEFAULT_NAMEBASES_7]`.
pub fn default_namebases() -> impl Iterator<Item = &'static NamebaseDef> {
    DEFAULT_NAMEBASES_1
        .iter()
        .chain(DEFAULT_NAMEBASES_2)
        .chain(DEFAULT_NAMEBASES_3)
        .chain(DEFAULT_NAMEBASES_4)
        .chain(DEFAULT_NAMEBASES_5)
        .chain(DEFAULT_NAMEBASES_6)
        .chain(DEFAULT_NAMEBASES_7)
}

/// Deep-clones a single built-in namebase into the world-state `Namebase`.
pub fn clone_namebase(base: &NamebaseDef) -> Namebase {
    let mut cloned_titles: JsObject<Vec<String>> = JsObject::new();
    for (regime, titles) in base.regime_titles {
        if let Some(titles) = titles {
            cloned_titles.insert(regime, titles.iter().map(|s| s.to_string()).collect());
        }
    }
    Namebase {
        id: base.id.to_string(),
        name: base.name.to_string(),
        architectural_style_hint: base
            .architectural_style_hint
            .map(|s| ArchitecturalStyle::from_js(s).unwrap_or_else(|| panic!("unknown architectural style {s}"))),
        words: base.words.iter().map(|s| s.to_string()).collect(),
        min_length: base.min_length,
        max_length: base.max_length,
        repeatable_letters: base.repeatable_letters.to_string(),
        state_suffix_rules: base
            .state_suffix_rules
            .iter()
            .map(|rule| StateSuffixRule {
                suffix: rule.suffix.to_string(),
                weight: rule.weight,
                regimes: rule.regimes.map(|rs| {
                    rs.iter().map(|r| PolityRegime::from_js(r).unwrap_or_else(|| panic!("unknown regime {r}"))).collect()
                }),
            })
            .collect(),
        regime_titles: cloned_titles,
        pinned: base.pinned,
    }
}

/// `getBuiltInNamebase(id)`: the built-in namebase `id`, falling back to the first.
pub fn get_built_in_namebase(id: &str) -> &'static NamebaseDef {
    default_namebases().find(|nb| nb.id == id).unwrap_or(&DEFAULT_NAMEBASES_1[0])
}

/// `cloneBuiltInNamebases()`.
pub fn clone_built_in_namebases() -> Vec<Namebase> {
    default_namebases().map(clone_namebase).collect()
}

/// `getNamebasesForStyle(style)`: the built-in namebases hinting `style` (always >= 1).
pub fn get_namebases_for_style(style: ArchitecturalStyle) -> Vec<&'static NamebaseDef> {
    let matches: Vec<&'static NamebaseDef> =
        default_namebases().filter(|nb| nb.architectural_style_hint == Some(style.as_str())).collect();
    if !matches.is_empty() {
        matches
    } else {
        vec![&DEFAULT_NAMEBASES_1[0]]
    }
}

pub const DEFAULT_NAMEBASES_7: &[NamebaseDef] = &[
    NamebaseDef {
        id: "abyssal-naga",
        name: "Abyssal Naga",
        architectural_style_hint: Some("naga-amphibious"),
        words: &["sshaal", "vashara", "thalassa", "sirenna", "mirela", "nereis", "kassara", "zhalis", "shalor", "issara", "oshira", "vessal", "naushara", "tidalon", "coralla", "pelagia", "marisul", "syphira", "lissara", "ashala", "koraia", "vyrissa", "sshira", "zulassa", "charyba", "nereva", "shalaris", "tashal", "ossara", "kallisa", "maelora", "syrassa", "vassira", "ulmaris", "nissala", "thassor", "shirena", "kassor", "yssara", "drassil", "phalassa", "sshor", "veylara", "corael", "zashal", "lassira", "oshalis", "marassa", "ssalis", "tethyra", "calyss", "vorassa"],
        min_length: 4,
        max_length: 12,
        repeatable_letters: "aelnors",
        state_suffix_rules: &[
            StateSuffixRuleDef { suffix: "liss", weight: Some(3.0), regimes: Some(&["monarchy", "magocracy"]) },
            StateSuffixRuleDef { suffix: "thal", weight: Some(3.0), regimes: Some(&["theocracy", "stratocracy"]) },
            StateSuffixRuleDef { suffix: "mar", weight: Some(2.0), regimes: Some(&["oligarchy", "republic"]) },
            StateSuffixRuleDef { suffix: "reef", weight: Some(2.0), regimes: Some(&["confederation"]) },
            StateSuffixRuleDef { suffix: "ia", weight: Some(1.0), regimes: None },
        ],
        regime_titles: &[
            ("monarchy", Some(&["Coral Matriarchy", "Abyssal Throne", "Pearl-Crown Empire"])),
            ("republic", Some(&["Tide-Pool Assembly", "Lagoon Commonwealth", "Siren Concord"])),
            ("oligarchy", Some(&["Pearl-Vault Syndicate", "Current-Merchant Council", "Reef Guildry"])),
            ("theocracy", Some(&["Deep-Trench Temple", "Leviathan Covenant", "Tidal Lotus See"])),
            ("magocracy", Some(&["Tide-Weaver Conclave", "Abyssal Pearl Circle", "Maelstrom Spire"])),
            ("stratocracy", Some(&["Trident Vanguard", "Riptide Legion", "Sunken Citadel"])),
            ("confederation", Some(&["Atoll-Reef League", "Estuary Confederation", "Seven-Currents Pact"])),
        ],
        pinned: None,
    },
    NamebaseDef {
        id: "primordial-titan",
        name: "Primordial Titan",
        architectural_style_hint: Some("cyclopean-primordial"),
        words: &["okeanos", "hyperion", "kronos", "thalasson", "brontes", "arges", "steropes", "aigaion", "porphyr", "typhon", "ophion", "kottos", "gygas", "krios", "koios", "iapetos", "menoitios", "tethys", "theia", "phoebe", "mnemos", "atlan", "boreas", "notos", "zephyros", "euros", "pyros", "lithos", "basaltos", "megalos", "kolossos", "goliath", "talos", "antaios", "alkyon", "enkelad", "mimas", "pallas", "damas", "polybot", "ephialt", "acheron", "phlegeth", "kokytos", "tartar", "erebos", "uranos", "pontus", "nereus", "thaumas", "kratos", "thraxon"],
        min_length: 4,
        max_length: 12,
        repeatable_letters: "aelnorst",
        state_suffix_rules: &[
            StateSuffixRuleDef { suffix: "os", weight: Some(3.0), regimes: Some(&["monarchy", "stratocracy"]) },
            StateSuffixRuleDef { suffix: "olith", weight: Some(3.0), regimes: Some(&["theocracy", "magocracy"]) },
            StateSuffixRuleDef { suffix: "gard", weight: Some(2.0), regimes: Some(&["oligarchy"]) },
            StateSuffixRuleDef { suffix: "land", weight: Some(2.0), regimes: Some(&["republic", "confederation"]) },
            StateSuffixRuleDef { suffix: "ia", weight: Some(1.0), regimes: None },
        ],
        regime_titles: &[
            ("monarchy", Some(&["Colossus Throne", "Brass Imperium", "Titan Sovereignty"])),
            ("republic", Some(&["Monolith Assembly", "Cyclopean Commonwealth", "Stone-Pillar Forum"])),
            ("oligarchy", Some(&["Obsidian-Forge Lords", "Bronze-Vault Council", "Titan Patriciate"])),
            ("theocracy", Some(&["Ziggurat Covenant", "Sun-Anvil Sanctuary", "Primordial Altar"])),
            ("magocracy", Some(&["Star-Basalt Conclave", "Earth-Shaker Circle", "Brazen Observatory"])),
            ("stratocracy", Some(&["Brazen Legion", "Colossal Phalanx", "Thunder-Hammer Host"])),
            ("confederation", Some(&["Monolith League", "Seven-Pillars Compact", "Basalt Confederation"])),
        ],
        pinned: None,
    },
    NamebaseDef {
        id: "chitin-hive",
        name: "Chitin Hive-Swarm",
        architectural_style_hint: Some("insectoid-hive"),
        words: &["kzzak", "tzik", "krax", "zikra", "chitak", "skrit", "kzarr", "tzak", "vexil", "zorik", "krik", "skitz", "tzil", "xikra", "krazz", "ziktar", "chikra", "skarr", "kzzil", "tzok", "vrak", "zilak", "kzik", "skritt", "chraz", "tzikra", "xorak", "krakz", "zikri", "skilak", "kztar", "tzzak", "vzik", "zkar", "chitil", "krix", "skzor", "tzakil", "xiktar", "krask", "zikzol", "kzzor", "tzirk", "vskit", "zorak", "chask", "krilak", "skrik", "tzikor", "xazik", "kzzit", "zkrak", "chakz"],
        min_length: 4,
        max_length: 10,
        repeatable_letters: "kzlrt",
        state_suffix_rules: &[
            StateSuffixRuleDef { suffix: "hive", weight: Some(4.0), regimes: Some(&["monarchy", "theocracy", "oligarchy"]) },
            StateSuffixRuleDef { suffix: "swarm", weight: Some(3.0), regimes: Some(&["stratocracy", "confederation"]) },
            StateSuffixRuleDef { suffix: "spire", weight: Some(2.0), regimes: Some(&["magocracy"]) },
            StateSuffixRuleDef { suffix: "nest", weight: Some(2.0), regimes: Some(&["republic"]) },
            StateSuffixRuleDef { suffix: "ia", weight: Some(1.0), regimes: None },
        ],
        regime_titles: &[
            ("monarchy", Some(&["Hive-Matriarchy", "Brood-Swarm", "Queen-Spire"])),
            ("republic", Some(&["Pheromone Concord", "Drone Assembly", "Carapace Commons"])),
            ("oligarchy", Some(&["Chitin-Dominion", "Caste Synod", "Mandible Council"])),
            ("theocracy", Some(&["Royal-Jelly Covenant", "Spire-Hivemind", "Chrysalis See"])),
            ("magocracy", Some(&["Resonance-Swarm", "Psychic Brood", "Arcane Nectary"])),
            ("stratocracy", Some(&["Soldier-Swarm", "Chitin-Legion", "Stinger Vanguard"])),
            ("confederation", Some(&["Linked-Colonies", "Swarm Confederation", "Nest-Compact"])),
        ],
        pinned: None,
    },
    NamebaseDef {
        id: "verdant-flora",
        name: "Verdant Living-Flora",
        architectural_style_hint: Some("living-flora"),
        words: &["aloeva", "briara", "calysa", "dahlia", "elmia", "floraia", "groveia", "hazelva", "ilexa", "jasmina", "kelpia", "liana", "myrtis", "nectara", "orchidia", "pollena", "quercus", "rosalia", "silvana", "thornia", "ulmia", "verbena", "willowra", "xylema", "yarrowa", "zinnia", "acacia", "balsam", "camellia", "dewlea", "edelvia", "fernaia", "gingkoa", "hedera", "irisia", "jabora", "kudzuva", "laurelia", "magnolia", "nympha", "olea", "petalia", "quinoa", "rhizoma", "sapling", "tilia", "urtica", "vervain", "wisteria", "yuccaia", "zelkova", "silvara", "verdanth"],
        min_length: 4,
        max_length: 11,
        repeatable_letters: "aelmnorst",
        state_suffix_rules: &[
            StateSuffixRuleDef { suffix: "grove", weight: Some(4.0), regimes: Some(&["monarchy", "theocracy"]) },
            StateSuffixRuleDef { suffix: "root", weight: Some(3.0), regimes: Some(&["republic", "confederation"]) },
            StateSuffixRuleDef { suffix: "bloom", weight: Some(2.0), regimes: Some(&["magocracy", "oligarchy"]) },
            StateSuffixRuleDef { suffix: "thorn", weight: Some(2.0), regimes: Some(&["stratocracy"]) },
            StateSuffixRuleDef { suffix: "ia", weight: Some(2.0), regimes: None },
        ],
        regime_titles: &[
            ("monarchy", Some(&["Sylvan Canopy", "Heartwood Crown", "Arch-Grove"])),
            ("republic", Some(&["Root-Commune", "Mycelial Commons", "Pollen Assembly"])),
            ("oligarchy", Some(&["Elder-Bough Council", "Seed-Keeper Circle", "Spore Directorate"])),
            ("theocracy", Some(&["Grove-Synod", "World-Root Covenant", "Sacred Bloom"])),
            ("magocracy", Some(&["Chloromancer Conclave", "Sap-Weave Circle", "Verdant Conservatory"])),
            ("stratocracy", Some(&["Thorn-Host", "Bramble Vanguard", "Bark-Warden March"])),
            ("confederation", Some(&["Intertwined Groves", "Canopy Compact", "Mycelial League"])),
        ],
        pinned: None,
    },
];
