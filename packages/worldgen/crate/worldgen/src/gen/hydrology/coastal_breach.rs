//! Shallow lowland coastal noise-rim breaching (Lindsay 2016 priority-breach for coastal rims)
//! so minor coastal micro-relief bumps within 2–3 cells of the ocean carve cleanly to sea instead
//! of damming lowland basins and spilling hundreds of kilometers inland.

use crate::core::{MeshGraph, WorldCells, PIN_ELEVATION};

/// Breaches shallow coastal rims (`rim_excess <= 18 m` within 3 land hops of the ocean) on low
/// coastal plains (`work_elev < 65 m`) prior to Priority-Flood depression resolution.
pub(crate) fn breach_shallow_coastal_rims(mesh: &MeshGraph, cells: &mut WorldCells, work_elev: &mut [f64]) {
    let Some(routes) = RoutesToSea::flood_inland(mesh, cells, work_elev) else {
        return;
    };
    let candidates = routes.cells_behind_shallow_rims(work_elev);

    let mut path: Vec<usize> = Vec::with_capacity(4);
    for c in candidates {
        routes.carve_to_sea(cells, work_elev, c, &mut path);
    }
}

/// For every land cell within three hops of the ocean: its hop count, the next cell on its way
/// to the sea, and the highest ground along that way (not counting the cell itself for cells
/// read through their next cell).
struct RoutesToSea {
    ocean_dist: Vec<u8>,
    ocean_next: Vec<i32>,
    rim_max: Vec<f64>,
}

impl RoutesToSea {
    /// Floods three land hops inland from every ocean cell, keeping for each land cell the way
    /// to the sea over the lowest rim. `None` if the world has no ocean.
    fn flood_inland(mesh: &MeshGraph, cells: &WorldCells, work_elev: &[f64]) -> Option<Self> {
        let n = mesh.cell_count as usize;
        let mut ocean_dist = vec![u8::MAX; n];
        let mut ocean_next = vec![-1i32; n];
        let mut rim_max = vec![f64::INFINITY; n];
        let mut queue: Vec<usize> = Vec::with_capacity(n / 4);

        for c in 0..n {
            if cells.waterbody_id[c] == 0 {
                ocean_dist[c] = 0;
                rim_max[c] = -1e9;
                queue.push(c);
            }
        }
        if queue.is_empty() {
            return None;
        }

        let mut head = 0usize;
        while head < queue.len() {
            let u = queue[head];
            head += 1;
            let d = ocean_dist[u];
            if d >= 3 {
                continue;
            }
            let s = mesh.cell_neighbor_offsets[u] as usize;
            let e = mesh.cell_neighbor_offsets[u + 1] as usize;
            for i in s..e {
                let nb = mesh.cell_neighbor_ids[i] as usize;
                if cells.waterbody_id[nb] == 0 {
                    continue;
                }
                let step_max = rim_max[u].max(work_elev[nb]);
                if ocean_dist[nb] == u8::MAX {
                    ocean_dist[nb] = d + 1;
                    ocean_next[nb] = u as i32;
                    rim_max[nb] = step_max;
                    queue.push(nb);
                } else if ocean_dist[nb] == d + 1 && step_max < rim_max[nb] {
                    ocean_next[nb] = u as i32;
                    rim_max[nb] = step_max;
                }
            }
        }
        Some(RoutesToSea { ocean_dist, ocean_next, rim_max })
    }

    /// Collect coastal lowland cells sitting behind a shallow noise rim (`<= 16 m` excess within
    /// 2 land cells of the sea), ordered lowest-first so deeper lowland basins carve cleanly to sea.
    fn cells_behind_shallow_rims(&self, work_elev: &[f64]) -> Vec<usize> {
        let n = self.ocean_dist.len();
        let mut candidates: Vec<usize> = Vec::new();
        for c in 0..n {
            if !(2..=3).contains(&self.ocean_dist[c]) || work_elev[c] >= 48.0 {
                continue;
            }
            let next_u = self.ocean_next[c];
            if next_u < 0 {
                continue;
            }
            let barrier = self.rim_max[next_u as usize];
            if barrier > work_elev[c] && barrier - work_elev[c] <= 16.0 {
                candidates.push(c);
            }
        }
        candidates.sort_by(|&a, &b| work_elev[a].total_cmp(&work_elev[b]));
        candidates
    }

    /// Lowers the cells between `c` and the sea into a steady descent from `c`, unless one of
    /// them has a pinned elevation. `path` is scratch space.
    fn carve_to_sea(&self, cells: &mut WorldCells, work_elev: &mut [f64], c: usize, path: &mut Vec<usize>) {
        let (ocean_dist, ocean_next) = (&self.ocean_dist, &self.ocean_next);
        let n = ocean_dist.len();
        let next_u = ocean_next[c];
        if next_u < 0 {
            return;
        }
        path.clear();
        let mut cur = next_u as usize;
        while cur < n && ocean_dist[cur] > 0 && path.len() < 4 {
            if (cells.pinned_mask[cur] & PIN_ELEVATION) != 0 {
                path.clear();
                break;
            }
            path.push(cur);
            let nx = ocean_next[cur];
            if nx < 0 {
                path.clear();
                break;
            }
            cur = nx as usize;
        }
        let plen = path.len();
        if plen == 0 {
            return;
        }
        let base_e = work_elev[c];
        let drop = (base_e - 3.0).max(1.5);
        for (k, &pc) in path.iter().enumerate() {
            let target = (base_e - drop * ((k + 1) as f64 / (plen + 1) as f64)).max(2.0);
            if work_elev[pc] > target {
                work_elev[pc] = target;
                cells.elevation_meters[pc] = target as f32;
            }
        }
    }
}
