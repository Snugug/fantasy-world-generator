//! Heightmap generator add one hill at cell for topology.

use super::get_blob_power::{clamp, GRID_DIM};
use super::heightmap_generator::{HeightmapGenerator, InvertAxes, ModifyTarget};

use rustc_hash::FxHashSet;
use std::f64::consts::PI;

impl<'m> HeightmapGenerator<'m> {
    /// `HeightmapGenerator.sculptAtollRing`.
    pub fn sculpt_atoll_ring(&mut self) {
        self.has_data = true;
        let gap_a = self.rng.range(0.0, PI * 2.0);
        let gap_b = gap_a + self.rng.range(2.2, 3.9);
        let ellip_x = self.rng.range(0.27, 0.33);
        let ellip_y = self.rng.range(0.27, 0.33);
        let tilt = self.rng.range(-0.45, 0.45);
        let cos_t = f64::cos(tilt);
        let sin_t = f64::sin(tilt);

        let (sx, sy) = (self.span_x, self.span_y);
        for c in 0..self.mesh.cell_count as usize {
            let dx = (self.cell_nx(c) - 0.5) * sx;
            let dy = (self.cell_ny(c) - 0.5) * sy;
            let ux = (dx * cos_t + dy * sin_t) / ellip_x;
            let uy = (-dx * sin_t + dy * cos_t) / ellip_y;
            let rx = self.raw_nx[c] as f64;
            let ry = self.raw_ny[c] as f64;
            let warp_r = 0.16 * self.warp_noise.fbm(rx * 5.2 + 1.9, ry * 5.2 - 2.7, 3);
            let r = crate::math::len2(ux, uy) + warp_r;
            let theta = f64::atan2(uy, ux);
            let d_a = f64::atan2(f64::sin(theta - gap_a), f64::cos(theta - gap_a)).abs();
            let d_b = f64::atan2(f64::sin(theta - gap_b), f64::cos(theta - gap_b)).abs();
            let in_pass = d_a < 0.22 || d_b < 0.16;

            if r < 0.62 {
                self.h[c] = clamp(8.0 + r * 9.0, 4.0, 15.0) as f32;
            } else if r <= 1.24 && !in_pass {
                let crest = 1.0 - (r - 0.93).abs() / 0.31;
                let motu_mod = 0.72 + 0.55 * self.warp_noise.fbm(rx * 11.5 - 4.1, ry * 11.5 + 3.3, 3);
                self.h[c] = clamp(14.0 + crest * 22.0 * motu_mod, 10.0, 42.0) as f32;
            } else if in_pass && r <= 1.32 {
                self.h[c] = 9.0;
            } else {
                let outer = clamp((r - 1.24) / 0.6, 0.0, 1.0);
                self.h[c] = clamp(13.0 * (1.0 - outer) + 3.0, 2.0, 14.0) as f32;
            }
        }

        let ring_count = 18;
        for i in 0..ring_count {
            let theta = (i as f64 / ring_count as f64) * PI * 2.0 + self.rng.range(-0.08, 0.08);
            let d_a = f64::atan2(f64::sin(theta - gap_a), f64::cos(theta - gap_a)).abs();
            let d_b = f64::atan2(f64::sin(theta - gap_b), f64::cos(theta - gap_b)).abs();
            if d_a < 0.28 || d_b < 0.22 {
                continue;
            }
            let lx = f64::cos(theta) * ellip_x * 0.93;
            let ly = f64::sin(theta) * ellip_y * 0.93;
            let cx = clamp(0.5 + (lx * cos_t - ly * sin_t) / sx, 0.14, 0.86);
            let cy = clamp(0.5 + (lx * sin_t + ly * cos_t) / sy, 0.14, 0.86);
            let cell = self.find_cell_at_norm(cx, cy);
            let peak = self.rng.range(10.0, 20.0);
            self.add_one_hill_at_cell(cell, peak, false);
        }
    }

    /// Greedy Delaunay walk in canonical `[0, span_x] × [0, span_y]` space.
    pub fn find_canonical_cell(&self, u_target: f64, v_target: f64, hint_cell: i64) -> usize {
        let (sx, sy) = (self.span_x, self.span_y);
        let tx = u_target * sx;
        let ty = v_target * sy;
        let n = self.mesh.cell_count as i64;
        let mut cur = 0.max((n - 1).min(hint_cell)) as usize;
        let dx = self.raw_nx[cur] as f64 * sx - tx;
        let dy = self.raw_ny[cur] as f64 * sy - ty;
        let mut best_dist = dx * dx + dy * dy;

        let mut guard: i64 = 0;
        while {
            let g = guard;
            guard += 1;
            g < n
        } {
            let mut improved = false;
            let s = self.mesh.cell_neighbor_offsets[cur] as usize;
            let e = self.mesh.cell_neighbor_offsets[cur + 1] as usize;
            for i in s..e {
                let nb = self.mesh.cell_neighbor_ids[i] as usize;
                let ndx = self.raw_nx[nb] as f64 * sx - tx;
                let ndy = self.raw_ny[nb] as f64 * sy - ty;
                let d = ndx * ndx + ndy * ndy;
                if d < best_dist - 1e-14 {
                    best_dist = d;
                    cur = nb;
                    improved = true;
                }
            }
            if !improved {
                break;
            }
        }
        cur
    }

    /// `HeightmapGenerator.invert(prob, axes = 'xy')`.
    pub fn invert(&mut self, prob: f64, axes: InvertAxes) {
        let do_x = (axes == InvertAxes::X || axes == InvertAxes::XY) && self.rng.next_unit() < prob;
        let do_y = (axes == InvertAxes::Y || axes == InvertAxes::XY) && self.rng.next_unit() < prob;
        if !do_x && !do_y {
            return;
        }

        if !self.has_data {
            if do_x {
                self.flip_x = !self.flip_x;
            }
            if do_y {
                self.flip_y = !self.flip_y;
            }
            return;
        }

        let n = self.mesh.cell_count as usize;
        let copy = self.h.clone();
        let gd = GRID_DIM as f64;
        for c in 0..n {
            let sx = if do_x { 1.0 - self.raw_nx[c] as f64 } else { self.raw_nx[c] as f64 };
            let sy = if do_y { 1.0 - self.raw_ny[c] as f64 } else { self.raw_ny[c] as f64 };
            let gx = f64::min(gd - 1.0, (sx * gd).floor()) as usize;
            let gy = f64::min(gd - 1.0, (sy * gd).floor()) as usize;
            let src = self.find_canonical_cell(sx, sy, self.grid_hints[gy * GRID_DIM + gx] as i64);
            self.h[c] = copy[src];
        }
    }

    /// `HeightmapGenerator.modify`.
    pub fn modify(&mut self, target: ModifyTarget, add: f64, mult: f64) {
        self.has_data = true;
        let n = self.mesh.cell_count as usize;
        for h in self.h.iter_mut().take(n) {
            let cur = *h as f64;
            match target {
                ModifyTarget::Land => {
                    if cur < 20.0 {
                        continue;
                    }
                    *h = clamp(20.0 + (cur - 20.0) * mult + add, 0.0, 100.0) as f32;
                }
                ModifyTarget::Ocean => {
                    if cur >= 20.0 {
                        continue;
                    }
                    *h = clamp(cur * mult + add, 0.0, 100.0) as f32;
                }
                ModifyTarget::All => {
                    *h = clamp(cur * mult + add, 0.0, 100.0) as f32;
                }
            }
        }
    }

    /// `HeightmapGenerator.addOneHillAtCell(start, peakH, sharpPeak = false)`.
    pub fn add_one_hill_at_cell(&mut self, start: usize, peak_h: f64, sharp_peak: bool) {
        self.has_data = true;
        let id = self.next_run_id();
        self.stamp[start] = id;
        self.change[start] = peak_h as f32;
        let salt = (id & 63) as f64;

        // True Azgaar FMG FIFO BFS queue
        let mut queue: Vec<usize> = vec![start];
        let mut touched: Vec<usize> = vec![start];
        let mut head = 0;

        while head < queue.len() {
            let q = queue[head];
            head += 1;
            let cur_change = self.change[q] as f64;
            // f64::powf(cur_change, blobPower) is the same for every neighbour: computed once.
            let mut cur_pow: Option<f64> = None;
            let s = self.mesh.cell_neighbor_offsets[q] as usize;
            let e = self.mesh.cell_neighbor_offsets[q + 1] as usize;
            for i in s..e {
                let nb = self.mesh.cell_neighbor_ids[i] as usize;
                if self.stamp[nb] == id {
                    continue;
                }
                self.stamp[nb] = id;
                let fbm_bias = 1.0
                    + 0.035
                        * self.warp_noise.fbm(
                            self.raw_nx[nb] as f64 * 4.8 + salt * 1.37,
                            self.raw_ny[nb] as f64 * 4.8 - salt * 1.13,
                            3,
                        );
                let val = *cur_pow.get_or_insert_with(|| f64::powf(cur_change, self.blob_power)) * (0.9 + self.rng.next_unit() * 0.2) * fbm_bias;
                self.change[nb] = val as f32;
                touched.push(nb);
                if val > 1.0 {
                    queue.push(nb);
                }
            }
        }

        for &c in &touched {
            let delta = self.change[c] as f64;
            if delta <= 0.0 {
                continue;
            }
            let cur = self.h[c] as f64;
            if sharp_peak {
                self.h[c] = f64::min(100.0, cur + delta) as f32;
            } else {
                // Softly compress overlapping continental shield hills above lowland plateau height (h=35)
                let atten = if cur > 35.0 { f64::max(0.2, 1.0 - (cur - 35.0) / 46.0) } else { 1.0 };
                self.h[c] = f64::min(100.0, cur + delta * atten) as f32;
            }
        }
    }

    /// `HeightmapGenerator.addPit`.
    pub fn add_pit(&mut self, count: u32, height_range: [f64; 2], range_x: [f64; 2], range_y: [f64; 2]) {
        self.has_data = true;
        for _ in 0..count {
            let start = self.pick_cell_in_range(range_x, range_y);
            let id = self.next_run_id();
            self.stamp[start] = id;
            self.change[start] = self.rng.range(height_range[0], height_range[1]) as f32;
            let salt = (id & 63) as f64;

            let mut queue: Vec<usize> = vec![start];
            let mut touched: Vec<usize> = vec![start];
            let mut head = 0;

            while head < queue.len() {
                let q = queue[head];
                head += 1;
                let cur_change = self.change[q] as f64;
            // f64::powf(cur_change, blobPower) is the same for every neighbour: computed once.
            let mut cur_pow: Option<f64> = None;
                let s = self.mesh.cell_neighbor_offsets[q] as usize;
                let e = self.mesh.cell_neighbor_offsets[q + 1] as usize;
                for i in s..e {
                    let nb = self.mesh.cell_neighbor_ids[i] as usize;
                    if self.stamp[nb] == id {
                        continue;
                    }
                    self.stamp[nb] = id;
                    let fbm_bias = 1.0
                        + 0.04
                            * self.warp_noise.fbm(
                                self.raw_nx[nb] as f64 * 5.2 - salt * 1.19,
                                self.raw_ny[nb] as f64 * 5.2 + salt * 1.43,
                                3,
                            );
                    let val = *cur_pow.get_or_insert_with(|| f64::powf(cur_change, self.blob_power)) * (0.9 + self.rng.next_unit() * 0.2) * fbm_bias;
                    self.change[nb] = val as f32;
                    touched.push(nb);
                    if val > 1.0 {
                        queue.push(nb);
                    }
                }
            }

            for &c in &touched {
                self.h[c] = f64::max(0.0, self.h[c] as f64 - self.change[c] as f64) as f32;
            }
        }
    }

    /// `HeightmapGenerator.walkCellSegment`.
    pub fn walk_cell_segment(&mut self, from: usize, to: usize, used: &mut FxHashSet<usize>, prefer_land: bool) -> Vec<usize> {
        let mut seg: Vec<usize> = Vec::new();
        let mut cur = from;
        let tx = self.cell_nx(to);
        let ty = self.cell_ny(to);
        let mut guard = 0.0;
        let max_steps = ((self.mesh.cell_count as f64).sqrt() * 3.5).ceil();

        while cur != to && {
            let g = guard;
            guard += 1.0;
            g < max_steps
        } {
            seg.push(cur);
            used.insert(cur);
            let cur_dist = crate::math::len2(tx - self.cell_nx(cur), ty - self.cell_ny(cur));
            if cur_dist < 0.012 {
                break;
            }

            let s = self.mesh.cell_neighbor_offsets[cur] as usize;
            let e = self.mesh.cell_neighbor_offsets[cur + 1] as usize;
            let mut best_nb: i64 = -1;
            let mut best_score = f64::INFINITY;
            for i in s..e {
                let nb = self.mesh.cell_neighbor_ids[i] as usize;
                if used.contains(&nb) && nb != to {
                    continue;
                }
                let d = crate::math::len2(tx - self.cell_nx(nb), ty - self.cell_ny(nb));
                let progress_penalty = if d > cur_dist * 0.98 { 0.03 } else { 0.0 };
                let water_penalty = if prefer_land && (self.h[nb] as f64) < 20.0 { 0.045 } else { 0.0 };
                let jitter = (self.rng.next_unit() - 0.5) * 0.026;
                let score = d * 0.85 + progress_penalty + water_penalty + jitter;
                if score < best_score {
                    best_score = score;
                    best_nb = nb as i64;
                }
            }
            if best_nb < 0 {
                break;
            }
            cur = best_nb as usize;
        }
        seg.push(to);
        used.insert(to);
        seg
    }
}
