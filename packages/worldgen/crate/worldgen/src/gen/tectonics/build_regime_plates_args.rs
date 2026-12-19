//! The arguments of `buildRegimePlates`, as its parts take them.

use crate::core::{LandmassTemplate, Prng};

/// The arguments of `buildRegimePlates`, as its parts take them.
pub struct BuildRegimePlatesArgs<'a> {
    pub template: LandmassTemplate,
    pub r: f64,
    pub rng: &'a mut Prng,
}
