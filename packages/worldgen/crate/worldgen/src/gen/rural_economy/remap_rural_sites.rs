//! Port of packages/generator/src/rural-economy/remap-rural-sites.ts.

use crate::core::{RouteKey, WorldState};
use crate::gen::det_geo::haversine_meters;
use crate::gen::det_math::{det_atan2, det_cos, det_sin};

/// Remaps `state.ruralSites` lon/lat, `orientationRad`, and `state.ruralRoutes` during world
/// rescale/rotation.
pub fn remap_rural_sites(state: &mut WorldState, remap_point: &impl Fn(f64, f64) -> [f64; 2], quarter_turns_cw: u8) {
    if let Some(sites) = state.rural_sites.as_mut() {
        if !sites.is_empty() {
            let rot_delta = -(quarter_turns_cw as f64) * (std::f64::consts::PI * 0.5);
            for site in sites.iter_mut() {
                let [lon, lat] = remap_point(site.lon, site.lat);
                site.lon = lon;
                site.lat = lat;
                if quarter_turns_cw != 0 {
                    site.orientation_rad =
                        det_atan2(det_sin(site.orientation_rad + rot_delta), det_cos(site.orientation_rad + rot_delta));
                }
            }
        }
    }
    let r_radius = state.meta.planet_radius_meters;
    if let Some(rural_routes) = state.rural_routes.as_mut() {
        for r in rural_routes.iter_mut() {
            let coords = &mut r.coordinates;
            let mut length_m = 0.0;
            let mut i = 0usize;
            while i + 1 < coords.len() {
                let [lon, lat] = remap_point(coords[i] as f64, coords[i + 1] as f64);
                coords[i] = lon as f32;
                coords[i + 1] = lat as f32;
                if i >= 2 {
                    length_m += haversine_meters(coords[i - 2] as f64, coords[i - 1] as f64, lon, lat, r_radius);
                }
                i += 2;
            }
            let had = r.length_meters.is_some();
            r.length_meters = Some(length_m);
            if !had {
                r.note_added(RouteKey::length_meters);
            }
        }
    }
}
