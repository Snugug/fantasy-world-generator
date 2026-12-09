//! Port of packages/generator/src/namebases.ts (barrel) and the namebases/ directory.

pub mod clone_namebase;
pub mod default_namebases_1;
pub mod default_namebases_2;
pub mod default_namebases_3;
pub mod default_namebases_4;
pub mod default_namebases_5;
pub mod default_namebases_6;

pub use clone_namebase::{
    clone_built_in_namebases, clone_namebase, default_namebases, get_built_in_namebase, get_namebases_for_style,
};
