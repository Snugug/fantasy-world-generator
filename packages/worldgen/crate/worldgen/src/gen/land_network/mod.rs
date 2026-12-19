//! Port of packages/generator/src/land-network.ts (barrel) and the land-network/ directory.

pub mod build_trail_web;
pub mod edge_surfaces;
pub mod edge_surfaces_map;
pub mod trail_connectivity;

pub use build_trail_web::*;
pub use edge_surfaces::*;
pub use edge_surfaces_map::*;
pub use trail_connectivity::CellUnion;
