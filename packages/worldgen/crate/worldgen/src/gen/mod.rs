//! Port of packages/generator/src (`@fantasy-maps/generator`). One module per TS file or directory.
//!
//! Files mirror the TS layout: `packages/generator/src/<path>.ts` -> `gen/<path>.rs`.

pub mod architectural_styles;
pub mod biomes;
pub mod climate;
pub mod cultures;
pub mod det_geo;
pub mod det_math;
pub mod economy_trade;
pub mod hydrology;
pub mod land_network;
pub mod land_routes;
pub mod languages;
pub mod mesh;
pub mod min_heap;
pub mod namebases;
pub mod naming;
pub mod noise;
pub mod polities;
pub mod rail;
pub mod religions;
pub mod road_economy;
pub mod road_graph;
pub mod routes;
pub mod rural_economy;
pub mod settlement_commerce;
pub mod settlement_graph;
pub mod settlement_ontology;
pub mod spline;
pub mod subdivisions;
pub mod tectonics;
pub mod topology;
pub mod vendor;
pub mod voronoi_geom;
pub mod bulk_exporters;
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
pub mod world;
