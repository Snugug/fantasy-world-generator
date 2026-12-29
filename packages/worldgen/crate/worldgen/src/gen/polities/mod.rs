//! Polities module (capital_placer, create_stub_settlement, enforce_polity_culture_majority, found_capitals, generate_settlements_and_polities, and related modules).

pub mod capital_placer;
pub mod create_stub_settlement;
pub mod enforce_polity_culture_majority;
mod found_capitals;
pub mod generate_settlements_and_polities;
pub mod name_hydro_and_volcanoes;
mod name_lakes;
pub(crate) mod open_edge;
pub(crate) mod open_edge_ghosts;
pub(crate) mod open_edge_super_domain;
pub mod place_candidate_burg;
pub mod promote_inland_seats;
pub mod rendered_dry_land;
mod rendered_dry_land_build;
pub mod rendered_dry_land_index;
pub mod resolve_settlement_anchor;
pub mod settlement_anchors;
pub mod try_place_capital;

pub use generate_settlements_and_polities::generate_settlements_and_polities;
