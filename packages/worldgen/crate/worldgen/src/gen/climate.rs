//! Port of packages/generator/src/climate.ts.

use crate::core::{deg_to_rad, WorldState, PIN_CLIMATE};
use std::f64::consts::FRAC_1_SQRT_2;

#[inline]
fn clamp(v: f64, lo: f64, hi: f64) -> f64 {
    if v < lo {
        lo
    } else if v > hi {
        hi
    } else {
        v
    }
}

#[inline]
fn smoothstep(edge0: f64, edge1: f64, x: f64) -> f64 {
    let t = clamp((x - edge0) / (edge1 - edge0), 0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

/// Smooth, continuous planetary surface wind vector `(wx, wy)` by latitude.
fn prevailing_wind_vector(lat_deg: f64) -> [f64; 2] {
    let abs_lat = lat_deg.abs();
    let hemi = if lat_deg >= 0.0 { 1.0 } else { -1.0 };

    let t_sub = smoothstep(21.0, 35.0, abs_lat);
    let t_pol = smoothstep(55.0, 66.0, abs_lat);
    let zonal_low_mid = -0.84 * (1.0 - t_sub) + 0.88 * t_sub;
    let wx = zonal_low_mid * (1.0 - t_pol) - 0.76 * t_pol;

    let wy_hadley = -0.34 * hemi * (1.0 - smoothstep(16.0, 29.0, abs_lat));
    let wy_ferrel = 0.32 * hemi * smoothstep(27.0, 41.0, abs_lat) * (1.0 - t_pol);
    let wy_polar = -0.34 * hemi * t_pol;
    let wy = wy_hadley + wy_ferrel + wy_polar;

    [wx, wy]
}

struct Circulation {
    convective_factor: f64,
    itcz_boost: f64,
    eddy_mix: f64,
}

fn latitudinal_circulation_factor(abs_lat: f64) -> Circulation {
    let itcz_boost = 0.58 * f64::exp(-f64::powf(abs_lat / 15.5, 2.0));
    let subtropical_dip = -0.08 * f64::exp(-f64::powf((abs_lat - 27.5) / 6.5, 2.0));
    let storm_track_boost = 0.14 * f64::exp(-f64::powf((abs_lat - 46.0) / 10.5, 2.0));
    let convective_factor = f64::max(0.82, 1.0 + itcz_boost + subtropical_dip + storm_track_boost);

    let subtropical_zone = f64::exp(-f64::powf((abs_lat - 24.0) / 15.0, 2.0));
    let eddy_mix = 0.32 + 0.18 * subtropical_zone;

    Circulation { convective_factor, itcz_boost, eddy_mix }
}

const GRID_X: usize = 72;
const GRID_Y: usize = 48;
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

pub fn generate_climate(state: &mut WorldState) {
    let WorldState { meta, mesh, cells, .. } = state;
    let temp_offset = meta.params.temperature_offset_c.unwrap_or(0.0);
    let n = mesh.cell_count as usize;

    // 1. Temperature
    for c in 0..n {
        if (cells.pinned_mask[c] & PIN_CLIMATE) != 0 {
            continue;
        }
        let lat = mesh.cell_lat[c] as f64;
        let cos_lat = f64::max(0.0, f64::cos(deg_to_rad(lat.abs())));
        let sea_level_temp = -18.5 + 45.0 * f64::powf(cos_lat, 1.35);
        let alt_km = f64::max(0.0, cells.elevation_meters[c] as f64) / 1000.0;
        let high_summit_cool = if alt_km > 2.0 { (alt_km - 2.0) * 1.2 } else { 0.0 };
        cells.temp_mean_c[c] = (sea_level_temp - 6.8 * alt_km - high_summit_cool + temp_offset) as f32;
        cells.temp_seasonality_c[c] = (2.0 + 22.0 * f64::powf(f64::sin(deg_to_rad(lat.abs())), 1.4)) as f32;
    }

    // 2. Scale-invariant 2D atmospheric moisture transport
    let b = &meta.bounds;
    let (min_lon, max_lon, min_lat, max_lat) = (b.min_lon, b.max_lon, b.min_lat, b.max_lat);
    let span_lon = f64::max(1e-5, max_lon - min_lon);
    let span_lat = f64::max(1e6 * 1e-11, max_lat - min_lat);
    let total_grid = GRID_X * GRID_Y;

    let mut grid_count = vec![0u32; total_grid];
    let mut grid_ocean_count = vec![0u32; total_grid];
    let mut grid_elev_sum = vec![0f64; total_grid];
    let mut grid_temp_sum = vec![0f64; total_grid];

    for c in 0..n {
        let u = clamp((mesh.cell_lon[c] as f64 - min_lon) / span_lon, 0.0, 0.999999);
        let v = clamp((mesh.cell_lat[c] as f64 - min_lat) / span_lat, 0.0, 0.999999);
        let gx = (u * GRID_X as f64).floor() as usize;
        let gy = (v * GRID_Y as f64).floor() as usize;
        let g = gy * GRID_X + gx;
        grid_count[g] += 1;
        let elev = cells.elevation_meters[c] as f64;
        if elev < 0.0 {
            grid_ocean_count[g] += 1;
        }
        grid_elev_sum[g] += elev;
        grid_temp_sum[g] += cells.temp_mean_c[c] as f64;
    }

    let mut grid_ocean_frac = vec![0f32; total_grid];
    let mut grid_elev = vec![0f32; total_grid];
    let mut grid_temp = vec![0f32; total_grid];
    let mut grid_lat = vec![0f32; total_grid];

    for gy in 0..GRID_Y {
        let cell_lat = min_lat + ((gy as f64 + 0.5) / GRID_Y as f64) * span_lat;
        let cos_lat = f64::max(0.0, f64::cos(deg_to_rad(cell_lat.abs())));
        let fallback_sea_temp = -18.5 + 45.0 * f64::powf(cos_lat, 1.35) + temp_offset;
        for gx in 0..GRID_X {
            let g = gy * GRID_X + gx;
            grid_lat[g] = cell_lat as f32;
            let cnt = grid_count[g] as f64;
            if cnt > 0.0 {
                grid_ocean_frac[g] = (grid_ocean_count[g] as f64 / cnt) as f32;
                grid_elev[g] = (grid_elev_sum[g] / cnt) as f32;
                grid_temp[g] = (grid_temp_sum[g] / cnt) as f32;
            } else {
                grid_ocean_frac[g] = 0.0;
                grid_elev[g] = 120.0;
                grid_temp[g] = fallback_sea_temp as f32;
            }
        }
    }

    // Fill any empty coarse grid bins from immediate populated neighbors
    for gy in 0..GRID_Y as i64 {
        for gx in 0..GRID_X as i64 {
            let g = (gy * GRID_X as i64 + gx) as usize;
            if grid_count[g] > 0 {
                continue;
            }
            let mut sum_o = 0.0;
            let mut sum_e = 0.0;
            let mut sum_t = 0.0;
            let mut n_pop = 0.0;
            for &(ox, oy, _) in &NEIGHBOR_OFFSETS {
                let nx = gx + ox;
                let ny = gy + oy;
                if nx < 0 || nx >= GRID_X as i64 || ny < 0 || ny >= GRID_Y as i64 {
                    continue;
                }
                let ng = (ny * GRID_X as i64 + nx) as usize;
                if grid_count[ng] > 0 {
                    sum_o += grid_ocean_frac[ng] as f64;
                    sum_e += grid_elev[ng] as f64;
                    sum_t += grid_temp[ng] as f64;
                    n_pop += 1.0;
                }
            }
            if n_pop > 0.0 {
                grid_ocean_frac[g] = (sum_o / n_pop) as f32;
                grid_elev[g] = (sum_e / n_pop) as f32;
                grid_temp[g] = (sum_t / n_pop) as f32;
            }
        }
    }

    let width_km = f64::max(
        300.0,
        match meta.params.map_width_km {
            Some(w) if crate::truthy(w) => w,
            _ => 1600.0,
        },
    );
    let step_km = width_km / GRID_X as f64;
    let step_scale = clamp(step_km / 28.0, 0.35, 1.85);

    let mut ocean_source_hum = vec![0f32; total_grid];
    let mut boundary_inflow_hum = vec![0f32; total_grid];
    let mut grid_hum = vec![0f32; total_grid];
    let mut next_grid_hum = vec![0f32; total_grid];

    for g in 0..total_grid {
        let temp = grid_temp[g] as f64;
        let abs_lat = (grid_lat[g] as f64).abs();
        let convective_factor = latitudinal_circulation_factor(abs_lat).convective_factor;

        let maritime_cap = clamp(0.46 + 0.030 * temp, 0.34, 1.38);
        ocean_source_hum[g] = maritime_cap as f32;

        let rim_block = f64::exp(-f64::max(0.0, grid_elev[g] as f64) / 1200.0);
        boundary_inflow_hum[g] = clamp(0.72 * maritime_cap * f64::min(1.18, convective_factor) * rim_block, 0.07, 1.16) as f32;

        let o_frac = grid_ocean_frac[g] as f64;
        grid_hum[g] = (o_frac * maritime_cap + (1.0 - o_frac) * boundary_inflow_hum[g] as f64 * 0.75) as f32;
    }

    let mut grid_upwind_elev = vec![0f32; total_grid];

    // Relax 2D advection-diffusion + evapotranspiration recycling + mountain rainout to steady state
    for _ in 0..56 {
        for gy in 0..GRID_Y as i64 {
            for gx in 0..GRID_X as i64 {
                let g = (gy * GRID_X as i64 + gx) as usize;
                let lat = grid_lat[g] as f64;
                let abs_lat = lat.abs();
                let [wx, wy] = prevailing_wind_vector(lat);
                let Circulation { convective_factor, itcz_boost, eddy_mix } = latitudinal_circulation_factor(abs_lat);

                let mut adv_weighted_hum = 0.0;
                let mut adv_weight_sum = 0.0;
                let mut upwind_elev_sum = 0.0;
                let mut eddy_hum_sum = 0.0;
                let mut eddy_weight_sum = 0.0;

                for &(ox, oy, inv_dist) in &NEIGHBOR_OFFSETS {
                    let nx = gx + ox;
                    let ny = gy + oy;
                    let in_bounds = nx >= 0 && nx < GRID_X as i64 && ny >= 0 && ny < GRID_Y as i64;
                    let nb_hum = if in_bounds {
                        grid_hum[(ny * GRID_X as i64 + nx) as usize] as f64
                    } else {
                        boundary_inflow_hum[g] as f64
                    };
                    let nb_elev = if in_bounds {
                        f64::max(0.0, grid_elev[(ny * GRID_X as i64 + nx) as usize] as f64)
                    } else {
                        f64::max(0.0, grid_elev[g] as f64)
                    };

                    eddy_hum_sum += nb_hum * inv_dist;
                    eddy_weight_sum += inv_dist;

                    let align = (-(ox as f64) * wx - oy as f64 * wy) * inv_dist;
                    if align > 0.02 {
                        adv_weighted_hum += nb_hum * align;
                        upwind_elev_sum += nb_elev * align;
                        adv_weight_sum += align;
                    }
                }

                let eddy_hum = eddy_hum_sum / eddy_weight_sum;
                let adv_hum = if adv_weight_sum > 0.0 { adv_weighted_hum / adv_weight_sum } else { eddy_hum };
                let up_elev = if adv_weight_sum > 0.0 { upwind_elev_sum / adv_weight_sum } else { f64::max(0.0, grid_elev[g] as f64) };
                grid_upwind_elev[g] = up_elev as f32;

                let incoming = (1.0 - eddy_mix) * adv_hum + eddy_mix * eddy_hum;
                let o_frac = grid_ocean_frac[g] as f64;

                if o_frac >= 0.98 {
                    next_grid_hum[g] = ocean_source_hum[g];
                    continue;
                }

                let elev = f64::max(0.0, grid_elev[g] as f64);
                let rise = f64::max(0.0, elev - up_elev);
                let descent = f64::max(0.0, up_elev - elev);

                let orographic_strip = f64::min(0.34, rise / 1700.0);
                let foehn_drying = if descent > 80.0 { f64::min(0.14, descent / 3000.0) } else { 0.0 };

                let recycle = if elev < 1600.0 { clamp(0.40 + 0.011 * grid_temp[g] as f64, 0.28, 0.66) } else { 0.18 };
                let base_decay = 0.029 * convective_factor * (1.0 - recycle) * step_scale;
                let itcz_recharge = if elev < 1400.0 { 0.018 * itcz_boost * step_scale } else { 0.0 };

                let land_hum = clamp(
                    incoming * (1.0 - base_decay - orographic_strip - foehn_drying * 0.35) + itcz_recharge,
                    0.05,
                    1.42,
                );

                next_grid_hum[g] =
                    (if o_frac > 0.0 { o_frac * ocean_source_hum[g] as f64 + (1.0 - o_frac) * land_hum } else { land_hum }) as f32;
            }
        }
        grid_hum.copy_from_slice(&next_grid_hum);
    }

    // Steady-state annual precipitation rate (mm/yr) on the grid
    let mut grid_precip_mm = vec![0f32; total_grid];
    for g in 0..total_grid {
        let abs_lat = (grid_lat[g] as f64).abs();
        let convective_factor = latitudinal_circulation_factor(abs_lat).convective_factor;
        let hum = grid_hum[g] as f64;
        if grid_ocean_frac[g] as f64 >= 0.85 && (grid_elev[g] as f64) < 0.0 {
            grid_precip_mm[g] = (1050.0 * hum * convective_factor) as f32;
            continue;
        }
        let elev = f64::max(0.0, grid_elev[g] as f64);
        let up_elev = grid_upwind_elev[g] as f64;
        let rise = f64::max(0.0, elev - up_elev);
        let descent = f64::max(0.0, up_elev - elev);
        let orographic_factor = 1.0 + f64::min(1.45, rise / 420.0);
        let foehn_factor = f64::exp(-descent / 950.0);
        grid_precip_mm[g] = (1120.0 * hum * convective_factor * orographic_factor * foehn_factor) as f32;
    }

    // Bilinearly interpolate onto Voronoi cells + local slope rain-shadow/uplift
    let rain_mult = meta.params.rainfall_multiplier;
    for c in 0..n {
        if (cells.pinned_mask[c] & PIN_CLIMATE) != 0 {
            continue;
        }

        let u = clamp(((mesh.cell_lon[c] as f64 - min_lon) / span_lon) * GRID_X as f64 - 0.5, 0.0, GRID_X as f64 - 1.0001);
        let v = clamp(((mesh.cell_lat[c] as f64 - min_lat) / span_lat) * GRID_Y as f64 - 0.5, 0.0, GRID_Y as f64 - 1.0001);
        let x0 = u.floor();
        let y0 = v.floor();
        let x1 = f64::min(GRID_X as f64 - 1.0, x0 + 1.0);
        let y1 = f64::min(GRID_Y as f64 - 1.0, y0 + 1.0);
        let tx = u - x0;
        let ty = v - y0;
        let (x0, y0, x1, y1) = (x0 as usize, y0 as usize, x1 as usize, y1 as usize);

        let p00 = grid_precip_mm[y0 * GRID_X + x0] as f64;
        let p10 = grid_precip_mm[y0 * GRID_X + x1] as f64;
        let p01 = grid_precip_mm[y1 * GRID_X + x0] as f64;
        let p11 = grid_precip_mm[y1 * GRID_X + x1] as f64;
        let mut precip = (p00 * (1.0 - tx) + p10 * tx) * (1.0 - ty) + (p01 * (1.0 - tx) + p11 * tx) * ty;

        let cell_elev = cells.elevation_meters[c] as f64;
        if cell_elev >= 0.0 {
            let [wx, wy] = prevailing_wind_vector(mesh.cell_lat[c] as f64);
            let start = mesh.cell_neighbor_offsets[c] as usize;
            let end = mesh.cell_neighbor_offsets[c + 1] as usize;
            let mut up_elev_sum = 0.0;
            let mut w_sum = 0.0;
            for i in start..end {
                let nb = mesh.cell_neighbor_ids[i] as usize;
                let dx = mesh.cell_lon[c] as f64 - mesh.cell_lon[nb] as f64;
                let dy = mesh.cell_lat[c] as f64 - mesh.cell_lat[nb] as f64;
                let len = {
                    let l = crate::math::len2(dx, dy);
                    if l == 0.0 || l.is_nan() {
                        1.0
                    } else {
                        l
                    }
                };
                let align = (dx * wx + dy * wy) / len;
                if align > 0.05 {
                    up_elev_sum += f64::max(0.0, cells.elevation_meters[nb] as f64) * align;
                    w_sum += align;
                }
            }
            if w_sum > 0.0 {
                let local_up_elev = up_elev_sum / w_sum;
                let local_rise = f64::max(0.0, cell_elev - local_up_elev);
                let local_descent = f64::max(0.0, local_up_elev - cell_elev);
                let local_mod = (1.0 + f64::min(0.45, local_rise / 900.0)) * f64::exp(-local_descent / 1800.0);
                precip *= local_mod;
            }
        }

        cells.precip_mm[c] = f64::max(25.0, precip * rain_mult) as f32;
    }
}
