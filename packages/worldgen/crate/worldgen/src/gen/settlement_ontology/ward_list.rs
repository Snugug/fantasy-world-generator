//! The wards list of a settlement and its `addWard` helper.

use crate::core::{UrbanDensity, Ward, WardLandUse, WealthStratum};

/// The wards list and the `addWard` helper (returns the index of the new ward in `wards`).
pub struct WardList {
    pub wards: Vec<Ward>,
    ward_seq: u32,
    settlement_id: u32,
}

impl WardList {
    /// 5. Wards partitioned across wealth, land use, and enclosureRank
    pub(super) fn new(settlement_id: u32) -> Self {
        WardList { wards: Vec::new(), ward_seq: 1, settlement_id }
    }

    pub fn add_ward(
        &mut self,
        name: &str,
        land_use: WardLandUse,
        wealth: WealthStratum,
        density: UrbanDensity,
        enclosure_rank: u32,
    ) -> usize {
        let w = Ward {
            id: format!("s{}-ward-{}", self.settlement_id, self.ward_seq),
            name: name.to_string(),
            land_use,
            wealth,
            density,
            enclosure_rank,
            institution_ids: Vec::new(),
            pinned: false,
            culture_tag: None,
            culture_id: None,
        };
        self.ward_seq += 1;
        self.wards.push(w);
        self.wards.len() - 1
    }
}
