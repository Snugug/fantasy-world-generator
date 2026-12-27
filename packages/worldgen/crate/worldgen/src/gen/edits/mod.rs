//! Applying hand edits (`WorldEdit`) to a world: at an edit point of generation, or to the
//! finished world.

pub mod finish;

pub use finish::{finish_edits_settled, set_finish_edits};
