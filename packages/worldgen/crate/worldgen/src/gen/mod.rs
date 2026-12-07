//! Port of packages/generator/src (`@fantasy-maps/generator`). One module per TS file or directory.

pub mod det_geo;
pub mod det_math;
pub mod economy_trade;
pub mod land_network;
pub mod land_routes;
pub mod min_heap;
pub mod rail;
pub mod road_economy;
pub mod road_graph;
#[path = "r2_pending_routes.rs"]
pub mod routes;
pub mod settlement_commerce;
pub mod spline;
pub mod vendor;
pub mod voronoi_geom;
