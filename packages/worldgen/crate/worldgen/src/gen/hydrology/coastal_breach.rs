//! Shallow lowland coastal noise-rim breaching (Lindsay 2016 priority-breach for coastal rims)
//! so minor coastal micro-relief bumps within 2–3 cells of the ocean carve cleanly to sea instead
//! of damming lowland basins and spilling hundreds of kilometers inland.

use crate::core::{MeshGraph, WorldCells, PIN_ELEVATION};

/// Breaches shallow coastal rims (`rim_excess <= 18 m` within 3 land hops of the ocean) on low
/// coastal plains (`work_elev < 65 m`) prior to Priority-Flood depression resolution.
pub(crate) fn breach_shallow_coastal_rims(mesh: &MeshGraph, cells: &mut WorldCells, work_elev: &mut [f64]) {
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
        return;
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

    // Collect coastal lowland cells sitting behind a shallow noise rim (`<= 16 m` excess within
    // 2 land cells of the sea), ordered lowest-first so deeper lowland basins carve cleanly to sea.
    let mut candidates: Vec<usize> = Vec::new();
    for c in 0..n {
        if !(2..=3).contains(&ocean_dist[c]) || work_elev[c] >= 48.0 {
            continue;
        }
        let next_u = ocean_next[c];
        if next_u < 0 {
            continue;
        }
        let barrier = rim_max[next_u as usize];
        if barrier > work_elev[c] && barrier - work_elev[c] <= 16.0 {
            candidates.push(c);
        }
    }
    candidates.sort_by(|&a, &b| work_elev[a].total_cmp(&work_elev[b]));

    let mut path: Vec<usize> = Vec::with_capacity(4);
    for c in candidates {
        let next_u = ocean_next[c];
        if next_u < 0 {
            continue;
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
            continue;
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
