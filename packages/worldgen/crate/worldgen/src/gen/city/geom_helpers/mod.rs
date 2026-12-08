//! Port of packages/generator/src/city/geom-helpers.ts (barrel) and the geom-helpers/ directory.

pub mod circle_occupancy_grid;
pub mod clip_ring_to_square_box;
pub mod segment_clearance_grid;

pub use circle_occupancy_grid::{
    cross_poly, dist_point_to_segment, dist_point_to_segment_sq, gear_poly, inset_poly, polyline_length,
    segment_intersection, teardrop_poly, u_shape_poly, CircleOccupancyGrid, SegmentHit,
};
pub use clip_ring_to_square_box::{
    clip_ring_to_square_box, ellipse_poly, ensure_closed_unique_ring, ensure_winding, l_shape_poly, point_in_poly,
    polygon_centroid, polygon_signed_area, rect_poly, regular_poly, ring_bbox, rotate_translate, trapezoid_poly, Pt,
};
pub use segment_clearance_grid::SegmentClearanceGrid;
