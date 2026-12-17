//! Port of packages/generator/src/topology/heightmap-generator-stamp-island-cluster.ts.

use super::get_blob_power::clamp;
use super::heightmap_generator::{HeightmapGenerator, StraitDirection};
use rustc_hash::FxHashSet;
use std::f64::consts::PI;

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

    /// Carves an organic crooked/curved Mediterranean gateway strait.
    pub fn carve_crooked_mediterranean_strait(&mut self) {
        self.has_data = true;
        let mouth_y = self.rng.range(0.38, 0.62);
        let knee_sign = if self.rng.next() < 0.5 { 1.0 } else { -1.0 };
        let knee1_y = clamp(mouth_y + knee_sign * self.rng.range(0.09, 0.14), 0.24, 0.76);
        let knee2_y = clamp(mouth_y - knee_sign * self.rng.range(0.04, 0.09), 0.32, 0.68);
        let inner_y = clamp(0.49 + self.rng.range(-0.06, 0.06), 0.38, 0.62);
        let n = self.mesh.cell_count as usize;

        // 1. Organic FBM-warped outer oceanic funnel gulf opening onto the gateway border (tx = 0)
        for c in 0..n {
            let tx = self.cell_nx(c);
            if tx > 0.22 {
                continue;
            }
            let ty = self.cell_ny(c);
            let rx = self.raw_nx[c] as f64;
            let ry = self.raw_ny[c] as f64;
            let warp = 0.32 * self.warp_noise.fbm(rx * 5.4 + 2.1, ry * 5.4 - 3.7, 3);
            let d_bay = crate::math::len2(tx / 0.115, (ty - mouth_y) / 0.20) + warp;
            if d_bay < 1.0 {
                let u = clamp(1.0 - d_bay, 0.0, 1.0);
                let s = u * u * (3.0 - 2.0 * u);
                self.h[c] = (self.h[c] as f64 * (1.0 - s) + (5.5 + 4.5 * (1.0 - s)) * s) as f32;
                if d_bay < 0.78 {
                    self.strait_channel_cells.push(c);
                }
            }
        }

        // 2. Bent multi-segment Delaunay spine from outer gulf into central Mediterranean sea
        let wp0 = self.find_cell_at_norm(0.02, mouth_y);
        let wp1 = self.find_cell_at_norm(0.14, knee1_y);
        let wp2 = self.find_cell_at_norm(0.27, knee2_y);
        let wp3 = self.find_cell_at_norm(0.42, inner_y);

        let mut used = FxHashSet::default();
        let mut spine = self.walk_cell_segment(wp0, wp1, &mut used, false);
        let seg_b = self.walk_cell_segment(wp1, wp2, &mut used, false);
        let seg_c = self.walk_cell_segment(wp2, wp3, &mut used, false);
        spine.extend_from_slice(&seg_b[1..]);
        spine.extend_from_slice(&seg_c[1..]);

        // 3. FBM-modulated BFS channel expansion so bank widths curve and flare asymmetrically
        let id = self.next_run_id();
        let mut queue: Vec<usize> = Vec::new();
        let mut dist_hops = vec![-1i16; n];
        let cell_scale = (n as f64 / 3000.0).sqrt();
        let base_radius_hops = f64::max(1.8, 2.7 * cell_scale);

        for &c in &spine {
            if self.stamp[c] == id {
                continue;
            }
            self.stamp[c] = id;
            dist_hops[c] = 0;
            queue.push(c);
            self.strait_channel_cells.push(c);
            self.h[c] = f64::min(self.h[c] as f64, 6.5) as f32;
        }

        let mut head = 0;
        while head < queue.len() {
            let q = queue[head];
            head += 1;
            let cur_hop = dist_hops[q] as f64;
            let s = self.mesh.cell_neighbor_offsets[q] as usize;
            let e = self.mesh.cell_neighbor_offsets[q + 1] as usize;
            for i in s..e {
                let nb = self.mesh.cell_neighbor_ids[i] as usize;
                if self.stamp[nb] == id {
                    continue;
                }
                let next_hop = cur_hop + 1.0;
                let rx = self.raw_nx[nb] as f64;
                let ry = self.raw_ny[nb] as f64;
                let tx = self.cell_nx(nb);
                let flare = 1.0 + 0.55 * f64::powf(clamp((tx - 0.15) / 0.24, -1.0, 1.0), 2.0);
                let fbm_width = 1.0 + 0.58 * self.warp_noise.fbm(rx * 6.8 - 3.9, ry * 6.8 + 5.1, 3);
                let max_hops = base_radius_hops * flare * clamp(fbm_width, 0.55, 1.65);
                if next_hop <= max_hops + 1.2 {
                    self.stamp[nb] = id;
                    dist_hops[nb] = next_hop as i16;
                    queue.push(nb);
                    if next_hop <= f64::max(1.0, (base_radius_hops * 0.55).round()) {
                        self.strait_channel_cells.push(nb);
                    }
                    let t = clamp(1.0 - next_hop / (max_hops + 1.2), 0.0, 1.0);
                    let smooth_t = t * t * (3.0 - 2.0 * t);
                    let target_depth = 7.0 + 7.0 * (1.0 - smooth_t);
                    let hn = self.h[nb] as f64;
                    self.h[nb] = (hn * (1.0 - smooth_t) + f64::min(hn, target_depth) * smooth_t) as f32;
                }
            }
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

        let is_adjacent = |a: usize, b: usize| -> bool {
            let s = mesh.cell_neighbor_offsets[a] as usize;
            let e = mesh.cell_neighbor_offsets[a + 1] as usize;
            (s..e).any(|i| mesh.cell_neighbor_ids[i] as usize == b)
        };

        // Seed with a 3-cell mutually-adjacent Delaunay triangle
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
            return;
        }

        let mut cluster: Vec<usize> = vec![center, seed_b as usize, seed_c as usize];
        let mut in_cluster: FxHashSet<usize> = cluster.iter().copied().collect();
        let angle = self.rng.range(0.0, PI);
        let dir_x = f64::cos(angle);
        let dir_y = f64::sin(angle);
        let cx0 = self.raw_nx[center] as f64;
        let cy0 = self.raw_ny[center] as f64;

        while (cluster.len() as f64) < target_cells {
            let mut best_cand: i64 = -1;
            let mut best_score = f64::NEG_INFINITY;
            for &cur in &cluster {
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

        let mut moat_seen: FxHashSet<usize> = FxHashSet::default();
        let mut moat_list: Vec<usize> = Vec::new();
        for &c in &cluster {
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
}
