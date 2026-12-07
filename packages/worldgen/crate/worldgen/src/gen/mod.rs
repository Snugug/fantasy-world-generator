//! Ports of packages/generator/src.
//!
//! Files mirror the TS layout: `packages/generator/src/<path>.ts` -> `gen/<path>.rs`.

pub mod cultures;
pub mod det_geo;
pub mod det_math;
pub mod languages;
pub mod min_heap;
pub mod namebases;
pub mod naming;
pub mod polities;
pub mod subdivisions;
pub mod voronoi_geom;
pub mod bulk_exporters;
pub mod rail;
pub mod rail_drawn_journeys;
pub mod rail_economics;
pub mod rail_ground;
pub mod rail_lay;
pub mod rail_service_levels;
pub mod rail_service_patterns;
pub mod rail_services;
pub mod rail_triangles;
pub mod terrain_ground;
pub mod transport_networks;
