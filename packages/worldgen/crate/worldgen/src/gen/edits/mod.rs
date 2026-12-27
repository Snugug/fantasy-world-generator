//! Applying hand edits (`WorldEdit`) to a world: at an edit point of generation, or to the
//! finished world.

pub mod finish;
pub mod paint;

pub use finish::{finish_edits_settled, set_finish_edits};
pub use paint::{apply_paint, land_fingerprint};
