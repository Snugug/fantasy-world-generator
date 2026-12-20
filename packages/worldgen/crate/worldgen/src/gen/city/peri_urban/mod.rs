//! Peri-urban agrarian belt synthesis around a settlement's realized urban fringe.
//!
//! Pipeline orchestrated by [`build_peri_urban_belt`]:
//! 1. Survey urban sector radii, climate/regime, and bounding road/river/rail corridors (`sector_radii`, `collect_passing_routes`).
//! 2. Seed organic Voronoi parcels and resolve agrarian crop/orchard plans (`parcel_seeding`).
//! 3. Clip Voronoi parcels against walls, corridors, and shorelines and reserve extractive/industrial quarters (`clip_voronoi_cell`, `reserved_cells`).
//! 4. Grow contiguous orchard/vineyard clusters and lay out intramural garden pockets (`orchard_clustering`, `intramural_plots`, `intramural_pockets`).
//! 5. Classify and populate each parcel with fields, meadows, canopies, enclosures, and farm buildings (`parcel_classification`, `parcel_population`, `extractive_parcels`, `industrial_parcels`, `inner_belt_parcels`, `outer_quilt_parcels`, `orchard_canopies`, `peri_emit`).
//! 6. Emit unpaved haul tracks linking extractive yards to the road network (`haul_lanes`).

mod belt_context;
mod belt_queries;
mod build_peri_urban_belt;
mod clip_voronoi_cell;
mod collect_passing_routes;
mod extractive_parcels;
mod haul_lanes;
mod industrial_parcels;
mod inner_belt_parcels;
mod intramural_plots;
mod intramural_pockets;
mod orchard_canopies;
mod orchard_clustering;
mod outer_quilt_parcels;
mod parcel_classification;
mod parcel_population;
mod parcel_seeding;
mod peri_emit;
mod reserved_cells;
mod sector_radii;
mod split_poly_across_segments;

pub use build_peri_urban_belt::build_peri_urban_belt;
