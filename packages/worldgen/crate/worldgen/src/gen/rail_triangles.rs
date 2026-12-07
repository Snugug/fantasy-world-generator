//! Port of packages/generator/src/rail-triangles.ts.
//!
//! Junction triangles (the modules are in ./rail/triangle_*.rs).

pub use crate::gen::rail::triangle_chords::{junction_triangle_chords, DetourLimits, JUNCTION_TRIANGLE_RULES};
pub use crate::gen::rail::triangle_detours::detour_breaches;
