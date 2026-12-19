//! The arguments of `partitionCityWards`, as its parts take them.

use crate::core::Prng;
use crate::gen::city::site_context::CitySiteContext;
use crate::gen::city::style_profiles::CityStyleProfile;

/// The arguments of `partitionCityWards`, as its parts take them.
pub struct PartitionCityWardsArgs<'a, 'c> {
    pub ctx: &'a CitySiteContext<'c>,
    #[allow(dead_code)]
    pub profile: &'a CityStyleProfile,
    pub rng: &'a mut Prng,
}
