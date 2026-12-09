//! Port of packages/generator/src/city/peri-urban/peri-urban-belt-populate-parcel-body-args.ts.
//!
//! `periUrbanBeltPopulateParcelBody` runs on the belt ([`super::build_peri_urban_belt_args::PeriUrbanBelt`]);
//! the locals of its parts for the one parcel it populates are [`ParcelBody`].

use super::populate_orchard_canopies::OrchardCluster;
use crate::gen::city::cadastral_fields::PolyStats;
use crate::gen::city::geom_helpers::Pt;

/// The parcel locals of `periUrbanBeltPopulateParcelBody` (`idx` and what `pickInteriorCorner` reads from `clippedCells[idx]`).
pub struct ParcelBody {
    pub idx: usize,
    pub ci: usize,
    pub ring_frac: f64,
    pub poly: Vec<Pt>,
    pub stats: PolyStats,
    pub dist_river: f64,
    pub dist_road: f64,
    pub squeezed_between_rails: bool,
    pub orchard_cluster: Option<OrchardCluster>,
    pub role_roll: f64,
    pub produce_roll: f64,
    pub cell_ang: f64,
}
