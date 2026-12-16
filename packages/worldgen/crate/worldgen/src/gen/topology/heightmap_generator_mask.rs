//! Port of packages/generator/src/topology/heightmap-generator-mask.ts.

use super::get_blob_power::{clamp, is_boundary_open};
use super::heightmap_generator::{AnchorEdge, HeightmapGenerator};
use libm::{exp, pow};

use rustc_hash::FxHashSet;

#[inline]
fn smooth01(t: f64) -> f64 {
    let c = clamp(t, 0.0, 1.0);
    c * c * (3.0 - 2.0 * c)
}

impl<'m> HeightmapGenerator<'m> {
    /// `HeightmapGenerator.preserveStraitAndIslands`.
    pub fn preserve_strait_and_islands(&mut self) {
        for &c in &self.strait_channel_cells {
            self.h[c] = f64::min(self.h[c] as f64, 11.0) as f32;
        }
        for &m in &self.island_moat_cells {
            self.h[m] = f64::min(self.h[m] as f64, 11.0) as f32;
        }
        let moat_lookup: FxHashSet<usize> =
            self.island_moat_cells.iter().chain(self.strait_channel_cells.iter()).copied().collect();
        for &c in &self.island_land_cells {
            if !moat_lookup.contains(&c) {
                self.h[c] = f64::max(self.h[c] as f64, 26.0) as f32;
            }
        }
    }

    /// `HeightmapGenerator.applyCoastalDetail(amplitude = 9.5)`.
    pub fn apply_coastal_detail(&mut self, amplitude: f64) {
        self.has_data = true;
        for c in 0..self.mesh.cell_count as usize {
            let x = self.raw_nx[c] as f64;
            let y = self.raw_ny[c] as f64;
            let wx = x + 0.085 * self.warp_noise.fbm(x * 3.0 + 5.2, y * 3.0 - 2.4, 3);
            let wy = y + 0.085 * self.warp_noise.fbm(x * 3.0 - 4.7, y * 3.0 + 6.8, 3);
            let macro_ = self.warp_noise.fbm(wx * 4.4, wy * 4.4, 3);
            let med_fine = self.warp_noise.fbm(wx * 7.4 + 11.1, wy * 7.4 - 8.3, 3);

            let dist_from_coast = (self.h[c] as f64 - 20.0).abs();
            let coastal_band = exp(-(dist_from_coast * dist_from_coast) / 230.0);
            let interior_micro = 0.22;
            let fine_weight = 0.15 * (1.0 - 0.55 * coastal_band);
            let delta = (macro_ * 0.8 + med_fine * fine_weight) * amplitude * (interior_micro + coastal_band * 0.9);
            self.h[c] = clamp(self.h[c] as f64 + delta, 0.0, 100.0) as f32;
        }
    }

    /// `HeightmapGenerator.smooth(fr = 2)`.
    pub fn smooth(&mut self, fr: f64) {
        let f = f64::max(1.05, fr);
        let n = self.mesh.cell_count as usize;
        let mut next = vec![0f32; n];
        for c in 0..n {
            let s = self.mesh.cell_neighbor_offsets[c] as usize;
            let e = self.mesh.cell_neighbor_offsets[c + 1] as usize;
            if e <= s {
                next[c] = self.h[c];
                continue;
            }
            let mut sum = 0.0;
            for i in s..e {
                sum += self.h[self.mesh.cell_neighbor_ids[i] as usize] as f64;
            }
            let mean_nb = sum / (e - s) as f64;
            next[c] = ((self.h[c] as f64 * (f - 1.0) + mean_nb) / f) as f32;
        }
        self.h.copy_from_slice(&next);
    }

    /// Azgaar FMG signed `mask(power)` with FBM domain warping.
    pub fn mask(&mut self, power: f64) {
        if power == 0.0 {
            return;
        }
        self.has_data = true;
        let boundary_open = is_boundary_open(self.meta.params.template);
        let divisor = {
            let a = power.abs();
            if a != 0.0 && !a.is_nan() {
                a
            } else {
                1.0
            }
        };

        for c in 0..self.mesh.cell_count as usize {
            if power > 0.0 && !boundary_open && self.mesh.cell_boundary_flags[c] == 1 {
                self.h[c] = f64::min(self.h[c] as f64, 1.0) as f32;
                continue;
            }

            let rx = self.raw_nx[c] as f64;
            let ry = self.raw_ny[c] as f64;

            let nx: f64;
            let ny: f64;
            if power > 0.0 {
                let west_inset = 0.025 + 0.21 * smooth01(0.5 + 2.7 * self.warp_noise.fbm(ry * 3.2 + 1.7, rx * 2.3 - 3.1, 3));
                let east_inset = 0.025 + 0.21 * smooth01(0.5 + 2.7 * self.warp_noise.fbm(ry * 3.2 - 4.3, rx * 2.3 + 2.9, 3));
                let south_inset = 0.025 + 0.21 * smooth01(0.5 + 2.7 * self.warp_noise.fbm(rx * 3.2 + 5.3, ry * 2.3 - 1.9, 3));
                let north_inset = 0.025 + 0.21 * smooth01(0.5 + 2.7 * self.warp_noise.fbm(rx * 3.2 - 2.7, ry * 2.3 + 6.1, 3));

                let span_x = f64::max(0.25, 1.0 - west_inset - east_inset);
                let span_y = f64::max(0.25, 1.0 - south_inset - north_inset);
                nx = clamp(((rx - west_inset) / span_x) * 2.0 - 1.0, -1.0, 1.0);
                ny = clamp(((ry - south_inset) / span_y) * 2.0 - 1.0, -1.0, 1.0);
            } else {
                let fbm_x = clamp(self.warp_noise.fbm(rx * 2.7 + 1.9, ry * 3.3 - 2.7, 3) * 2.4, -1.0, 1.0);
                let fbm_y = clamp(self.warp_noise.fbm(rx * 3.3 - 4.1, ry * 2.7 + 3.3, 3) * 2.4, -1.0, 1.0);
                nx = clamp(2.0 * (rx + fbm_x * 0.085) - 1.0, -1.0, 1.0);
                ny = clamp(2.0 * (ry + fbm_y * 0.085) - 1.0, -1.0, 1.0);
            }

            let mut fr = (1.0 - nx * nx) * (1.0 - ny * ny);
            if power < 0.0 {
                fr = 1.0 - fr;
            }

            let hc = self.h[c] as f64;
            let mut next_h = (hc * (divisor - 1.0) + hc * fr) / divisor;

            if power > 0.0 && !boundary_open && fr < 0.08 {
                let t_shelf = smooth01(fr / 0.08);
                next_h = next_h * t_shelf + f64::min(next_h, 1.0) * (1.0 - t_shelf);
            }

            self.h[c] = clamp(next_h, 0.0, 100.0) as f32;
        }
    }

    /// `HeightmapGenerator.maskDirectional(anchorEdge, power = 2.0)`.
    pub fn mask_directional(&mut self, anchor_edge: AnchorEdge, power: f64) {
        self.has_data = true;
        let inv_power = 1.0 / f64::max(0.5, power);
        for c in 0..self.mesh.cell_count as usize {
            let rx = self.raw_nx[c] as f64;
            let ry = self.raw_ny[c] as f64;
            let x = clamp(self.cell_nx(c) + 0.04 * self.warp_noise.fbm(rx * 3.2, ry * 3.2, 3), 0.0, 1.0);
            let y = clamp(self.cell_ny(c) + 0.04 * self.warp_noise.fbm(rx * 3.2 + 7.1, ry * 3.2 - 5.3, 3), 0.0, 1.0);
            let fx = match anchor_edge {
                AnchorEdge::W => f64::min(1.0, (1.0 - x) * 2.25),
                AnchorEdge::E => f64::min(1.0, x * 2.25),
                _ => f64::min(1.0, x * (1.0 - x) * 4.2),
            };
            let fy = match anchor_edge {
                AnchorEdge::S => f64::min(1.0, (1.0 - y) * 2.25),
                AnchorEdge::N => f64::min(1.0, y * 2.25),
                _ => f64::min(1.0, y * (1.0 - y) * 4.2),
            };
            let raw = clamp(fx * fy, 0.0, 1.0);
            self.h[c] = (self.h[c] as f64 * pow(raw, inv_power)) as f32;
        }
    }
}
