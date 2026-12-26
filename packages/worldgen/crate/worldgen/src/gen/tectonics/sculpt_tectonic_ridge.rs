//! Sculpt tectonic ridge for tectonics.

use super::build_warp_grid::clamp;
use super::find_nearest_cell::TectonicTopologyFindNearestCell;

use std::f64::consts::PI;

/// Where ranges leave their volcano marks: the tectonic setting they are raised in, and each cell's
/// volcano score and setting, written as ridges are sculpted.
pub struct VolcanoMarks<'p> {
    pub setting_code: u8,
    pub score: &'p mut [f32],
    pub setting: &'p mut [u8],
}

impl<'g, 'm> TectonicTopologyFindNearestCell<'g, 'm> {
    /// How high the ridge stands at the spine cell `c`, a fraction `u` along it: tapered at the
    /// ends, dipped at the two passes `pass_pos` and roughened by ridged noise.
    fn spine_prominence(&self, c: usize, u: f64, [pass_pos_a, pass_pos_b]: [f64; 2], ridge_salt: f64) -> f64 {
        let end_taper = f64::sin(PI * clamp(u, 0.06, 0.94));
        let pass_dip_a = 1.0 - 0.44 * f64::exp(-f64::powf(u - pass_pos_a, 2.0) / 0.0028);
        let pass_dip_b = 1.0 - 0.40 * f64::exp(-f64::powf(u - pass_pos_b, 2.0) / 0.0028);
        let ridge_mod = 0.78
            + 0.44
                * self.detail_noise.ridge(
                    self.cell_x[c] as f64 * 10.5 + ridge_salt * 3.1,
                    self.cell_y[c] as f64 * 10.5 - ridge_salt * 2.3,
                    3,
                );
        (0.62 + 0.38 * end_taper) * pass_dip_a * pass_dip_b * ridge_mod
    }

    /// Sprout natural branching lateral spur ridges (FMG signature!): up to two random steps
    /// from the spine cell `c`.
    fn sprout_spur(&mut self, c: usize, id: u32, prefer_land: bool, queue: &mut Vec<usize>, touched: &mut Vec<usize>) {
        let mesh = self.mesh;
        let mut spur_cur = c;
        for _ in 0..2 {
            let s = mesh.cell_neighbor_offsets[spur_cur] as f64;
            let e = mesh.cell_neighbor_offsets[spur_cur + 1] as f64;
            if e <= s {
                break;
            }
            let nb = mesh.cell_neighbor_ids[self.rng.int(s, e - 1.0) as usize] as usize;
            if self.bfs_stamp[nb] == id {
                break;
            }
            if prefer_land && (self.args.gen.h[nb] as f64) < 19.0 {
                break;
            }
            self.bfs_stamp[nb] = id;
            self.bfs_change[nb] = (self.bfs_change[spur_cur] as f64 * (0.70 + self.rng.next_unit() * 0.16)) as f32;
            queue.push(nb);
            touched.push(nb);
            spur_cur = nb;
        }
    }

    /// Spreads the ridge outwards from the queued spine and spur cells, decaying by `line_power`.
    fn spread_ridge(&mut self, id: u32, mut queue: Vec<usize>, touched: &mut Vec<usize>) {
        let mesh = self.mesh;
        let mut head = 0;
        while head < queue.len() {
            let q = queue[head];
            head += 1;
            let cur_val = self.bfs_change[q] as f64;
            let mut cur_pow: Option<f64> = None;
            if cur_val <= 1.8 {
                continue;
            }
            let s = mesh.cell_neighbor_offsets[q] as usize;
            let e = mesh.cell_neighbor_offsets[q + 1] as usize;
            for i in s..e {
                let nb = mesh.cell_neighbor_ids[i] as usize;
                if self.bfs_stamp[nb] == id {
                    continue;
                }
                let next_val = *cur_pow.get_or_insert_with(|| f64::powf(cur_val, self.line_power)) * (0.87 + self.rng.next_unit() * 0.26);
                if next_val > 1.6 {
                    self.bfs_stamp[nb] = id;
                    self.bfs_change[nb] = next_val as f32;
                    touched.push(nb);
                    queue.push(nb);
                }
            }
        }
    }

    /// Adds the ridge the BFS left in `bfs_change` over `touched` to the heights (barely, under
    /// water, when the ridge prefers land).
    fn raise_ridge(&mut self, touched: &[usize], prefer_land: bool) {
        let h = &mut self.args.gen.h;
        for &c in touched {
            let boost = self.bfs_change[c] as f64;
            if boost <= 0.0 {
                continue;
            }
            let factor = if prefer_land {
                if h[c] as f64 >= 19.5 {
                    1.0
                } else {
                    0.08
                }
            } else {
                1.0
            };
            h[c] = f64::min(97.0, h[c] as f64 + boost * factor) as f32;
        }
    }

    /// FMG `expandRidgeAlongSpine` along a tectonic spine (`sculptTectonicRidge`).
    pub fn sculpt_tectonic_ridge(
        &mut self,
        spine: &[usize],
        peak_base: f64,
        ridge_salt: f64,
        prefer_land: bool,
        volcanoes: VolcanoMarks<'_>,
    ) {
        let VolcanoMarks {
            setting_code: volc_setting_code, score: volc_score_out, setting: volc_setting_out,
        } = volcanoes;
        if spine.len() < 3 {
            return;
        }
        let id = self.next_bfs_id();
        let pass_pos_a = self.rng.range(0.26, 0.46);
        let pass_pos_b = self.rng.range(0.56, 0.78);

        let mut queue: Vec<usize> = Vec::new();
        let mut touched: Vec<usize> = Vec::new();
        let len = spine.len();

        for (i, &c) in spine.iter().enumerate() {
            if self.bfs_stamp[c] == id {
                continue;
            }
            let u = i as f64 / f64::max(1.0, (len - 1) as f64);
            let prominence = self.spine_prominence(c, u, [pass_pos_a, pass_pos_b], ridge_salt);

            self.bfs_stamp[c] = id;
            self.bfs_change[c] = (peak_base * prominence) as f32;
            queue.push(c);
            touched.push(c);

            if volc_setting_code > 0 && self.args.gen.h[c] as f64 >= 19.5 {
                let vs = clamp(prominence * 0.85, 0.25, 1.0);
                if vs > volc_score_out[c] as f64 {
                    volc_score_out[c] = vs as f32;
                    volc_setting_out[c] = volc_setting_code;
                }
            }

            // Sprout natural branching lateral spur ridges (FMG signature!)
            if i % 5 == 0 && i > 1 && (i as i64) < len as i64 - 2 {
                self.sprout_spur(c, id, prefer_land, &mut queue, &mut touched);
            }
        }

        self.spread_ridge(id, queue, &mut touched);
        self.raise_ridge(&touched, prefer_land);
    }
}
