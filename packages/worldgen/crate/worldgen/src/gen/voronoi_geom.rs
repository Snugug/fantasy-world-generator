//! Port of packages/generator/src/voronoi-geom.ts.

pub use crate::core::find_nearest_cell_in;
use crate::core::MeshGraph;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SharedVoronoiEdge {
    pub v0: [f64; 2],
    pub v1: [f64; 2],
    pub midpoint: [f64; 2],
}

pub fn get_shared_voronoi_edge(mesh: &MeshGraph, cell_a: usize, cell_b: usize) -> Option<SharedVoronoiEdge> {
    let s_a = mesh.cell_vertex_offsets[cell_a] as usize;
    let e_a = mesh.cell_vertex_offsets[cell_a + 1] as usize;
    let s_b = mesh.cell_vertex_offsets[cell_b] as usize;
    let e_b = mesh.cell_vertex_offsets[cell_b + 1] as usize;

    let mut v0_id: i64 = -1;
    let mut v1_id: i64 = -1;

    for i in s_a..e_a {
        let va = mesh.cell_vertex_ids[i] as i64;
        for j in s_b..e_b {
            if va == mesh.cell_vertex_ids[j] as i64 {
                if v0_id == -1 {
                    v0_id = va;
                } else if va != v0_id {
                    v1_id = va;
                    break;
                }
            }
        }
        if v1_id != -1 {
            break;
        }
    }

    if v0_id == -1 || v1_id == -1 {
        return None;
    }

    let x0 = mesh.vertex_lon[v0_id as usize] as f64;
    let y0 = mesh.vertex_lat[v0_id as usize] as f64;
    let x1 = mesh.vertex_lon[v1_id as usize] as f64;
    let y1 = mesh.vertex_lat[v1_id as usize] as f64;

    Some(SharedVoronoiEdge { v0: [x0, y0], v1: [x1, y1], midpoint: [(x0 + x1) * 0.5, (y0 + y1) * 0.5] })
}

/// Exact 2D Euclidean `(lon, lat)` nearest-site lookup (`hintCell` defaults to 0 in the TS).
pub fn find_nearest_cell(mesh: &MeshGraph, lon: f64, lat: f64, hint_cell: f64) -> usize {
    if mesh.cell_count == 0 {
        return 0;
    }
    find_nearest_cell_in(mesh.sites(), mesh, lon, lat, hint_cell)
}

/// [`find_nearest_cell`] for many lookups on one mesh.
pub struct NearestCellIndex<'m> {
    mesh: &'m MeshGraph,
}

impl<'m> NearestCellIndex<'m> {
    pub fn new(mesh: &'m MeshGraph) -> NearestCellIndex<'m> {
        NearestCellIndex { mesh }
    }

    /// `findNearestCell(mesh, lon, lat, hintCell)`.
    #[inline]
    pub fn find(&self, lon: f64, lat: f64, hint_cell: f64) -> usize {
        find_nearest_cell(self.mesh, lon, lat, hint_cell)
    }
}
