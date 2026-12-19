//! Peri urban module (bounds, build_peri_urban_belt_args, build_peri_urban_belt, clip_voronoi_cell, cluster_apolys, and related modules).

pub mod bounds;
pub mod build_peri_urban_belt_args;
pub mod build_peri_urban_belt;
pub mod clip_voronoi_cell;
pub mod cluster_apolys;
pub mod collect_passing_routes;
pub mod extractive_parcels;
pub mod haul_lanes;
pub mod industrial_parcels;
pub mod inner_belt_parcels;
pub mod ind_role;
pub mod is_inner;
pub mod intramural_pockets;
pub mod lay_out_intramural_plots;
pub mod near_mine_pit;
pub mod outer_quilt_parcels;
pub mod peri_emit;
pub mod peri_urban_belt_populate_parcel_body_args;
pub mod pick_interior_corner;
pub mod populate_orchard_canopies;
mod belt_queries;
pub mod populate_parcel_body;
pub mod populate_parcel;
pub mod push_canopy;
pub mod reserved_cells;
pub mod sector_radii;
pub mod settlement;
pub mod split_poly_across_segments;

pub use build_peri_urban_belt::build_peri_urban_belt;
