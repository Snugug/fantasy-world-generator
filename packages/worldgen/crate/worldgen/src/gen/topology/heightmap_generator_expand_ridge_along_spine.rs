//! Port of packages/generator/src/topology/heightmap-generator-expand-ridge-along-spine.ts.

use super::get_blob_power::clamp;
use super::heightmap_generator::HeightmapGenerator;

use rustc_hash::FxHashSet;
use std::f64::consts::PI;

impl<'m> HeightmapGenerator<'m> {
    /// `HeightmapGenerator.traceJitteredSpine`.
    pub fn trace_jittered_spine(
        &mut self,
        range_x: [f64; 2],
        range_y: [f64; 2],
        min_span_frac: f64,
        max_span_frac: f64,
        prefer_land: bool,
    ) -> Vec<usize> {
        let mut start: i64 = -1;
        let mut end: i64 = -1;

        if prefer_land {
            let mut land_in_box: Vec<usize> = Vec::new();
            for c in 0..self.mesh.cell_count as usize {
                let x = self.cell_nx(c);
                let y = self.cell_ny(c);
                if self.h[c] as f64 >= 21.0 && x >= range_x[0] && x <= range_x[1] && y >= range_y[0] && y <= range_y[1] {
                    land_in_box.push(c);
                }
            }
            if land_in_box.len() >= 12 {
                for attempt in 0..60 {
                    let c_a = *self.rng.pick(&land_in_box);
                    let c_b = *self.rng.pick(&land_in_box);
                    let dist = crate::math::len2(self.cell_nx(c_b) - self.cell_nx(c_a), self.cell_ny(c_b) - self.cell_ny(c_a));
                    if dist >= min_span_frac && dist <= max_span_frac {
                        start = c_a as i64;
                        end = c_b as i64;
                        break;
                    }
                    if attempt == 59 {
                        start = c_a as i64;
                        end = c_b as i64;
                    }
                }
            }
        }

        if start < 0 || end < 0 {
            for _ in 0..45 {
                let c_a = self.pick_cell_in_range(range_x, range_y);
                let c_b = self.pick_cell_in_range(range_x, range_y);
                let dist = crate::math::len2(self.cell_nx(c_b) - self.cell_nx(c_a), self.cell_ny(c_b) - self.cell_ny(c_a));
                start = c_a as i64;
                end = c_b as i64;
                if dist >= min_span_frac && dist <= max_span_frac {
                    break;
                }
            }
        }
        let start = start as usize;
        let end = end as usize;

        // Curved midpoint deflection so tectonic belts and trenches arc organically
        let sx = self.cell_nx(start);
        let sy = self.cell_ny(start);
        let ex = self.cell_nx(end);
        let ey = self.cell_ny(end);
        let mid_x = (sx + ex) * 0.5;
        let mid_y = (sy + ey) * 0.5;
        let dx = ex - sx;
        let dy = ey - sy;
        let bend = (self.rng.next() - 0.5) * 0.32;
        let wp_x = clamp(mid_x - dy * bend, 0.04, 0.96);
        let wp_y = clamp(mid_y + dx * bend, 0.04, 0.96);
        let waypoint = self.find_cell_at_norm(wp_x, wp_y);

        let mut used = FxHashSet::default();
        let mut first_half = self.walk_cell_segment(start, waypoint, &mut used, prefer_land);
        let second_half = self.walk_cell_segment(waypoint, end, &mut used, prefer_land);
        first_half.extend_from_slice(&second_half[1..]);
        first_half
    }

    /// How high the ridge stands at the spine cell `c`, a fraction `u` along it: tapered at the
    /// ends, dipped at the two passes `pass_pos` and roughened by ridged noise.
    fn spine_prominence(&self, c: usize, u: f64, [pass_pos_a, pass_pos_b]: [f64; 2], ridge_salt: f64) -> f64 {
        let end_taper = f64::sin(PI * clamp(u, 0.06, 0.94));
        let pass_dip_a = 1.0 - 0.42 * f64::exp(-f64::powf(u - pass_pos_a, 2.0) / 0.0028);
        let pass_dip_b = 1.0 - 0.38 * f64::exp(-f64::powf(u - pass_pos_b, 2.0) / 0.0028);
        let ridge_mod = 0.78
            + 0.44
                * self.warp_noise.ridge(
                    self.raw_nx[c] as f64 * 11.0 + ridge_salt * 3.1,
                    self.raw_ny[c] as f64 * 11.0 - ridge_salt * 2.3,
                    3,
                );
        let prominence = (0.64 + 0.36 * end_taper) * pass_dip_a * pass_dip_b * ridge_mod;
        prominence
    }

    /// Sprout occasional lateral spur ridges (Azgaar FMG `i % 6 === 0`): up to two random steps
    /// from the spine cell `c`.
    fn sprout_spur(&mut self, c: usize, id: u32, queue: &mut Vec<usize>, touched: &mut Vec<usize>) {
        let mut spur_cur = c;
        for _ in 0..2 {
            let s = self.mesh.cell_neighbor_offsets[spur_cur] as f64;
            let e = self.mesh.cell_neighbor_offsets[spur_cur + 1] as f64;
            if e <= s {
                break;
            }
            let nb = self.mesh.cell_neighbor_ids[self.rng.int(s, e - 1.0) as usize] as usize;
            if self.stamp[nb] == id {
                break;
            }
            self.stamp[nb] = id;
            self.change[nb] = (self.change[spur_cur] as f64 * (0.72 + self.rng.next() * 0.14)) as f32;
            queue.push(nb);
            touched.push(nb);
            spur_cur = nb;
        }
    }

    /// Spreads the ridge outwards from the queued spine and spur cells, decaying by `line_power`.
    fn spread_ridge(&mut self, id: u32, mut queue: Vec<usize>, touched: &mut Vec<usize>) {
        let mut head = 0;
        while head < queue.len() {
            let q = queue[head];
            head += 1;
            let cur_val = self.change[q] as f64;
            let mut cur_pow: Option<f64> = None;
            if cur_val <= 1.8 {
                continue;
            }
            let s = self.mesh.cell_neighbor_offsets[q] as usize;
            let e = self.mesh.cell_neighbor_offsets[q + 1] as usize;
            for i in s..e {
                let nb = self.mesh.cell_neighbor_ids[i] as usize;
                if self.stamp[nb] == id {
                    continue;
                }
                let next_val = *cur_pow.get_or_insert_with(|| f64::powf(cur_val, self.line_power)) * (0.88 + self.rng.next() * 0.24);
                if next_val > 1.6 {
                    self.stamp[nb] = id;
                    self.change[nb] = next_val as f32;
                    touched.push(nb);
                    queue.push(nb);
                }
            }
        }
    }

    /// Adds the ridge left in `change` over `touched` to the heights (damped under water when
    /// the ridge prefers land).
    fn raise_ridge(&mut self, touched: &[usize], prefer_land: bool) {
        for &c in touched {
            let boost = self.change[c] as f64;
            if boost <= 0.0 {
                continue;
            }
            let factor = if prefer_land {
                if self.h[c] as f64 >= 19.0 {
                    1.0
                } else {
                    0.42
                }
            } else {
                1.0
            };
            self.h[c] = f64::min(99.0, self.h[c] as f64 + boost * factor) as f32;
        }
    }

    /// `HeightmapGenerator.expandRidgeAlongSpine`.
    pub fn expand_ridge_along_spine(&mut self, spine: &[usize], peak_base: f64, prefer_land: bool, ridge_salt: f64) {
        if spine.len() < 3 {
            return;
        }
        let id = self.next_run_id();
        let pass_pos_a = self.rng.range(0.28, 0.48);
        let pass_pos_b = self.rng.range(0.58, 0.78);

        let mut queue: Vec<usize> = Vec::new();
        let mut touched: Vec<usize> = Vec::new();
        let len = spine.len();

        for (i, &c) in spine.iter().enumerate() {
            if self.stamp[c] == id {
                continue;
            }
            let u = i as f64 / f64::max(1.0, (len - 1) as f64);
            let prominence = self.spine_prominence(c, u, [pass_pos_a, pass_pos_b], ridge_salt);

            self.stamp[c] = id;
            self.change[c] = (peak_base * prominence) as f32;
            queue.push(c);
            touched.push(c);

            // Sprout occasional lateral spur ridges (Azgaar FMG `i % 6 === 0`)
            if i % 6 == 0 && i > 1 && (i as i64) < len as i64 - 2 {
                self.sprout_spur(c, id, &mut queue, &mut touched);
            }
        }

        self.spread_ridge(id, queue, &mut touched);
        self.raise_ridge(&touched, prefer_land);
    }

    /// `HeightmapGenerator.addRange(count, heightRange, rangeX, rangeY, preferLand = true)`.
    pub fn add_range(&mut self, count: u32, height_range: [f64; 2], range_x: [f64; 2], range_y: [f64; 2], prefer_land: bool) {
        self.has_data = true;
        for k in 0..count {
            let spine = self.trace_jittered_spine(range_x, range_y, 0.14, 0.48, prefer_land);
            let peak = self.rng.range(height_range[0], height_range[1]);
            self.expand_ridge_along_spine(&spine, peak, prefer_land, k as f64);
        }
    }

    /// Adds an oblique curved peninsular mountain/hill spine between `(tx0, ty0)` and `(tx1, ty1)`.
    #[allow(clippy::too_many_arguments)]
    pub fn add_peninsula_spine(&mut self, tx0: f64, ty0: f64, tx1: f64, ty1: f64, peak_h: f64, salt: f64) {
        self.has_data = true;
        let dx = tx1 - tx0;
        let dy = ty1 - ty0;
        let bend = (self.rng.next() - 0.5) * 0.36;
        let wp_x = clamp((tx0 + tx1) * 0.5 - dy * bend, 0.05, 0.95);
        let wp_y = clamp((ty0 + ty1) * 0.5 + dx * bend, 0.05, 0.95);
        let c_start = self.find_cell_at_norm(tx0, ty0);
        let c_mid = self.find_cell_at_norm(wp_x, wp_y);
        let c_end = self.find_cell_at_norm(tx1, ty1);
        let mut used = FxHashSet::default();
        let mut s1 = self.walk_cell_segment(c_start, c_mid, &mut used, false);
        let s2 = self.walk_cell_segment(c_mid, c_end, &mut used, false);
        s1.extend_from_slice(&s2[1..]);
        self.expand_ridge_along_spine(&s1, peak_h, false, salt);
    }

    /// `HeightmapGenerator.addTrough`.
    pub fn add_trough(&mut self, count: u32, height_range: [f64; 2], range_x: [f64; 2], range_y: [f64; 2]) {
        self.has_data = true;

        for _ in 0..count {
            let spine = self.trace_jittered_spine(range_x, range_y, 0.14, 0.48, false);
            if spine.len() < 3 {
                continue;
            }

            let id = self.next_run_id();
            let depth_base = self.rng.range(height_range[0], height_range[1]);
            let mut queue: Vec<usize> = Vec::new();
            let mut touched: Vec<usize> = Vec::new();
            let len = spine.len();

            for (i, &c) in spine.iter().enumerate() {
                if self.stamp[c] == id {
                    continue;
                }
                let u = i as f64 / f64::max(1.0, (len - 1) as f64);
                let taper = 0.52 + 0.48 * f64::sin(PI * u);
                self.stamp[c] = id;
                self.change[c] = (depth_base * taper * (0.86 + self.rng.next() * 0.28)) as f32;
                queue.push(c);
                touched.push(c);
            }

            let mut head = 0;
            while head < queue.len() {
                let q = queue[head];
                head += 1;
                let cur_val = self.change[q] as f64;
            let mut cur_pow: Option<f64> = None;
                if cur_val <= 1.6 {
                    continue;
                }
                let s = self.mesh.cell_neighbor_offsets[q] as usize;
                let e = self.mesh.cell_neighbor_offsets[q + 1] as usize;
                for i in s..e {
                    let nb = self.mesh.cell_neighbor_ids[i] as usize;
                    if self.stamp[nb] == id {
                        continue;
                    }
                    let next_val = *cur_pow.get_or_insert_with(|| f64::powf(cur_val, self.line_power)) * (0.82 + self.rng.next() * 0.24);
                    if next_val > 1.5 {
                        self.stamp[nb] = id;
                        self.change[nb] = next_val as f32;
                        touched.push(nb);
                        queue.push(nb);
                    }
                }
            }

            for &c in &touched {
                self.h[c] = f64::max(0.0, self.h[c] as f64 - self.change[c] as f64) as f32;
            }
        }
    }
}
