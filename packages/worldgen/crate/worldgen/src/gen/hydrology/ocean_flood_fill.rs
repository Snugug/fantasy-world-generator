//! Marks which below-sea-level cells are ocean, and lifts the rest out of the sea.

use crate::core::{MeshGraph, WorldCells, PIN_ELEVATION};

/// Floods the ocean (waterbody 0) through below-sea-level cells from the map edge, or, when no
/// submerged cell touches the edge, over the largest submerged region; every other unpinned
/// submerged cell is raised just above sea level.
pub fn flood_fill_ocean(mesh: &MeshGraph, cells: &mut WorldCells) {
    let n = mesh.cell_count as usize;
    let mut queue: Vec<usize> = Vec::new();

    for c in 0..n {
        if mesh.cell_boundary_flags[c] == 1 && (cells.elevation_meters[c] as f64) < 0.0 {
            cells.waterbody_id[c] = 0;
            queue.push(c);
        }
    }

    if queue.is_empty() {
        for c in largest_submerged_component(mesh, cells) {
            cells.waterbody_id[c] = 0;
            queue.push(c);
        }
    } else {
        let mut head = 0;
        while head < queue.len() {
            let cur = queue[head];
            head += 1;
            let s = mesh.cell_neighbor_offsets[cur] as usize;
            let e = mesh.cell_neighbor_offsets[cur + 1] as usize;
            for i in s..e {
                let nb = mesh.cell_neighbor_ids[i] as usize;
                if (cells.elevation_meters[nb] as f64) < 0.0 && cells.waterbody_id[nb] != 0 {
                    cells.waterbody_id[nb] = 0;
                    queue.push(nb);
                }
            }
        }
    }

    for c in 0..n {
        if (cells.elevation_meters[c] as f64) < 0.0
            && cells.waterbody_id[c] != 0
            && (cells.pinned_mask[c] & PIN_ELEVATION) == 0
        {
            cells.elevation_meters[c] = f64::max(2.0, 6.0 + cells.elevation_meters[c] as f64 * 0.004) as f32;
        }
    }
}

/// The largest connected group of below-sea-level cells (the first found among equals).
fn largest_submerged_component(mesh: &MeshGraph, cells: &WorldCells) -> Vec<usize> {
    let n = mesh.cell_count as usize;
    let mut visited = vec![0u8; n];
    let mut largest_comp: Vec<usize> = Vec::new();
    for c in 0..n {
        if (cells.elevation_meters[c] as f64) < 0.0 && visited[c] == 0 {
            let mut comp: Vec<usize> = Vec::new();
            let mut bfs = vec![c];
            visited[c] = 1;
            let mut head = 0;
            while head < bfs.len() {
                let cur = bfs[head];
                head += 1;
                comp.push(cur);
                let s = mesh.cell_neighbor_offsets[cur] as usize;
                let e = mesh.cell_neighbor_offsets[cur + 1] as usize;
                for i in s..e {
                    let nb = mesh.cell_neighbor_ids[i] as usize;
                    if (cells.elevation_meters[nb] as f64) < 0.0 && visited[nb] == 0 {
                        visited[nb] = 1;
                        bfs.push(nb);
                    }
                }
            }
            if comp.len() > largest_comp.len() {
                largest_comp = comp;
            }
        }
    }
    largest_comp
}
