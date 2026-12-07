//! Port of the npm package d3-delaunay@6.0.6 (dist/d3-delaunay.mjs), with its bundled
//! dependencies delaunator@5.1.0 and robust-predicates@3.0.3 (`orient2d`).
//!
//! API (mirrors the JS):
//! * `Delaunay::new(points: Vec<f64>)` = `new Delaunay(Float64Array)`; `Delaunay::from(&items, fx,
//!   fy)` = `Delaunay.from(items, fx, fy)`. Fields `points`, `triangles` (`i32`), `halfedges`,
//!   `hull`, `inedges`, `collinear`; methods `neighbors(i)` / `for_each_neighbor(i, f)`,
//!   `find(x, y, i)`, `hull_polygon()`, `triangle_polygon(i)`, `voronoi([xmin, ymin, xmax, ymax])`.
//! * `Voronoi`: `cell_polygon(i)` (closed ring or `None`), `contains(i, x, y)`, `neighbors(i)`,
//!   fields `circumcenters`, `vectors`.
//! * `Delaunator::new(&coords)`: `triangles`, `halfedges`, `hull`.

pub mod delaunator;
pub mod delaunay;
pub mod robust_predicates;
pub mod voronoi;

pub use delaunator::Delaunator;
pub use delaunay::Delaunay;
pub use robust_predicates::orient2d;
pub use voronoi::Voronoi;
