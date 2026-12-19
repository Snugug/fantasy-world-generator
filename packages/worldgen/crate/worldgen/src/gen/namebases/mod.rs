//! Port of packages/generator/src/namebases.ts (barrel) and the namebases/ directory.

pub mod clone_namebase;
pub mod near_east_and_sanskrit;
pub mod european;
pub mod asian_african_and_woodland;
pub mod americas_pacific_and_sylvan;
pub mod folk_fantasy;
pub mod planar_and_mythic;

pub use clone_namebase::{
    clone_built_in_namebases, get_built_in_namebase, get_namebases_for_style,
};
