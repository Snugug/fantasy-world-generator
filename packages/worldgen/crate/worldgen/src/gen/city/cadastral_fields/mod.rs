//! Cadastral fields module (bisect_convex_poly, parcel_produces, resolve_parcel_produce, split_poly_against_corridor_segment).

pub mod bisect_convex_poly;
pub mod parcel_produces;
pub mod resolve_parcel_produce;
pub mod split_poly_against_corridor_segment;

pub use bisect_convex_poly::{
    bisect_convex_poly, build_organic_voronoi_cells, clip_poly_outside_wall_segment, slice_convex_poly_into_strips,
    OrganicVoronoiCell, ParcelProduceContext, ParcelProduceInfo, VoronoiParcelSeed,
};
pub use parcel_produces::{format_trade_good_label, resolve_parcel_output_for_label};
pub use resolve_parcel_produce::{resolve_parcel_produce, ParcelClimate};
pub use split_poly_against_corridor_segment::{
    clip_polygon_half_plane, inset_convex_poly, point_in_poly, polygon_stats,
    split_poly_against_corridor_segment, PolyStats,
};
