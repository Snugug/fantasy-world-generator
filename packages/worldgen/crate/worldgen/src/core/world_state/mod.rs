//! World state module (cell_spatial_grid, compute_world_bounds, generation_param_types, create_default_generation_params, rail_service_types, and related modules).

pub mod cell_spatial_grid;
pub mod compute_world_bounds;
pub mod generation_param_types;
pub mod create_default_generation_params;
pub mod rail_service_types;
pub mod template_map_width;
pub mod validate_settlement_invariants;
pub mod world_edit;
pub mod world_state_struct;

pub use cell_spatial_grid::{find_nearest_cell_in, CellSpatialGrid};
pub use compute_world_bounds::*;
pub use generation_param_types::*;
pub use create_default_generation_params::*;
pub use rail_service_types::*;
pub use template_map_width::*;
pub use validate_settlement_invariants::*;
pub use world_edit::*;
pub use world_state_struct::*;
