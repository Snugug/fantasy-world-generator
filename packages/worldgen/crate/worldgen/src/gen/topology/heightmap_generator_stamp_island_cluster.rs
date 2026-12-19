//! Port of packages/generator/src/topology/heightmap-generator-stamp-island-cluster.ts.

use super::get_blob_power::clamp;
use super::heightmap_generator::{HeightmapGenerator, StraitDirection};
use crate::core::MeshGraph;
use rustc_hash::FxHashSet;
use std::f64::consts::PI;

/// A 3-cell mutually-adjacent Delaunay triangle to seed an island at `center`: two of its
/// neighbours, neither on the map boundary nor in a strait, that are neighbours of each other.
fn island_seed_triangle(mesh: &MeshGraph, strait_set: &FxHashSet<usize>, center: usize) -> Option<(usize, usize)> {
    let is_adjacent = |a: usize, b: usize| -> bool {
        let s = mesh.cell_neighbor_offsets[a] as usize;
        let e = mesh.cell_neighbor_offsets[a + 1] as usize;
        (s..e).any(|i| mesh.cell_neighbor_ids[i] as usize == b)
    };

    let mut seed_b: i64 = -1;
    let mut seed_c: i64 = -1;
    let s0 = mesh.cell_neighbor_offsets[center] as usize;
    let e0 = mesh.cell_neighbor_offsets[center + 1] as usize;
    let mut i = s0;
    while i < e0 && seed_b < 0 {
        let nb1 = mesh.cell_neighbor_ids[i] as usize;
        if !(mesh.cell_boundary_flags[nb1] == 1 || strait_set.contains(&nb1)) {
            for j in i + 1..e0 {
                let nb2 = mesh.cell_neighbor_ids[j] as usize;
                if mesh.cell_boundary_flags[nb2] == 1 || strait_set.contains(&nb2) {
                    continue;
                }
                if is_adjacent(nb1, nb2) {
                    seed_b = nb1 as i64;
                    seed_c = nb2 as i64;
                    break;
                }
            }
        }
        i += 1;
    }
    if seed_b < 0 || seed_c < 0 {
        return None;
    }
    Some((seed_b as usize, seed_c as usize))
}

impl<'m> HeightmapGenerator<'m> {
    /// Carves an organic S-curved, 2D-modulated oceanic sound/strait.
    pub fn add_strait(&mut self, width_param: f64, direction: StraitDirection) {
        self.has_data = true;
        let n = self.mesh.cell_count as usize;
        let nf = n as f64;
        let grid_span = nf.sqrt();
        let base_half_width_frac = if width_param < 1.0 {
            clamp(width_param * 1.15, 0.022, 0.18)
        } else {
            clamp((width_param * (5000.0 / f64::max(500.0, nf)).sqrt()) / grid_span, 0.025, 0.15)
        };

        let base_offset = self.rng.range(0.36, 0.64);
        let s_amp = self.rng.range(0.08, 0.16) * (if self.rng.next() < 0.5 { 1.0 } else { -1.0 });
        let s_amp2 = self.rng.range(0.035, 0.075) * (if self.rng.next() < 0.5 { 1.0 } else { -1.0 });
        let s_phase = self.rng.range(0.0, PI * 2.0);
        let s_phase2 = self.rng.range(0.0, PI * 2.0);
        let skew = self.rng.range(-0.18, 0.18);

        for c in 0..n {
            let x = self.cell_nx(c);
            let y = self.cell_ny(c);
            let along = if direction == StraitDirection::Vertical { y } else { x };
            let across = if direction == StraitDirection::Vertical { x } else { y };

            let fbm_wiggle = 0.075 * self.warp_noise.fbm(x * 3.4 + s_phase, y * 3.4 - s_phase * 0.7, 3);
            let center = clamp(
                base_offset
                    + skew * (along - 0.5)
                    + s_amp * f64::sin(along * PI * 1.5 + s_phase)
                    + s_amp2 * f64::sin(along * PI * 3.3 + s_phase2)
                    + fbm_wiggle,
                0.14,
                0.86,
            );

            let signed_delta = across - center;
            let bank_mod_neg = clamp(0.92 + 0.85 * self.warp_noise.fbm(x * 5.6 + 4.1, y * 5.6 - 2.3, 3), 0.32, 1.95);
            let bank_mod_pos = clamp(0.92 + 0.85 * self.warp_noise.fbm(x * 5.6 - 7.3, y * 5.6 + 5.9, 3), 0.32, 1.95);
            let mouth_flare = 1.0 + 0.65 * f64::powf((along - 0.5).abs() * 2.0, 2.0);
            let half_width = base_half_width_frac * mouth_flare * (if signed_delta < 0.0 { bank_mod_neg } else { bank_mod_pos });
            let dist = signed_delta.abs();
            if dist >= half_width {
                continue;
            }

            let u = 1.0 - dist / half_width;
            let strength = u * u * (3.0 - 2.0 * u);
            let islet_keep =
                if u < 0.78 && self.warp_noise.ridge(x * 13.5 + s_phase, y * 13.5 - s_phase2, 2) > 0.82 { 0.35 } else { 1.0 };
            let eff = strength * islet_keep;
            let carved = self.h[c] as f64 * (1.0 - 0.84 * eff) - 11.5 * eff;
            self.h[c] = f64::max(4.0, carved) as f32;
        }
    }

    /// Grows the island `cluster` a cell at a time, up to `target_cells`, along a random axis
    /// through its first cell: each new cell touches two cluster cells and avoids the straits.
    fn grow_island_cluster(&mut self, cluster: &mut Vec<usize>, in_cluster: &mut FxHashSet<usize>, strait_set: &FxHashSet<usize>, seed: [f64; 2], target_cells: f64) {
        let mesh = self.mesh;
        let [tx, ty] = seed;
        let center = cluster[0];
        let angle = self.rng.range(0.0, PI);
        let dir_x = f64::cos(angle);
        let dir_y = f64::sin(angle);
        let cx0 = self.raw_nx[center] as f64;
        let cy0 = self.raw_ny[center] as f64;

        while (cluster.len() as f64) < target_cells {
            let mut best_cand: i64 = -1;
            let mut best_score = f64::NEG_INFINITY;
            for &cur in cluster.iter() {
                let s = mesh.cell_neighbor_offsets[cur] as usize;
                let e = mesh.cell_neighbor_offsets[cur + 1] as usize;
                for i in s..e {
                    let nb = mesh.cell_neighbor_ids[i] as usize;
                    if in_cluster.contains(&nb) || mesh.cell_boundary_flags[nb] == 1 || strait_set.contains(&nb) {
                        continue;
                    }
                    let ns = mesh.cell_neighbor_offsets[nb] as usize;
                    let ne = mesh.cell_neighbor_offsets[nb + 1] as usize;
                    let mut cluster_touches = 0;
                    for j in ns..ne {
                        if in_cluster.contains(&(mesh.cell_neighbor_ids[j] as usize)) {
                            cluster_touches += 1;
                        }
                    }
                    if cluster_touches < 2 {
                        continue;
                    }

                    let dx = self.raw_nx[nb] as f64 - cx0;
                    let dy = self.raw_ny[nb] as f64 - cy0;
                    let along = (dx * dir_x + dy * dir_y).abs();
                    let across = (-dx * dir_y + dy * dir_x).abs();
                    let fbm =
                        self.warp_noise.fbm(self.raw_nx[nb] as f64 * 9.5 + tx * 7.0, self.raw_ny[nb] as f64 * 9.5 - ty * 7.0, 2);
                    let score = along * 1.4 - across * 1.8 + fbm * 0.14 + self.rng.next() * 0.06;
                    if score > best_score {
                        best_score = score;
                        best_cand = nb as i64;
                    }
                }
            }
            if best_cand < 0 {
                break;
            }
            in_cluster.insert(best_cand as usize);
            cluster.push(best_cand as usize);
        }
    }

    /// Raises the island over `cluster` to `peak_h` (lower off its first cell) and sinks a moat around it.
    fn raise_island(&mut self, cluster: &[usize], in_cluster: &FxHashSet<usize>, peak_h: f64) {
        let mesh = self.mesh;
        let mut moat_seen: FxHashSet<usize> = FxHashSet::default();
        let mut moat_list: Vec<usize> = Vec::new();
        for &c in cluster {
            self.island_land_cells.push(c);
            let s = mesh.cell_neighbor_offsets[c] as usize;
            let e = mesh.cell_neighbor_offsets[c + 1] as usize;
            for i in s..e {
                let nb = mesh.cell_neighbor_ids[i] as usize;
                if !in_cluster.contains(&nb) {
                    self.h[nb] = f64::min(self.h[nb] as f64, 10.0) as f32;
                    if moat_seen.insert(nb) {
                        moat_list.push(nb);
                    }
                }
            }
        }
        self.island_moat_cells.extend_from_slice(&moat_list);
        for (i, &c) in cluster.iter().enumerate() {
            let falloff = if i == 0 { 1.0 } else { 0.78 + self.rng.next() * 0.18 };
            self.h[c] = f64::max(26.0, peak_h * falloff) as f32;
        }
    }

    /// Stamps an irregular multi-cell Mediterranean island (`stampIslandCluster(tx, ty, peakH, targetCells = 7)`).
    pub fn stamp_island_cluster(&mut self, tx: f64, ty: f64, peak_h: f64, target_cells: f64) {
        self.has_data = true;
        let center = self.find_cell_at_norm(tx, ty);
        let mesh = self.mesh;
        if mesh.cell_boundary_flags[center] == 1 {
            return;
        }

        let strait_set: FxHashSet<usize> = self.strait_channel_cells.iter().copied().collect();
        if strait_set.contains(&center) {
            return;
        }

        let Some((seed_b, seed_c)) = island_seed_triangle(mesh, &strait_set, center) else {
            return;
        };

        let mut cluster: Vec<usize> = vec![center, seed_b, seed_c];
        let mut in_cluster: FxHashSet<usize> = cluster.iter().copied().collect();
        self.grow_island_cluster(&mut cluster, &mut in_cluster, &strait_set, [tx, ty], target_cells);
        self.raise_island(&cluster, &in_cluster, peak_h);
    }
}
