//! Sculpt plate hill for tectonics.

use super::add_plate::pair_key;
use super::build_warp_grid::smoothstep;
use super::find_nearest_cell::TectonicTopologyFindNearestCell;
use crate::core::{LandmassTemplate as T, TectonicCrustKind};

use rustc_hash::FxHashSet;

impl<'g, 'm> TectonicTopologyFindNearestCell<'g, 'm> {
    /// Damps a hill step into `nb` inside `rift_block_dist` of a spreading rift (not on `continents` regimes).
    fn damp_by_rift(&self, nb: usize, rift_block_dist: f64, damp: &mut f64) {
        let is_cont = self.tpl == T::Continents || self.tpl == T::Continent;
        if rift_block_dist > 0.0 && !is_cont {
            let d_rift = self.fields.rift_clear_field.dist[nb] as f64;
            if d_rift < rift_block_dist {
                let t_r = smoothstep(rift_block_dist * 0.25, rift_block_dist, d_rift);
                *damp *= 0.28 + 0.72 * t_r;
                if d_rift < rift_block_dist * 0.48 {
                    *damp *= 0.30;
                }
            }
        }
    }

    /// A hill step out of its owner plate into `nb`: damped across a divergent pair, and given a
    /// steeper `step_pow` onto an oceanic plate.
    fn step_across_plate_border(&self, nb: usize, owner_plate_id: u32, base_pow: f64, step_pow: &mut f64, damp: &mut f64) {
        let tpl = self.tpl;
        let is_cont = tpl == T::Continents || tpl == T::Continent;
        let nb_plate_id = self.args.cells.plate_id[nb] as u32;
        if owner_plate_id > 0 && nb_plate_id != owner_plate_id {
            if self.divergent_pairs.contains(&pair_key(owner_plate_id, nb_plate_id)) {
                if !is_cont {
                    *damp *= 0.22;
                }
            } else if self.plates[nb_plate_id as usize - 1].crust_kind == TectonicCrustKind::Oceanic {
                let drop_pow = if matches!(tpl, T::Pangea | T::OldWorld | T::Mediterranean | T::InlandSea) {
                    self.line_power
                } else {
                    self.shelf_blob_power
                };
                *step_pow = f64::min(base_pow, drop_pow);
            }
        }
    }

    /// Damps a hill step into `nb` at `(cx, cy)` towards the map rim, along a noise-warped ellipse
    /// (`continents` regimes and `pangea` only).
    fn damp_by_map_rim(&self, nb: usize, cx: f64, cy: f64, damp: &mut f64) {
        let tpl = self.tpl;
        let is_cont = tpl == T::Continents || tpl == T::Continent;
        if is_cont {
            let dx_e = (self.cell_u[nb] as f64 - 0.5) * 2.0;
            let dy_e = (self.cell_v[nb] as f64 - 0.5) * 2.0;
            let ellip_dist = 1.0 - crate::math::len2(dx_e, dy_e);
            let edge_warp = 0.14 * self.noise.fbm(cx * 2.3 + 1.5, cy * 2.3 - 2.4, 3)
                + 0.045 * self.detail_noise.fbm(cx * 6.0 - 3.1, cy * 6.0 + 4.2, 2);
            let eff_clear = ellip_dist * 0.5 + edge_warp;
            if eff_clear < 0.095 {
                *damp *= 0.20 + 0.80 * smoothstep(-0.02, 0.095, eff_clear);
            }
        } else if tpl == T::Pangea {
            let dx_e = (self.cell_u[nb] as f64 - 0.5) * 2.0;
            let dy_e = (self.cell_v[nb] as f64 - 0.5) * 2.0;
            let ellip_dist = 1.0 - crate::math::len2(dx_e, dy_e);
            let edge_warp = 0.11 * self.noise.fbm(cx * 2.4 + 2.1, cy * 2.4 - 1.7, 3)
                + 0.035 * self.detail_noise.fbm(cx * 6.2 - 2.9, cy * 6.2 + 3.8, 2);
            let eff_clear = ellip_dist * 0.5 + edge_warp;
            if eff_clear < 0.145 {
                *damp *= 0.16 + 0.84 * smoothstep(0.015, 0.145, eff_clear);
            }
        }
    }

    /// Adds the hill the BFS left in `bfs_change` over `touched` to the heights: outright for a
    /// sharp peak, else flattening towards the template's shield cap.
    fn raise_plate_hill(&mut self, touched: &[usize], sharp_peak: bool) {
        let tpl = self.tpl;
        let h = &mut self.args.gen.h;
        for &c in touched {
            let delta = self.bfs_change[c] as f64;
            if delta <= 0.0 {
                continue;
            }
            let cur = h[c] as f64;
            if sharp_peak {
                h[c] = f64::min(96.0, cur + delta) as f32;
            } else {
                let max_shield = if tpl == T::Pangea {
                    42.0
                } else if tpl == T::OldWorld {
                    49.0
                } else {
                    47.0
                };
                let headroom = f64::max(0.0, (max_shield - cur) / max_shield);
                let eff_delta = if cur < 24.0 { delta } else { delta * (0.34 + 0.66 * headroom) };
                h[c] = f64::min(max_shield, cur + eff_delta * (if cur < 23.0 { 1.0 } else { f64::max(0.14, headroom * 1.22) })) as f32;
            }
        }
    }

    /// `sculptPlateHill(startCell, peakH, ownerPlateId, riftBlockDist, basePow = blobPower, sharpPeak = false)`.
    pub fn sculpt_plate_hill(
        &mut self,
        start_cell: usize,
        peak_h: f64,
        owner_plate_id: u32,
        rift_block_dist: f64,
        base_pow: f64,
        sharp_peak: bool,
    ) {
        let id = self.next_bfs_id();
        self.bfs_stamp[start_cell] = id;
        self.bfs_change[start_cell] = peak_h as f32;
        let salt_x = (id & 63) as f64 * 1.37;
        let salt_y = (id & 63) as f64 * 1.13;
        let mesh = self.mesh;

        let mut queue: Vec<usize> = vec![start_cell];
        let mut touched: Vec<usize> = vec![start_cell];
        let mut head = 0;

        while head < queue.len() {
            let q = queue[head];
            head += 1;
            let cur_change = self.bfs_change[q] as f64;
            let mut last_pow: Option<(u64, f64)> = None;
            let s = mesh.cell_neighbor_offsets[q] as usize;
            let e = mesh.cell_neighbor_offsets[q + 1] as usize;
            for i in s..e {
                let nb = mesh.cell_neighbor_ids[i] as usize;
                if self.bfs_stamp[nb] == id {
                    continue;
                }
                self.bfs_stamp[nb] = id;

                let cx = self.cell_x[nb] as f64;
                let cy = self.cell_y[nb] as f64;
                let fbm_bias = 1.0 + 0.038 * self.detail_noise.fbm(cx * 4.5 + salt_x, cy * 4.5 - salt_y, 3);
                let mut step_pow = base_pow;
                let mut damp = 1.0;

                self.damp_by_rift(nb, rift_block_dist, &mut damp);
                self.step_across_plate_border(nb, owner_plate_id, base_pow, &mut step_pow, &mut damp);
                self.damp_by_map_rim(nb, cx, cy, &mut damp);

                let p = match last_pow {
                    Some((bits, v)) if bits == step_pow.to_bits() => v,
                    _ => {
                        let v = f64::powf(cur_change, step_pow);
                        last_pow = Some((step_pow.to_bits(), v));
                        v
                    }
                };
                let val = p * (0.9 + self.rng.next_unit() * 0.2) * fbm_bias * damp;
                self.bfs_change[nb] = val as f32;
                touched.push(nb);
                if val > 1.0 {
                    queue.push(nb);
                }
            }
        }

        self.raise_plate_hill(&touched, sharp_peak);
    }

    /// `sculptPit(startCell, depthH, pitPow = blobPower)`.
    pub fn sculpt_pit(&mut self, start_cell: usize, depth_h: f64, pit_pow: f64) {
        let id = self.next_bfs_id();
        self.bfs_stamp[start_cell] = id;
        self.bfs_change[start_cell] = depth_h as f32;
        let salt_x = (id & 63) as f64 * 1.19;
        let salt_y = (id & 63) as f64 * 1.43;
        let mesh = self.mesh;

        let mut queue: Vec<usize> = vec![start_cell];
        let mut touched: Vec<usize> = vec![start_cell];
        let mut head = 0;

        while head < queue.len() {
            let q = queue[head];
            head += 1;
            let cur_change = self.bfs_change[q] as f64;
            let mut pit_cur_pow: Option<f64> = None;
            let s = mesh.cell_neighbor_offsets[q] as usize;
            let e = mesh.cell_neighbor_offsets[q + 1] as usize;
            for i in s..e {
                let nb = mesh.cell_neighbor_ids[i] as usize;
                if self.bfs_stamp[nb] == id {
                    continue;
                }
                self.bfs_stamp[nb] = id;
                let fbm_bias =
                    1.0 + 0.04 * self.detail_noise.fbm(self.cell_x[nb] as f64 * 5.0 - salt_x, self.cell_y[nb] as f64 * 5.0 + salt_y, 3);
                let val = *pit_cur_pow.get_or_insert_with(|| f64::powf(cur_change, pit_pow)) * (0.9 + self.rng.next_unit() * 0.2) * fbm_bias;
                self.bfs_change[nb] = val as f32;
                touched.push(nb);
                if val > 1.0 {
                    queue.push(nb);
                }
            }
        }

        let h = &mut self.args.gen.h;
        for &c in &touched {
            h[c] = f64::max(1.5, h[c] as f64 - self.bfs_change[c] as f64) as f32;
        }
    }

    /// `walkSpine(fromCell, toCell, used, preferLand, bandMask?)`.
    pub fn walk_spine(
        &mut self,
        from_cell: usize,
        to_cell: usize,
        used: &mut FxHashSet<usize>,
        prefer_land: bool,
        band_mask: Option<&[u8]>,
    ) -> Vec<usize> {
        let mut seg: Vec<usize> = Vec::new();
        let mut cur = from_cell;
        let tx = self.cell_x[to_cell] as f64;
        let ty = self.cell_y[to_cell] as f64;
        let mut guard = 0.0;
        let max_steps = ((self.n as f64).sqrt() * 3.0).ceil();
        let mesh = self.mesh;

        while cur != to_cell && {
            let g = guard;
            guard += 1.0;
            g < max_steps
        } {
            seg.push(cur);
            used.insert(cur);
            let cur_dist = crate::math::len2(tx - self.cell_x[cur] as f64, ty - self.cell_y[cur] as f64);
            if cur_dist < 0.015 {
                break;
            }

            let s = mesh.cell_neighbor_offsets[cur] as usize;
            let e = mesh.cell_neighbor_offsets[cur + 1] as usize;
            let mut best_nb: i64 = -1;
            let mut best_score = f64::INFINITY;
            for i in s..e {
                let nb = mesh.cell_neighbor_ids[i] as usize;
                if used.contains(&nb) && nb != to_cell {
                    continue;
                }
                let d = crate::math::len2(tx - self.cell_x[nb] as f64, ty - self.cell_y[nb] as f64);
                let progress_penalty = if d > cur_dist * 0.98 { 0.032 } else { 0.0 };
                let water_penalty = if prefer_land && (self.args.gen.h[nb] as f64) < 19.5 { 0.07 } else { 0.0 };
                let off_band_penalty = match band_mask {
                    Some(m) if m[nb] == 0 => 0.045,
                    _ => 0.0,
                };
                let jitter = (self.rng.next_unit() - 0.5) * 0.026;
                let score = d * 0.85 + progress_penalty + water_penalty + off_band_penalty + jitter;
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
        seg.push(to_cell);
        used.insert(to_cell);
        seg
    }
}
