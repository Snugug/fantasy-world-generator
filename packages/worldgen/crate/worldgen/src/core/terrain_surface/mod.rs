//! Port of packages/core/src/terrain-surface.ts (barrel) and the terrain-surface/ directory.

pub mod compute_cell_elevation_gradients;
pub mod ground_candidates_of;

pub use compute_cell_elevation_gradients::*;
pub use ground_candidates_of::*;
