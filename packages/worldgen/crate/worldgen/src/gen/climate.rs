//! Smooth, continuous planetary surface wind vector `(wx, wy)` by latitude.

use super::climate_grid::{grid_precip_mm, GridFrame, GRID_X, GRID_Y};
use crate::core::{deg_to_rad, MeshGraph, WorldCells, WorldState, PIN_CLIMATE};

#[inline]
pub(super) fn clamp(v: f64, lo: f64, hi: f64) -> f64 {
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
pub(super) fn prevailing_wind_vector(lat_deg: f64) -> [f64; 2] {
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

pub(super) struct Circulation {
    pub(super) convective_factor: f64,
    pub(super) itcz_boost: f64,
    pub(super) eddy_mix: f64,
}

pub(super) fn latitudinal_circulation_factor(abs_lat: f64) -> Circulation {
    let itcz_boost = 0.58 * f64::exp(-f64::powf(abs_lat / 15.5, 2.0));
    let subtropical_dip = -0.08 * f64::exp(-f64::powf((abs_lat - 27.5) / 6.5, 2.0));
    let storm_track_boost = 0.14 * f64::exp(-f64::powf((abs_lat - 46.0) / 10.5, 2.0));
    let convective_factor = f64::max(0.82, 1.0 + itcz_boost + subtropical_dip + storm_track_boost);

    let subtropical_zone = f64::exp(-f64::powf((abs_lat - 24.0) / 15.0, 2.0));
    let eddy_mix = 0.32 + 0.18 * subtropical_zone;

    Circulation { convective_factor, itcz_boost, eddy_mix }
}

pub fn generate_climate(state: &mut WorldState) {
    let WorldState { meta, mesh, cells, .. } = state;
    let temp_offset = meta.params.temperature_offset_c.unwrap_or(0.0);
    write_temperatures(mesh, cells, temp_offset);
    let b = &meta.bounds;
    let frame = GridFrame {
        min_lon: b.min_lon,
        min_lat: b.min_lat,
        span_lon: f64::max(1e-5, b.max_lon - b.min_lon),
        span_lat: f64::max(1e6 * 1e-11, b.max_lat - b.min_lat),
    };
    let width_km = f64::max(
        300.0,
        match meta.params.map_width_km {
            Some(w) if w != 0.0 && !w.is_nan() => w,
            _ => 1600.0,
        },
    );
    let grid_precip = grid_precip_mm(mesh, cells, frame, temp_offset, width_km);
    let rain_mult = meta.params.rainfall_multiplier;
    for c in 0..mesh.cell_count as usize {
        if (cells.pinned_mask[c] & PIN_CLIMATE) != 0 {
            continue;
        }
        let precip = interpolated_precip(mesh, &grid_precip, frame, c) * local_slope_modifier(mesh, cells, c);
        cells.precip_mm[c] = f64::max(25.0, precip * rain_mult) as f32;
    }
}

/// Mean temperature (by latitude and altitude) and seasonality of every unpinned cell.
fn write_temperatures(mesh: &MeshGraph, cells: &mut WorldCells, temp_offset: f64) {
    for c in 0..mesh.cell_count as usize {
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
}

/// The grid's precipitation bilinearly interpolated at cell `c`.
fn interpolated_precip(mesh: &MeshGraph, grid_precip_mm: &[f32], f: GridFrame, c: usize) -> f64 {
    let u = clamp(((mesh.cell_lon[c] as f64 - f.min_lon) / f.span_lon) * GRID_X as f64 - 0.5, 0.0, GRID_X as f64 - 1.0001);
    let v = clamp(((mesh.cell_lat[c] as f64 - f.min_lat) / f.span_lat) * GRID_Y as f64 - 0.5, 0.0, GRID_Y as f64 - 1.0001);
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
    (p00 * (1.0 - tx) + p10 * tx) * (1.0 - ty) + (p01 * (1.0 - tx) + p11 * tx) * ty
}

/// Local rain shadow or uplift of land cell `c` against the mean elevation of its upwind
/// neighbors (1 for sea, or with no neighbor upwind).
fn local_slope_modifier(mesh: &MeshGraph, cells: &WorldCells, c: usize) -> f64 {
    let cell_elev = cells.elevation_meters[c] as f64;
    if cell_elev < 0.0 {
        return 1.0;
    }
    let [wx, wy] = prevailing_wind_vector(mesh.cell_lat[c] as f64);
    let start = mesh.cell_neighbor_offsets[c] as usize;
    let end = mesh.cell_neighbor_offsets[c + 1] as usize;
    let mut up_elev_sum = 0.0;
    let mut w_sum = 0.0;
    for &nb in &mesh.cell_neighbor_ids[start..end] {
        let nb = nb as usize;
        let dx = mesh.cell_lon[c] as f64 - mesh.cell_lon[nb] as f64;
        let dy = mesh.cell_lat[c] as f64 - mesh.cell_lat[nb] as f64;
        let l = crate::math::len2(dx, dy);
        let len = if l == 0.0 || l.is_nan() { 1.0 } else { l };
        let align = (dx * wx + dy * wy) / len;
        if align > 0.05 {
            up_elev_sum += f64::max(0.0, cells.elevation_meters[nb] as f64) * align;
            w_sum += align;
        }
    }
    if w_sum <= 0.0 {
        return 1.0;
    }
    let local_up_elev = up_elev_sum / w_sum;
    let local_rise = f64::max(0.0, cell_elev - local_up_elev);
    let local_descent = f64::max(0.0, local_up_elev - cell_elev);
    (1.0 + f64::min(0.45, local_rise / 900.0)) * f64::exp(-local_descent / 1800.0)
}
