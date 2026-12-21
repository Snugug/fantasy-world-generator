//! Rural economy generation: land-use classification, rural site placement, and spur routing.

pub mod brewery_winery;
pub mod cell_precompute;
mod classify_land_use;
pub mod default_radius_meters_for;
pub mod describe_rural_site;
pub mod farmstead;
pub mod generate_rural_economy;
pub mod orchard_estate;
pub mod pastoral_ranch;
mod place_rural_sites;
pub mod remap_rural_sites;
pub mod resolve_mine_deposit;
mod river_bank_snapper;
pub mod route_clearance;
pub mod rural_cell_state;
mod score_site_candidates;
mod site_candidates;
mod smelter_candidates;
pub mod snap_shoreline;
pub mod snap_waterfront;
pub mod spur_detour;
mod spur_network;
mod spur_network_search;
mod spur_router;

pub use generate_rural_economy::generate_rural_economy;
pub use remap_rural_sites::remap_rural_sites;
pub use resolve_mine_deposit::{
    resolve_agrarian_regime, resolve_mine_deposit, RICE_PADDY_MONSOON_MIN_PRECIP_MM, RICE_PADDY_MONSOON_MIN_TEMP_C,
    RICE_PADDY_RIVER_MIN_TEMP_C,
};
