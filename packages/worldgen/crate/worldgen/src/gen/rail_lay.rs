//! Port of packages/generator/src/rail-lay.ts.
//!
//! How a stretch of rail is laid on the ground and drawn (the modules are in ./rail/lay_*.rs).

pub use crate::gen::rail::lay_layers::{forget_laid_ground, JunctionEnds, LaidGround};
pub use crate::gen::rail::lay_rules::{LaidStretch, LayRules};
pub use crate::gen::rail::lay_stretch::lay_stretch;
