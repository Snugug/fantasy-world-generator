//! Which dry land cell each lake cell is filled as, so regions traced from cells run under lakes.

use crate::core::{MeshGraph, WorldState};

/// Assigns each lake cell its nearest dry-land cell by multi-ring BFS so biome and polity polygons run smoothly under lakes.
pub fn get_lake_fill_owner(state: &WorldState) -> Vec<i32> {
    let mesh = &state.mesh;
    let cells = &state.cells;
    let n = mesh.cell_count as usize;
    let mut owner = vec![-1i32; n];
    if n == 0 {
        return owner;
    }
    let mut queue = Vec::with_capacity(n / 8);

    for c in 0..n {
        if cells.waterbody_id[c] == -1 && cells.elevation_meters[c] >= 0.0 {
            owner[c] = c as i32;
        }
    }
    for c in 0..n {
        if cells.waterbody_id[c] < 1 {
            continue;
        }
        let best_land = nearest_dry_neighbor(mesh, &owner, c);
        if best_land >= 0 {
            owner[c] = best_land;
            queue.push(c);
        }
    }

    let mut q_head = 0usize;
    while q_head < queue.len() {
        let ring_end = queue.len();
        for qi in q_head..ring_end {
            let cur = queue[qi];
            let src = owner[cur];
            let ns = mesh.cell_neighbor_offsets[cur] as usize;
            let ne = mesh.cell_neighbor_offsets[cur + 1] as usize;
            for i in ns..ne {
                let nb = mesh.cell_neighbor_ids[i] as usize;
                if cells.waterbody_id[nb] < 1 || owner[nb] != -1 {
                    continue;
                }
                owner[nb] = nearest_neighbor_owner(mesh, &owner, nb, src);
                queue.push(nb);
            }
        }
        q_head = ring_end;
    }
    owner
}

/// The closest dry land cell next to lake cell `c` (lowest index on a tie), or -1 when it has none.
fn nearest_dry_neighbor(mesh: &MeshGraph, owner: &[i32], c: usize) -> i32 {
    let cx = mesh.cell_lon[c] as f64;
    let cy = mesh.cell_lat[c] as f64;
    let cos_lat = (cy * std::f64::consts::PI / 180.0).cos().max(0.15);
    let ns = mesh.cell_neighbor_offsets[c] as usize;
    let ne = mesh.cell_neighbor_offsets[c + 1] as usize;
    let mut best_land = -1i32;
    let mut best_d2 = f64::INFINITY;
    for i in ns..ne {
        let nb = mesh.cell_neighbor_ids[i] as usize;
        if owner[nb] != nb as i32 {
            continue;
        }
        let dx = (mesh.cell_lon[nb] as f64 - cx) * cos_lat;
        let dy = mesh.cell_lat[nb] as f64 - cy;
        let d2 = dx * dx + dy * dy;
        if d2 < best_d2 || (d2 == best_d2 && (best_land < 0 || (nb as i32) < best_land)) {
            best_d2 = d2;
            best_land = nb as i32;
        }
    }
    best_land
}

/// The owner of the already-filled cell closest to lake cell `nb`, by the owner's own position; `src` when none is.
fn nearest_neighbor_owner(mesh: &MeshGraph, owner: &[i32], nb: usize, src: i32) -> i32 {
    let nx = mesh.cell_lon[nb] as f64;
    let ny = mesh.cell_lat[nb] as f64;
    let cos_lat = (ny * std::f64::consts::PI / 180.0).cos().max(0.15);
    let bns = mesh.cell_neighbor_offsets[nb] as usize;
    let bne = mesh.cell_neighbor_offsets[nb + 1] as usize;
    let mut best_owner = src;
    let mut best_d2 = f64::INFINITY;
    for j in bns..bne {
        let adj = mesh.cell_neighbor_ids[j] as usize;
        let cand = owner[adj];
        if cand < 0 {
            continue;
        }
        let cu = cand as usize;
        let dx = (mesh.cell_lon[cu] as f64 - nx) * cos_lat;
        let dy = mesh.cell_lat[cu] as f64 - ny;
        let d2 = dx * dx + dy * dy;
        if d2 < best_d2 || (d2 == best_d2 && cand < best_owner) {
            best_d2 = d2;
            best_owner = cand;
        }
    }
    best_owner
}
