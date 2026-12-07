//! Port of packages/core/src/ontology/institution-style-labels-2.ts.

use fmg_js::js_string_enum;

js_string_enum! {
    pub enum SettlementTerrainFeature {
        Bluffs = "bluffs",
        RiverCrossing = "river-crossing",
        Canals = "canals",
        Island = "island",
        Harbor = "harbor",
    }
}
