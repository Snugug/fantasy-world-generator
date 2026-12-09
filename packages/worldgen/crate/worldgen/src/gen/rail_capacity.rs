//! Port of packages/generator/src/rail-capacity.ts.
//!
//! Re-exports line capacity per stretch of track from core so the generator and the tiles share one source.

pub use crate::core::{rail_main_line_service_ids, rail_stretch_capacities, RailStretchCapacity};
