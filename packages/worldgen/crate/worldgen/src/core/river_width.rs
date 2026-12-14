//! Calibrated Moody & Troutman (2002) hydraulic geometry mirroring `packages/core/src/river-width.ts`.

use crate::core::River;

pub const MIN_RIVER_WIDTH_METERS: f64 = 6.0;
pub const MAX_FLUVIAL_RIVER_WIDTH_METERS: f64 = 420.0;

/// Converts model runoff flux into physical mean annual discharge (`m³/s`), scaled by map area.
#[inline]
pub fn compute_river_mean_discharge_m3s(discharge: f64, map_width_km: f64) -> f64 {
    let raw_area = (map_width_km / 3200.0) * (map_width_km / 3200.0);
    let area_factor = if raw_area.is_finite() { raw_area.clamp(0.25, 2.25) } else { 1.0 };
    let q = if discharge.is_finite() { discharge.max(0.05) } else { 0.05 };
    q * 3.35 * area_factor
}

#[inline]
pub fn compute_river_width_meters(discharge: f64, map_width_km: f64) -> f64 {
    let q_mean_m3s = compute_river_mean_discharge_m3s(discharge, map_width_km);
    (7.2 * q_mean_m3s.sqrt()).clamp(MIN_RIVER_WIDTH_METERS, MAX_FLUVIAL_RIVER_WIDTH_METERS)
}

#[inline]
pub fn compute_river_half_width_m(discharge: f64, map_width_km: f64) -> f64 {
    compute_river_width_meters(discharge, map_width_km) * 0.5
}

#[inline]
pub fn river_vertex_width_meters(river: &River, vertex_idx: usize, map_width_km: f64) -> f64 {
    if let Some(ref w_arr) = river.width_meters_at_vertex {
        if let Some(&w) = w_arr.get(vertex_idx) {
            let wf = w as f64;
            if wf.is_finite() && wf > 0.0 {
                return wf;
            }
        }
    }
    let last = river.discharge_at_vertex.len().saturating_sub(1);
    let q = river.discharge_at_vertex.get(vertex_idx.min(last)).copied().unwrap_or(0.6) as f64;
    compute_river_width_meters(q, map_width_km)
}
