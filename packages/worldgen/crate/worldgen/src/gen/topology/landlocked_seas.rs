//! Raising the water that the open ocean cannot reach into lowland: every landlocked sea of a
//! continental template, or only the small puddles of a pangea.

use super::heightmap_generator::HeightmapGenerator;
use crate::core::{LandmassTemplate as T, MeshGraph};
use crate::gen::noise::Noise2D;

/// Fills the landlocked water of a continents, continent, pangea, or mediterranean heightmap with low land.
pub(super) fn fill_landlocked_seas(gen: &mut HeightmapGenerator<'_>, mesh: &MeshGraph, tpl: T, micro_noise: &Noise2D) {
    if tpl == T::Mediterranean || tpl == T::InlandSea {
        gen.preserve_strait_and_islands();
        fill_detached_mediterranean_pockets(gen, mesh, micro_noise);
        return;
    }
    if !(tpl == T::Continents || tpl == T::Continent || tpl == T::Pangea) {
        return;
    }
    let ocean_reach = ocean_reach(gen, mesh);
    if tpl == T::Pangea {
        fill_small_puddles(gen, mesh, &ocean_reach, micro_noise);
    } else {
        for c in 0..mesh.cell_count as usize {
            if (gen.h[c] as f64) < 20.0 && ocean_reach[c] == 0 {
                raise_to_lowland(gen, micro_noise, c);
            }
        }
    }
}

/// 1 for each water cell the water along the map edge reaches, else 0.
fn ocean_reach(gen: &HeightmapGenerator<'_>, mesh: &MeshGraph) -> Vec<u8> {
    let n = mesh.cell_count as usize;
    let mut ocean_reach = vec![0u8; n];
    let mut oq: Vec<usize> = Vec::new();
    for c in 0..n {
        if mesh.cell_boundary_flags[c] == 1 && (gen.h[c] as f64) < 20.0 {
            ocean_reach[c] = 1;
            oq.push(c);
        }
    }
    let mut qi = 0;
    while qi < oq.len() {
        let u = oq[qi];
        qi += 1;
        let s = mesh.cell_neighbor_offsets[u] as usize;
        let e = mesh.cell_neighbor_offsets[u + 1] as usize;
        for i in s..e {
            let nb = mesh.cell_neighbor_ids[i] as usize;
            if ocean_reach[nb] == 0 && (gen.h[nb] as f64) < 20.0 {
                ocean_reach[nb] = 1;
                oq.push(nb);
            }
        }
    }
    ocean_reach
}

/// Raises cell `c` to low land just above sea level, with a little noise.
fn raise_to_lowland(gen: &mut HeightmapGenerator<'_>, micro_noise: &Noise2D, c: usize) {
    let nx = gen.raw_nx[c] as f64;
    let ny = gen.raw_ny[c] as f64;
    gen.h[c] = (22.4 + f64::max(0.0, micro_noise.fbm(nx * 8.0, ny * 8.0, 2) * 2.6)) as f32;
}

/// Fills each landlocked water body of at most 2% of the cells.
fn fill_small_puddles(gen: &mut HeightmapGenerator<'_>, mesh: &MeshGraph, ocean_reach: &[u8], micro_noise: &Noise2D) {
    let n = mesh.cell_count as usize;
    let mut seen = vec![0u8; n];
    let max_puddle = (n as f64 * 0.02).floor() as usize;
    for c in 0..n {
        if (gen.h[c] as f64) >= 20.0 || ocean_reach[c] != 0 || seen[c] != 0 {
            continue;
        }
        let comp = landlocked_water_body(gen, mesh, ocean_reach, &mut seen, c);
        if comp.len() <= max_puddle {
            for cc in comp {
                raise_to_lowland(gen, micro_noise, cc);
            }
        }
    }
}

/// Keeps the single dominant connected Mediterranean sea body and lifts every disconnected
/// inland puddle to coastal lowland (preserving both open-strait and landlocked great seas).
fn fill_detached_mediterranean_pockets(gen: &mut HeightmapGenerator<'_>, mesh: &MeshGraph, micro_noise: &Noise2D) {
    let n = mesh.cell_count as usize;
    let mut comp = vec![-1i32; n];
    let (mut best_id, mut best_sz, mut next_id) = (-1i32, 0usize, 0i32);
    for c in 0..n {
        if (gen.h[c] as f64) >= 20.0 || comp[c] != -1 {
            continue;
        }
        let cid = next_id;
        next_id += 1;
        let mut q = vec![c];
        comp[c] = cid;
        let mut head = 0;
        while head < q.len() {
            let u = q[head];
            head += 1;
            let s = mesh.cell_neighbor_offsets[u] as usize;
            let e = mesh.cell_neighbor_offsets[u + 1] as usize;
            for &nb in &mesh.cell_neighbor_ids[s..e] {
                let nb = nb as usize;
                if comp[nb] == -1 && (gen.h[nb] as f64) < 20.0 {
                    comp[nb] = cid;
                    q.push(nb);
                }
            }
        }
        if q.len() > best_sz {
            best_sz = q.len();
            best_id = cid;
        }
    }
    for (c, &cid) in comp.iter().enumerate() {
        if cid >= 0 && cid != best_id {
            raise_to_lowland(gen, micro_noise, c);
        }
    }
}

/// The landlocked water cells connected to `c`, marked in `seen`.
fn landlocked_water_body(gen: &HeightmapGenerator<'_>, mesh: &MeshGraph, ocean_reach: &[u8], seen: &mut [u8], c: usize) -> Vec<usize> {
    let mut comp: Vec<usize> = vec![c];
    seen[c] = 1;
    let mut ci = 0;
    while ci < comp.len() {
        let u = comp[ci];
        ci += 1;
        let s = mesh.cell_neighbor_offsets[u] as usize;
        let e = mesh.cell_neighbor_offsets[u + 1] as usize;
        for i in s..e {
            let nb = mesh.cell_neighbor_ids[i] as usize;
            if seen[nb] == 0 && ocean_reach[nb] == 0 && (gen.h[nb] as f64) < 20.0 {
                seen[nb] = 1;
                comp.push(nb);
            }
        }
    }
    comp
}
