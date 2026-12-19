//! The crooked Mediterranean gateway strait (part of `heightmap-generator-stamp-island-cluster.ts`).

use super::get_blob_power::clamp;
use super::heightmap_generator::HeightmapGenerator;
use rustc_hash::FxHashSet;

impl<'m> HeightmapGenerator<'m> {
    /// 1. Organic FBM-warped outer oceanic funnel gulf opening onto the gateway border (tx = 0).
    fn carve_gateway_gulf(&mut self, mouth_y: f64) {
        let n = self.mesh.cell_count as usize;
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
    }

    /// 2. Bent multi-segment Delaunay spine from outer gulf into central Mediterranean sea.
    fn crooked_strait_spine(&mut self, mouth_y: f64, knee1_y: f64, knee2_y: f64, inner_y: f64) -> Vec<usize> {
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
        spine
    }

    /// 3. FBM-modulated BFS channel expansion so bank widths curve and flare asymmetrically.
    fn widen_strait_channel(&mut self, spine: &[usize]) {
        let n = self.mesh.cell_count as usize;
        let id = self.next_run_id();
        let mut queue: Vec<usize> = Vec::new();
        let mut dist_hops = vec![-1i16; n];
        let cell_scale = (n as f64 / 3000.0).sqrt();
        let base_radius_hops = f64::max(1.8, 2.7 * cell_scale);

        for &c in spine {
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

    /// Carves an organic crooked/curved Mediterranean gateway strait.
    pub fn carve_crooked_mediterranean_strait(&mut self) {
        self.has_data = true;
        let mouth_y = self.rng.range(0.38, 0.62);
        let knee_sign = if self.rng.next() < 0.5 { 1.0 } else { -1.0 };
        let knee1_y = clamp(mouth_y + knee_sign * self.rng.range(0.09, 0.14), 0.24, 0.76);
        let knee2_y = clamp(mouth_y - knee_sign * self.rng.range(0.04, 0.09), 0.32, 0.68);
        let inner_y = clamp(0.49 + self.rng.range(-0.06, 0.06), 0.38, 0.62);
        self.carve_gateway_gulf(mouth_y);
        let spine = self.crooked_strait_spine(mouth_y, knee1_y, knee2_y, inner_y);
        self.widen_strait_channel(&spine);
    }
}
