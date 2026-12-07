//! Port of packages/generator/src/rural-economy.ts (barrel) and the rural-economy/ directory.
//! (`remap-rural-sites.ts` is reached only by world edits, not by the generation stages.)

pub mod b;
pub mod brewery_winery;
pub mod default_radius_meters_for;
pub mod describe_rural_site;
pub mod describe_rural_site_args;
pub mod farmstead;
pub mod generate_rural_economy;
pub mod generate_rural_economy_args;
pub mod is_too_close;
pub mod orchard_estate;
pub mod pastoral_ranch;
pub mod push_rural_route;
pub mod resolve_mine_deposit;
pub mod routes;
pub mod spur_priority;

pub use generate_rural_economy::generate_rural_economy;
pub use resolve_mine_deposit::{resolve_agrarian_regime, resolve_mine_deposit, MineDepositInfo};
