//! Remaps `state.ruralSites` lon/lat and `state.ruralRoutes` during a world rescale.

use crate::core::{RouteKey, WorldState};
use crate::core::geo::haversine_meters;

/// Remaps `state.ruralSites` lon/lat and `state.ruralRoutes` during a world rescale.
pub fn remap_rural_sites(state: &mut WorldState, remap_point: &impl Fn(f64, f64) -> [f64; 2]) {
    if let Some(sites) = state.rural_sites.as_mut() {
        for site in sites.iter_mut() {
            let [lon, lat] = remap_point(site.lon, site.lat);
            site.lon = lon;
            site.lat = lat;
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
