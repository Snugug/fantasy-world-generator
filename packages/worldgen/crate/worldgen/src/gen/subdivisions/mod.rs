//! Port of packages/generator/src/subdivisions.ts (barrel) and the subdivisions/ directory.
//!
//! Ported so far: `generateSubdivisions`. `recomputeSubdivisions` belongs to a later stage.

pub mod assign_greedy_tint_indices;
pub mod generate_subdivisions;
pub mod muni_adjacency;
pub mod preserved_municipalities;
pub mod preserved_provinces;
mod province_finish;
pub mod seat_partition;

pub use generate_subdivisions::generate_subdivisions;
