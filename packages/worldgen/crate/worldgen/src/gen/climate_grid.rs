//! Part of climate.ts: scale-invariant 2D atmospheric moisture transport on a coarse 72×48 grid
//! over the map — cells binned into it, humidity relaxed to a steady state of wind advection,
//! eddy mixing, recycling and mountain rainout, and the annual precipitation that falls there.

use super::climate::{clamp, latitudinal_circulation_factor, prevailing_wind_vector, Circulation};
use crate::core::{deg_to_rad, MeshGraph, WorldCells};
use std::f64::consts::FRAC_1_SQRT_2;

pub(super) const GRID_X: usize = 72;
pub(super) const GRID_Y: usize = 48;
const TOTAL_GRID: usize = GRID_X * GRID_Y;
const NEIGHBOR_OFFSETS: [(i64, i64, f64); 8] = [
    (-1, 0, 1.0),
    (1, 0, 1.0),
    (0, -1, 1.0),
    (0, 1, 1.0),
    (-1, -1, FRAC_1_SQRT_2),
    (1, -1, FRAC_1_SQRT_2),
    (-1, 1, FRAC_1_SQRT_2),
    (1, 1, FRAC_1_SQRT_2),
];

/// The map's extent the grid covers.
#[derive(Clone, Copy)]
pub(super) struct GridFrame {
    pub(super) min_lon: f64,
    pub(super) min_lat: f64,
    pub(super) span_lon: f64,
    pub(super) span_lat: f64,
}

/// The grid bins: their cell counts, latitude, ocean share, mean elevation, mean temperature, and
/// whether the bin touches clipped dry land on the rectangular map frame.
struct MoistureGrid {
    count: Vec<u32>,
    lat: Vec<f32>,
    ocean_frac: Vec<f32>,
    elev: Vec<f32>,
    temp: Vec<f32>,
    dry_frame: [bool; TOTAL_GRID],
}

/// The bin index of (`gx`, `gy`) when it is on the grid.
#[inline]
fn bin_at(gx: i64, gy: i64) -> Option<usize> {
    (gx >= 0 && gx < GRID_X as i64 && gy >= 0 && gy < GRID_Y as i64).then(|| (gy * GRID_X as i64 + gx) as usize)
}

/// Annual precipitation (mm/yr) in every grid bin.
pub(super) fn grid_precip_mm(mesh: &MeshGraph, cells: &WorldCells, f: GridFrame, temp_offset: f64, width_km: f64) -> Vec<f32> {
    let mut grid = bin_cells(mesh, cells, f, temp_offset);
    grid.fill_empty_bins();
    let step_scale = clamp(width_km / GRID_X as f64 / 28.0, 0.35, 1.85);
    let (hum, upwind_elev) = grid.relax_humidity(step_scale);
    grid.precip_mm(&hum, &upwind_elev)
}

/// Bins every cell; an empty bin gets no ocean, 120 m and the sea-level temperature of its latitude.
fn bin_cells(mesh: &MeshGraph, cells: &WorldCells, f: GridFrame, temp_offset: f64) -> MoistureGrid {
    let mut count = vec![0u32; TOTAL_GRID];
    let mut ocean_count = vec![0u32; TOTAL_GRID];
    let mut elev_sum = vec![0f64; TOTAL_GRID];
    let mut temp_sum = vec![0f64; TOTAL_GRID];
    let mut dry_frame = [false; TOTAL_GRID];
    for c in 0..mesh.cell_count as usize {
        let u = clamp((mesh.cell_lon[c] as f64 - f.min_lon) / f.span_lon, 0.0, 0.999999);
        let v = clamp((mesh.cell_lat[c] as f64 - f.min_lat) / f.span_lat, 0.0, 0.999999);
        let g = (v * GRID_Y as f64).floor() as usize * GRID_X + (u * GRID_X as f64).floor() as usize;
        count[g] += 1;
        let elev = cells.elevation_meters[c] as f64;
        if elev < 0.0 {
            ocean_count[g] += 1;
        } else if mesh.cell_boundary_flags[c] == 1 {
            dry_frame[g] = true;
        }
        elev_sum[g] += elev;
        temp_sum[g] += cells.temp_mean_c[c] as f64;
    }
    let mut grid = MoistureGrid {
        lat: vec![0f32; TOTAL_GRID],
        ocean_frac: vec![0f32; TOTAL_GRID],
        elev: vec![0f32; TOTAL_GRID],
        temp: vec![0f32; TOTAL_GRID],
        count,
        dry_frame,
    };
    for gy in 0..GRID_Y {
        let cell_lat = f.min_lat + ((gy as f64 + 0.5) / GRID_Y as f64) * f.span_lat;
        let cos_lat = f64::max(0.0, f64::cos(deg_to_rad(cell_lat.abs())));
        let fallback_sea_temp = -18.5 + 45.0 * f64::powf(cos_lat, 1.35) + temp_offset;
        for g in gy * GRID_X..(gy + 1) * GRID_X {
            grid.lat[g] = cell_lat as f32;
            let cnt = grid.count[g] as f64;
            let (o, e, t) = if cnt > 0.0 {
                (ocean_count[g] as f64 / cnt, elev_sum[g] / cnt, temp_sum[g] / cnt)
            } else {
                (0.0, 120.0, fallback_sea_temp)
            };
            (grid.ocean_frac[g], grid.elev[g], grid.temp[g]) = (o as f32, e as f32, t as f32);
        }
    }
    grid
}

/// The neighbor-relaxation results of one bin.
struct BinFlow {
    eddy_hum: f64,
    adv_hum: f64,
    up_elev: f64,
}

impl MoistureGrid {
    /// Fills each empty bin from the mean of its populated neighbors.
    fn fill_empty_bins(&mut self) {
        for gy in 0..GRID_Y as i64 {
            for gx in 0..GRID_X as i64 {
                let g = (gy * GRID_X as i64 + gx) as usize;
                if self.count[g] > 0 {
                    continue;
                }
                let (mut sum_o, mut sum_e, mut sum_t, mut n_pop) = (0.0, 0.0, 0.0, 0.0);
                for &(ox, oy, _) in &NEIGHBOR_OFFSETS {
                    let Some(ng) = bin_at(gx + ox, gy + oy).filter(|&ng| self.count[ng] > 0) else { continue };
                    sum_o += self.ocean_frac[ng] as f64;
                    sum_e += self.elev[ng] as f64;
                    sum_t += self.temp[ng] as f64;
                    n_pop += 1.0;
                }
                if n_pop > 0.0 {
                    self.ocean_frac[g] = (sum_o / n_pop) as f32;
                    self.elev[g] = (sum_e / n_pop) as f32;
                    self.temp[g] = (sum_t / n_pop) as f32;
                }
            }
        }
    }

    /// Relaxes humidity for 56 rounds: each bin's steady humidity and the mean elevation upwind of
    /// it.
    fn relax_humidity(&self, step_scale: f64) -> (Vec<f32>, Vec<f32>) {
        let mut ocean_source_hum = vec![0f32; TOTAL_GRID];
        let mut boundary_inflow_hum = vec![0f32; TOTAL_GRID];
        let mut grid_hum = vec![0f32; TOTAL_GRID];
        let mut next_grid_hum = vec![0f32; TOTAL_GRID];
        for g in 0..TOTAL_GRID {
            let convective_factor = latitudinal_circulation_factor((self.lat[g] as f64).abs()).convective_factor;
            let maritime_cap = clamp(0.46 + 0.030 * self.temp[g] as f64, 0.34, 1.38);
            ocean_source_hum[g] = maritime_cap as f32;
            let rim_block = f64::exp(-f64::max(0.0, self.elev[g] as f64) / 1200.0);
            boundary_inflow_hum[g] = clamp(0.72 * maritime_cap * f64::min(1.18, convective_factor) * rim_block, 0.07, 1.16) as f32;
            let o_frac = self.ocean_frac[g] as f64;
            grid_hum[g] = (o_frac * maritime_cap + (1.0 - o_frac) * boundary_inflow_hum[g] as f64 * 0.75) as f32;
        }
        let mut grid_upwind_elev = vec![0f32; TOTAL_GRID];
        for _ in 0..56 {
            for gy in 0..GRID_Y as i64 {
                for gx in 0..GRID_X as i64 {
                    let g = (gy * GRID_X as i64 + gx) as usize;
                    let flow = self.bin_flow(&grid_hum, boundary_inflow_hum[g] as f64, gx, gy);
                    grid_upwind_elev[g] = flow.up_elev as f32;
                    next_grid_hum[g] = self.relaxed_humidity(g, &flow, ocean_source_hum[g], step_scale);
                }
            }
            grid_hum.copy_from_slice(&next_grid_hum);
        }
        (grid_hum, grid_upwind_elev)
    }

    /// Humidity carried into bin (`gx`, `gy`) by eddies and by the prevailing wind, and the mean
    /// elevation upwind; off the grid, oceanic boundaries use maritime `inflow`, while clipped dry
    /// continental borders use zero-gradient Neumann on outflow/lateral/diagonal crossings (so
    /// diagonal neighbors never leak maritime moisture onto outflow borders) and continental-capped
    /// inflow on true upwind crossings.
    fn bin_flow(&self, grid_hum: &[f32], inflow: f64, gx: i64, gy: i64) -> BinFlow {
        let g = (gy * GRID_X as i64 + gx) as usize;
        let [wx, wy] = prevailing_wind_vector(self.lat[g] as f64);
        let o_frac = self.ocean_frac[g] as f64;
        let self_hum = grid_hum[g] as f64;
        let self_elev = f64::max(0.0, self.elev[g] as f64);
        let (mut adv_weighted_hum, mut adv_weight_sum, mut upwind_elev_sum) = (0.0, 0.0, 0.0);
        let (mut eddy_hum_sum, mut eddy_weight_sum) = (0.0, 0.0);
        for &(ox, oy, inv_dist) in &NEIGHBOR_OFFSETS {
            let align = (-(ox as f64) * wx - oy as f64 * wy) * inv_dist;
            let (nb_hum, nb_elev) = match bin_at(gx + ox, gy + oy) {
                Some(ng) => (grid_hum[ng] as f64, f64::max(0.0, self.elev[ng] as f64)),
                None => {
                    let off_hum = if !self.dry_frame[g] {
                        inflow
                    } else {
                        let crosses_x = gx + ox < 0 || gx + ox >= GRID_X as i64;
                        let crosses_y = gy + oy < 0 || gy + oy >= GRID_Y as i64;
                        let upwind_x = !crosses_x || -(ox as f64) * wx > 0.02;
                        let upwind_y = !crosses_y || -(oy as f64) * wy > 0.02;
                        if align > 0.02 && upwind_x && upwind_y {
                            let cont_inflow = f64::min(inflow * 0.90, f64::max(self_hum, inflow * 0.78));
                            o_frac * inflow + (1.0 - o_frac) * cont_inflow
                        } else {
                            o_frac * inflow + (1.0 - o_frac) * self_hum
                        }
                    };
                    (off_hum, self_elev)
                }
            };
            eddy_hum_sum += nb_hum * inv_dist;
            eddy_weight_sum += inv_dist;
            if align > 0.02 {
                adv_weighted_hum += nb_hum * align;
                upwind_elev_sum += nb_elev * align;
                adv_weight_sum += align;
            }
        }
        let eddy_hum = eddy_hum_sum / eddy_weight_sum;
        let adv_hum = if adv_weight_sum > 0.0 { adv_weighted_hum / adv_weight_sum } else { eddy_hum };
        let up_elev = if adv_weight_sum > 0.0 { upwind_elev_sum / adv_weight_sum } else { self_elev };
        BinFlow { eddy_hum, adv_hum, up_elev }
    }

    /// Bin `g`'s next humidity: open ocean holds its maritime source; land loses moisture to rain,
    /// uplift and foehn drying, recycles some, and gains near the ITCZ.
    fn relaxed_humidity(&self, g: usize, flow: &BinFlow, ocean_source: f32, step_scale: f64) -> f32 {
        let Circulation { convective_factor, itcz_boost, eddy_mix } = latitudinal_circulation_factor((self.lat[g] as f64).abs());
        let incoming = (1.0 - eddy_mix) * flow.adv_hum + eddy_mix * flow.eddy_hum;
        let o_frac = self.ocean_frac[g] as f64;
        if o_frac >= 0.98 {
            return ocean_source;
        }
        let elev = f64::max(0.0, self.elev[g] as f64);
        let rise = f64::max(0.0, elev - flow.up_elev);
        let descent = f64::max(0.0, flow.up_elev - elev);
        let orographic_strip = f64::min(0.34, rise / 1700.0);
        let foehn_drying = if descent > 80.0 { f64::min(0.14, descent / 3000.0) } else { 0.0 };
        let recycle = if elev < 1600.0 { clamp(0.40 + 0.011 * self.temp[g] as f64, 0.28, 0.66) } else { 0.18 };
        let base_decay = 0.029 * convective_factor * (1.0 - recycle) * step_scale;
        let itcz_recharge = if elev < 1400.0 { 0.018 * itcz_boost * step_scale } else { 0.0 };
        let land_hum =
            clamp(incoming * (1.0 - base_decay - orographic_strip - foehn_drying * 0.35) + itcz_recharge, 0.05, 1.42);
        (if o_frac > 0.0 { o_frac * ocean_source as f64 + (1.0 - o_frac) * land_hum } else { land_hum }) as f32
    }

    /// Steady-state annual precipitation (mm/yr) in each bin.
    fn precip_mm(&self, grid_hum: &[f32], grid_upwind_elev: &[f32]) -> Vec<f32> {
        let mut grid_precip_mm = vec![0f32; TOTAL_GRID];
        for g in 0..TOTAL_GRID {
            let convective_factor = latitudinal_circulation_factor((self.lat[g] as f64).abs()).convective_factor;
            let hum = grid_hum[g] as f64;
            if self.ocean_frac[g] as f64 >= 0.85 && (self.elev[g] as f64) < 0.0 {
                grid_precip_mm[g] = (1050.0 * hum * convective_factor) as f32;
                continue;
            }
            let elev = f64::max(0.0, self.elev[g] as f64);
            let up_elev = grid_upwind_elev[g] as f64;
            let rise = f64::max(0.0, elev - up_elev);
            let descent = f64::max(0.0, up_elev - elev);
            let orographic_factor = 1.0 + f64::min(1.45, rise / 420.0);
            let foehn_factor = f64::exp(-descent / 950.0);
            grid_precip_mm[g] = (1120.0 * hum * convective_factor * orographic_factor * foehn_factor) as f32;
        }
        grid_precip_mm
    }
}
