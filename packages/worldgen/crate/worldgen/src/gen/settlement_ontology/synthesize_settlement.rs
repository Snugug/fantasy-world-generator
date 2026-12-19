//! One settlement's synthesis: its site, institutions, wards and economy sectors.
//! (Port of packages/generator/src/settlement-ontology/add-ward.ts. `cells.ts`, a pass-through of
//! the lookups, needs no Rust counterpart: the stages read `rep` directly.)

use super::civic_institutions::{add_civic_and_military_institutions, rank_settlement_faiths};
use super::commercial_institutions::add_commercial_institutions;
use super::craft_institutions::add_craft_institutions;
use super::religious_institutions::{add_education_institutions, add_religious_institutions};
use super::sector_weights::assign_wards_and_sectors;
use super::settlement_lookups::SettlementLookups;
use super::settlement_site::survey_settlement_site;
use super::ward_list::WardList;
use crate::core::{Settlement, WorldState};
use crate::gen::rail::SettlementCommodityProfile;

/// What the institutions stage learns about a settlement that its wards and sectors depend on.
pub struct SettlementSpecialisms {
    pub commodity: Option<SettlementCommodityProfile>,
    pub is_scholarly_hub: bool,
}

/// `state.settlements` is taken out of `state` while this runs (no stage reads it).
pub fn synthesize_settlement(state: &WorldState, rep: &SettlementLookups, s: &mut Settlement) {
    if s.pinned {
        return;
    }
    let mut site = survey_settlement_site(state, rep, s);
    add_civic_and_military_institutions(state, s, &mut site);
    rank_settlement_faiths(state, rep, s, &mut site);
    add_religious_institutions(state, s, &mut site);
    let is_scholarly_hub = add_education_institutions(state, s, &mut site);
    let commodity = add_commercial_institutions(rep, s, &mut site);
    add_craft_institutions(s, &mut site, commodity.as_ref(), is_scholarly_hub);
    let wards = WardList::new(s.id);
    assign_wards_and_sectors(state, rep, s, site, SettlementSpecialisms { commodity, is_scholarly_hub }, wards);
}
