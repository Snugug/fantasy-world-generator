//! Implements `create_stub_settlement` for polities.

use crate::core::{
    derive_seed, AdministrativeTier, GoodTonnes, SectorShares, Settlement, SettlementEconomy, SettlementPhysicalForm,
    WallTopology, WealthShares,
};
use std::collections::BTreeMap;

/// Where a stub settlement stands: its cell and coordinates.
#[derive(Clone, Copy)]
pub struct StubSite {
    pub cell_id: usize,
    pub lon: f64,
    pub lat: f64,
}

/// `createStubSettlement`.
pub fn create_stub_settlement(
    id: u32,
    name: String,
    site: StubSite,
    polity_id: u32,
    culture_id: u32,
    world_seed: u32,
    administrative_tier: AdministrativeTier,
) -> Settlement {
    let StubSite { cell_id, lon, lat } = site;
    let wealth_shares = WealthShares { destitute: 0.1, poor: 0.35, modest: 0.35, affluent: 0.15, elite: 0.05 };
    Settlement {
        id,
        name,
        cell_id: cell_id as u32,
        lon,
        lat,
        polity_id,
        province_id: Some(0),
        municipality_id: Some(0),
        culture_id,
        culture_shares: Some(BTreeMap::new()),
        religion_shares: BTreeMap::new(),
        language_shares: BTreeMap::new(),
        city_seed: derive_seed(world_seed as f64, &format!("settlement:{id}")),
        population: 500.0,
        administrative_tier,
        boundary_polygon: Vec::new(),
        physical_form: SettlementPhysicalForm {
            wall_topology: WallTopology::Unwalled,
            terrain_features: Vec::new(),
            water_features: Vec::new(),
        },
        economy: SettlementEconomy {
            prosperity: 0.5,
            inequality: 0.25,
            wealth_shares,
            sectors: SectorShares::new(),
            production: GoodTonnes::new(),
            demand: GoodTonnes::new(),
            surplus_deficit: GoodTonnes::new(),
            trade_throughput: 0.0,
        },
        institutions: Vec::new(),
        wards: Vec::new(),
        realized_geometry: None,
        pinned: false,
        architecture: None,
    }
}
