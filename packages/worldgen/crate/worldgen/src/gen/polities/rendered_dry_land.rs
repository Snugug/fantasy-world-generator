//! Rendered dry-land containment checks, waterfall exclusion, and exact shore-to-inland bisection
//! shared by settlement anchoring and rural waterfront snapping.

use super::rendered_dry_land_index::get_rendered_dry_land_index;
use crate::core::WorldState;
use fmg_js::{fround, math};

pub fn point_in_flat_f32_ring(lon: f64, lat: f64, flat: &[f32]) -> bool {
    let n = flat.len() >> 1;
    if n < 3 {
        return false;
    }
    let mut inside = false;
    let mut j = n - 1;
    for i in 0..n {
        let xi = flat[i * 2] as f64;
        let yi = flat[i * 2 + 1] as f64;
        let xj = flat[j * 2] as f64;
        let yj = flat[j * 2 + 1] as f64;
        if ((yi > lat) != (yj > lat)) && lon < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-18) + xi {
            inside = !inside;
        }
        j = i;
    }
    inside
}

/// True iff `(lon, lat)` lies inside `landmass_polygons`, outside all lakes, and outside all river
/// `water_polygons` (keeping non-gravel-bar alluvial/delta islands buildable).
#[inline]
pub fn is_on_rendered_dry_land(state: &WorldState, lon: f64, lat: f64) -> bool {
    if state.landmass_polygons.is_empty() {
        return true;
    }
    get_rendered_dry_land_index(state).is_dry_land(lon, lat)
}

pub fn near_any_waterfall(
    state: &WorldState,
    lon: f64,
    lat: f64,
    m_per_deg_lon: f64,
    m_per_deg_lat: f64,
) -> bool {
    let Some(ref wfs) = state.waterfalls else { return false };
    for wf in wfs {
        let r_m = (wf.width_meters * 2.5).max(400.0);
        let dy = (lat - wf.lat) * m_per_deg_lat;
        if dy.abs() >= r_m {
            continue;
        }
        let dx = (lon - wf.lon) * m_per_deg_lon;
        if dx.abs() < r_m && math::hypot2(dx, dy) < r_m {
            return true;
        }
    }
    false
}

/// Binary-searches along the chord from `target` (water/shore) toward `(cx, cy)` (dry interior)
/// to place an anchor strictly on rendered dry land `setback_m` inland from the exact shoreline.
pub fn bisect_inland_from_shore(
    state: &WorldState,
    cx: f64,
    cy: f64,
    target: [f64; 2],
    setback_m: f64,
    m_per_deg_lon: f64,
    m_per_deg_lat: f64,
) -> Option<[f64; 2]> {
    let span_m = math::hypot2((target[0] - cx) * m_per_deg_lon, (target[1] - cy) * m_per_deg_lat);
    if span_m < 10.0 {
        return None;
    }
    let dry_idx = get_rendered_dry_land_index(state);
    let mut best_dry = -1.0f64;
    for k in 0..=24 {
        let a = 1.0 - (k as f64) / 24.0;
        let lx = cx + (target[0] - cx) * a;
        let ly = cy + (target[1] - cy) * a;
        if dry_idx.is_dry_land(lx, ly) && !near_any_waterfall(state, lx, ly, m_per_deg_lon, m_per_deg_lat) {
            best_dry = a;
            break;
        }
    }
    if best_dry < 0.0 {
        return None;
    }
    let mut lo = best_dry;
    let mut hi = (best_dry + 1.0 / 24.0).min(1.0);
    for _ in 0..10 {
        let mid = (lo + hi) * 0.5;
        let lx = cx + (target[0] - cx) * mid;
        let ly = cy + (target[1] - cy) * mid;
        if dry_idx.is_dry_land(lx, ly) {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    let step_alpha = (setback_m / span_m).min(lo);
    for mult in [1.0, 1.35, 1.8, 0.65] {
        let a = (lo - step_alpha * mult).clamp(lo.min(0.05), lo);
        let lx = fround(cx + (target[0] - cx) * a);
        let ly = fround(cy + (target[1] - cy) * a);
        if dry_idx.is_dry_land(lx, ly) && !near_any_waterfall(state, lx, ly, m_per_deg_lon, m_per_deg_lat) {
            return Some([lx, ly]);
        }
    }
    None
}
