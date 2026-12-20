//! Rural site vector geometry synthesis: cadastral parcels, industrial yards, and waterfront compounds.

pub mod build_estate_voronoi;
pub mod farmstead;
pub mod fence_material_for_style;
mod geometry_builder;
mod industrial_sites;
pub mod orchard_estate;
mod ranch_mill_brewery;
mod site_scan;
pub mod synthesize_rural_site_geometry;
pub mod water_mask;
pub mod waterfront_sites;

pub use synthesize_rural_site_geometry::synthesize_rural_site_geometry;
