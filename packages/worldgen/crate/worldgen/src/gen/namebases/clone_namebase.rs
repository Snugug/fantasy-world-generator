//! Port of packages/generator/src/namebases/clone-namebase.ts.
//!
//! The built-in namebase tables are static `NamebaseDef`s (generated from the TS modules by
//! `scripts/gen-namebase-data.ts`); `DEFAULT_NAMEBASES` materialises them once as `Namebase`s.

use super::near_east_and_sanskrit::NEAR_EAST_AND_SANSKRIT_NAMEBASES;
use super::european::EUROPEAN_NAMEBASES;
use super::asian_african_and_woodland::ASIAN_AFRICAN_AND_WOODLAND_NAMEBASES;
use super::americas_pacific_and_sylvan::AMERICAS_PACIFIC_AND_SYLVAN_NAMEBASES;
use super::folk_fantasy::FOLK_FANTASY_NAMEBASES;
use super::planar_and_mythic::PLANAR_AND_MYTHIC_NAMEBASES;
use crate::core::{ArchitecturalStyle, Namebase, PolityRegime, StateSuffixRule};
use fmg_js::JsObject;
use std::sync::OnceLock;

/// A built-in `StateSuffixRule` literal.
pub struct StateSuffixRuleDef {
    pub suffix: &'static str,
    pub weight: Option<f64>,
    pub regimes: Option<&'static [PolityRegime]>,
}

/// A built-in `Namebase` literal.
pub struct NamebaseDef {
    pub id: &'static str,
    pub name: &'static str,
    pub architectural_style_hint: Option<ArchitecturalStyle>,
    pub words: &'static [&'static str],
    pub min_length: u32,
    pub max_length: u32,
    pub repeatable_letters: &'static str,
    pub state_suffix_rules: &'static [StateSuffixRuleDef],
    pub regime_titles: &'static [(PolityRegime, &'static [&'static str])],
    pub pinned: Option<bool>,
}

impl NamebaseDef {
    fn to_namebase(&self) -> Namebase {
        let mut regime_titles = JsObject::new();
        for (regime, titles) in self.regime_titles {
            regime_titles.insert(regime.as_str(), titles.iter().map(|t| t.to_string()).collect());
        }
        Namebase {
            id: self.id.to_string(),
            name: self.name.to_string(),
            architectural_style_hint: self.architectural_style_hint,
            words: self.words.iter().map(|w| w.to_string()).collect(),
            min_length: self.min_length,
            max_length: self.max_length,
            repeatable_letters: self.repeatable_letters.to_string(),
            state_suffix_rules: self
                .state_suffix_rules
                .iter()
                .map(|r| StateSuffixRule {
                    suffix: r.suffix.to_string(),
                    weight: r.weight,
                    regimes: r.regimes.map(|g| g.to_vec()),
                })
                .collect(),
            regime_titles,
            pinned: self.pinned,
        }
    }
}

// BEGIN GENERATED DEFAULT_NAMEBASES_7
pub const DEFAULT_NAMEBASES_7: &[NamebaseDef] = &[
    NamebaseDef {
        id: "abyssal-naga",
        name: "Abyssal Naga",
        architectural_style_hint: Some(ArchitecturalStyle::NagaAmphibious),
        words: &["sshaal", "vashara", "thalassa", "sirenna", "mirela", "nereis", "kassara", "zhalis", "shalor", "issara", "oshira", "vessal", "naushara", "tidalon", "coralla", "pelagia", "marisul", "syphira", "lissara", "ashala", "koraia", "vyrissa", "sshira", "zulassa", "charyba", "nereva", "shalaris", "tashal", "ossara", "kallisa", "maelora", "syrassa", "vassira", "ulmaris", "nissala", "thassor", "shirena", "kassor", "yssara", "drassil", "phalassa", "sshor", "veylara", "corael", "zashal", "lassira", "oshalis", "marassa", "ssalis", "tethyra", "calyss", "vorassa"],
        min_length: 4,
        max_length: 12,
        repeatable_letters: "aelnors",
        state_suffix_rules: &[
            StateSuffixRuleDef { suffix: "liss", weight: Some(3.0), regimes: Some(&[PolityRegime::Monarchy, PolityRegime::Magocracy]) },
            StateSuffixRuleDef { suffix: "thal", weight: Some(3.0), regimes: Some(&[PolityRegime::Theocracy, PolityRegime::Stratocracy]) },
            StateSuffixRuleDef { suffix: "mar", weight: Some(2.0), regimes: Some(&[PolityRegime::Oligarchy, PolityRegime::Republic]) },
            StateSuffixRuleDef { suffix: "reef", weight: Some(2.0), regimes: Some(&[PolityRegime::Confederation]) },
            StateSuffixRuleDef { suffix: "ia", weight: Some(1.0), regimes: None },
        ],
        regime_titles: &[
            (PolityRegime::Monarchy, &["Coral Matriarchy", "Abyssal Throne", "Pearl-Crown Empire"]),
            (PolityRegime::Republic, &["Tide-Pool Assembly", "Lagoon Commonwealth", "Siren Concord"]),
            (PolityRegime::Oligarchy, &["Pearl-Vault Syndicate", "Current-Merchant Council", "Reef Guildry"]),
            (PolityRegime::Theocracy, &["Deep-Trench Temple", "Leviathan Covenant", "Tidal Lotus See"]),
            (PolityRegime::Magocracy, &["Tide-Weaver Conclave", "Abyssal Pearl Circle", "Maelstrom Spire"]),
            (PolityRegime::Stratocracy, &["Trident Vanguard", "Riptide Legion", "Sunken Citadel"]),
            (PolityRegime::Confederation, &["Atoll-Reef League", "Estuary Confederation", "Seven-Currents Pact"]),
        ],
        pinned: None,
    },
    NamebaseDef {
        id: "primordial-titan",
        name: "Primordial Titan",
        architectural_style_hint: Some(ArchitecturalStyle::CyclopeanPrimordial),
        words: &["okeanos", "hyperion", "kronos", "thalasson", "brontes", "arges", "steropes", "aigaion", "porphyr", "typhon", "ophion", "kottos", "gygas", "krios", "koios", "iapetos", "menoitios", "tethys", "theia", "phoebe", "mnemos", "atlan", "boreas", "notos", "zephyros", "euros", "pyros", "lithos", "basaltos", "megalos", "kolossos", "goliath", "talos", "antaios", "alkyon", "enkelad", "mimas", "pallas", "damas", "polybot", "ephialt", "acheron", "phlegeth", "kokytos", "tartar", "erebos", "uranos", "pontus", "nereus", "thaumas", "kratos", "thraxon"],
        min_length: 4,
        max_length: 12,
        repeatable_letters: "aelnorst",
        state_suffix_rules: &[
            StateSuffixRuleDef { suffix: "os", weight: Some(3.0), regimes: Some(&[PolityRegime::Monarchy, PolityRegime::Stratocracy]) },
            StateSuffixRuleDef { suffix: "olith", weight: Some(3.0), regimes: Some(&[PolityRegime::Theocracy, PolityRegime::Magocracy]) },
            StateSuffixRuleDef { suffix: "gard", weight: Some(2.0), regimes: Some(&[PolityRegime::Oligarchy]) },
            StateSuffixRuleDef { suffix: "land", weight: Some(2.0), regimes: Some(&[PolityRegime::Republic, PolityRegime::Confederation]) },
            StateSuffixRuleDef { suffix: "ia", weight: Some(1.0), regimes: None },
        ],
        regime_titles: &[
            (PolityRegime::Monarchy, &["Colossus Throne", "Brass Imperium", "Titan Sovereignty"]),
            (PolityRegime::Republic, &["Monolith Assembly", "Cyclopean Commonwealth", "Stone-Pillar Forum"]),
            (PolityRegime::Oligarchy, &["Obsidian-Forge Lords", "Bronze-Vault Council", "Titan Patriciate"]),
            (PolityRegime::Theocracy, &["Ziggurat Covenant", "Sun-Anvil Sanctuary", "Primordial Altar"]),
            (PolityRegime::Magocracy, &["Star-Basalt Conclave", "Earth-Shaker Circle", "Brazen Observatory"]),
            (PolityRegime::Stratocracy, &["Brazen Legion", "Colossal Phalanx", "Thunder-Hammer Host"]),
            (PolityRegime::Confederation, &["Monolith League", "Seven-Pillars Compact", "Basalt Confederation"]),
        ],
        pinned: None,
    },
    NamebaseDef {
        id: "chitin-hive",
        name: "Chitin Hive-Swarm",
        architectural_style_hint: Some(ArchitecturalStyle::InsectoidHive),
        words: &["kzzak", "tzik", "krax", "zikra", "chitak", "skrit", "kzarr", "tzak", "vexil", "zorik", "krik", "skitz", "tzil", "xikra", "krazz", "ziktar", "chikra", "skarr", "kzzil", "tzok", "vrak", "zilak", "kzik", "skritt", "chraz", "tzikra", "xorak", "krakz", "zikri", "skilak", "kztar", "tzzak", "vzik", "zkar", "chitil", "krix", "skzor", "tzakil", "xiktar", "krask", "zikzol", "kzzor", "tzirk", "vskit", "zorak", "chask", "krilak", "skrik", "tzikor", "xazik", "kzzit", "zkrak", "chakz"],
        min_length: 4,
        max_length: 10,
        repeatable_letters: "kzlrt",
        state_suffix_rules: &[
            StateSuffixRuleDef { suffix: "hive", weight: Some(4.0), regimes: Some(&[PolityRegime::Monarchy, PolityRegime::Theocracy, PolityRegime::Oligarchy]) },
            StateSuffixRuleDef { suffix: "swarm", weight: Some(3.0), regimes: Some(&[PolityRegime::Stratocracy, PolityRegime::Confederation]) },
            StateSuffixRuleDef { suffix: "spire", weight: Some(2.0), regimes: Some(&[PolityRegime::Magocracy]) },
            StateSuffixRuleDef { suffix: "nest", weight: Some(2.0), regimes: Some(&[PolityRegime::Republic]) },
            StateSuffixRuleDef { suffix: "ia", weight: Some(1.0), regimes: None },
        ],
        regime_titles: &[
            (PolityRegime::Monarchy, &["Hive-Matriarchy", "Brood-Swarm", "Queen-Spire"]),
            (PolityRegime::Republic, &["Pheromone Concord", "Drone Assembly", "Carapace Commons"]),
            (PolityRegime::Oligarchy, &["Chitin-Dominion", "Caste Synod", "Mandible Council"]),
            (PolityRegime::Theocracy, &["Royal-Jelly Covenant", "Spire-Hivemind", "Chrysalis See"]),
            (PolityRegime::Magocracy, &["Resonance-Swarm", "Psychic Brood", "Arcane Nectary"]),
            (PolityRegime::Stratocracy, &["Soldier-Swarm", "Chitin-Legion", "Stinger Vanguard"]),
            (PolityRegime::Confederation, &["Linked-Colonies", "Swarm Confederation", "Nest-Compact"]),
        ],
        pinned: None,
    },
    NamebaseDef {
        id: "verdant-flora",
        name: "Verdant Living-Flora",
        architectural_style_hint: Some(ArchitecturalStyle::LivingFlora),
        words: &["aloeva", "briara", "calysa", "dahlia", "elmia", "floraia", "groveia", "hazelva", "ilexa", "jasmina", "kelpia", "liana", "myrtis", "nectara", "orchidia", "pollena", "quercus", "rosalia", "silvana", "thornia", "ulmia", "verbena", "willowra", "xylema", "yarrowa", "zinnia", "acacia", "balsam", "camellia", "dewlea", "edelvia", "fernaia", "gingkoa", "hedera", "irisia", "jabora", "kudzuva", "laurelia", "magnolia", "nympha", "olea", "petalia", "quinoa", "rhizoma", "sapling", "tilia", "urtica", "vervain", "wisteria", "yuccaia", "zelkova", "silvara", "verdanth"],
        min_length: 4,
        max_length: 11,
        repeatable_letters: "aelmnorst",
        state_suffix_rules: &[
            StateSuffixRuleDef { suffix: "grove", weight: Some(4.0), regimes: Some(&[PolityRegime::Monarchy, PolityRegime::Theocracy]) },
            StateSuffixRuleDef { suffix: "root", weight: Some(3.0), regimes: Some(&[PolityRegime::Republic, PolityRegime::Confederation]) },
            StateSuffixRuleDef { suffix: "bloom", weight: Some(2.0), regimes: Some(&[PolityRegime::Magocracy, PolityRegime::Oligarchy]) },
            StateSuffixRuleDef { suffix: "thorn", weight: Some(2.0), regimes: Some(&[PolityRegime::Stratocracy]) },
            StateSuffixRuleDef { suffix: "ia", weight: Some(2.0), regimes: None },
        ],
        regime_titles: &[
            (PolityRegime::Monarchy, &["Sylvan Canopy", "Heartwood Crown", "Arch-Grove"]),
            (PolityRegime::Republic, &["Root-Commune", "Mycelial Commons", "Pollen Assembly"]),
            (PolityRegime::Oligarchy, &["Elder-Bough Council", "Seed-Keeper Circle", "Spore Directorate"]),
            (PolityRegime::Theocracy, &["Grove-Synod", "World-Root Covenant", "Sacred Bloom"]),
            (PolityRegime::Magocracy, &["Chloromancer Conclave", "Sap-Weave Circle", "Verdant Conservatory"]),
            (PolityRegime::Stratocracy, &["Thorn-Host", "Bramble Vanguard", "Bark-Warden March"]),
            (PolityRegime::Confederation, &["Intertwined Groves", "Canopy Compact", "Mycelial League"]),
        ],
        pinned: None,
    },
];
// END GENERATED DEFAULT_NAMEBASES_7

/// `DEFAULT_NAMEBASES` (and its alias `BUILT_IN_NAMEBASES`).
pub fn default_namebases() -> &'static [Namebase] {
    static CELL: OnceLock<Vec<Namebase>> = OnceLock::new();
    CELL.get_or_init(|| {
        [
            NEAR_EAST_AND_SANSKRIT_NAMEBASES,
            EUROPEAN_NAMEBASES,
            ASIAN_AFRICAN_AND_WOODLAND_NAMEBASES,
            AMERICAS_PACIFIC_AND_SYLVAN_NAMEBASES,
            FOLK_FANTASY_NAMEBASES,
            PLANAR_AND_MYTHIC_NAMEBASES,
            DEFAULT_NAMEBASES_7,
        ]
        .iter()
        .flat_map(|list| list.iter().map(NamebaseDef::to_namebase))
        .collect()
    })
}

/// `cloneNamebase`: a deep copy with the clone's key order (`regimeTitles` keeps only truthy
/// entries; an absent `weight` / `regimes` / `pinned` stays absent).
pub fn clone_namebase(base: &Namebase) -> Namebase {
    let mut cloned_titles = JsObject::new();
    for (regime, titles) in base.regime_titles.iter() {
        cloned_titles.insert(&regime, titles.clone());
    }
    Namebase {
        id: base.id.clone(),
        name: base.name.clone(),
        architectural_style_hint: base.architectural_style_hint,
        words: base.words.clone(),
        min_length: base.min_length,
        max_length: base.max_length,
        repeatable_letters: base.repeatable_letters.clone(),
        state_suffix_rules: base
            .state_suffix_rules
            .iter()
            .map(|rule| StateSuffixRule { suffix: rule.suffix.clone(), weight: rule.weight, regimes: rule.regimes.clone() })
            .collect(),
        regime_titles: cloned_titles,
        pinned: base.pinned,
    }
}

/// `getBuiltInNamebase`: the built-in namebase `id`, falling back to the first entry.
pub fn get_built_in_namebase(id: &str) -> &'static Namebase {
    let all = default_namebases();
    all.iter().find(|nb| nb.id == id).unwrap_or(&all[0])
}

/// `cloneBuiltInNamebases`.
pub fn clone_built_in_namebases() -> Vec<Namebase> {
    default_namebases().iter().map(clone_namebase).collect()
}

/// `getNamebasesForStyle` (always at least one).
pub fn get_namebases_for_style(style: ArchitecturalStyle) -> Vec<&'static Namebase> {
    let all = default_namebases();
    let matches: Vec<&'static Namebase> = all.iter().filter(|nb| nb.architectural_style_hint == Some(style)).collect();
    if !matches.is_empty() {
        matches
    } else {
        vec![&all[0]]
    }
}
