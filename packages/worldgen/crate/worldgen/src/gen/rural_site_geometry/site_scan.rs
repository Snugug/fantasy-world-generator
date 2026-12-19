//! The scan window around a rural site and what crosses it: land and lake rings, rivers, and
//! passing roads and rails (part of the port of
//! packages/generator/src/rural-site-geometry/push-ground.ts).

use super::water_mask::LonLatRingIndex;
use crate::core::{lon_lat_to_local_meters, LandRouteSurface, Route, RouteMedium, RuralSite, WaterbodyKind, WorldState};
use crate::gen::city::site_context::get_world_water_index::{CachedWorldWaterIndex, LocalRiverRun};
use crate::gen::city::site_context::river_polygons::{extract_local_rivers_and_polys_at, LocalRiverWaterPoly};

/// Local dry-land & passing-corridor bounds so countryside sites never spill into ocean/lakes/rivers
/// or get bisected by passing highways or railway tracks.
pub(super) struct SiteScan<'a> {
    state: &'a WorldState,
    site: &'a RuralSite,
    planet_r: f64,
    scan_r: f64,
    cos_site_lat: f64,
    pad_lat: f64,
    min_scan_lon: f64,
    max_scan_lon: f64,
    min_scan_lat: f64,
    max_scan_lat: f64,
}

/// `[ax, ay, bx, by, clearHalfW]` segments in site-local meters: `all` splits the estate's fields,
/// `roads` (passing trunk roads & rails only) keeps buildings and parcels clear.
pub(super) struct SiteCorridors {
    pub(super) all: Vec<[f64; 5]>,
    pub(super) roads: Vec<[f64; 5]>,
}

impl<'a> SiteScan<'a> {
    /// The lon/lat window reaching 1.65 site radii plus 120 m around the site.
    pub(super) fn new(state: &'a WorldState, site: &'a RuralSite, r: f64) -> Self {
        let planet_r = state.meta.planet_radius_meters;
        let scan_r = r * 1.65 + 120.0;
        let rad_to_deg_local = 180.0 / std::f64::consts::PI;
        let cos_site_lat = f64::max(0.05, f64::cos((site.lat * std::f64::consts::PI) / 180.0));
        let pad_lat = (scan_r / planet_r) * rad_to_deg_local;
        let pad_lon = (scan_r / (planet_r * cos_site_lat)) * rad_to_deg_local;
        Self {
            state,
            site,
            planet_r,
            scan_r,
            cos_site_lat,
            pad_lat,
            min_scan_lon: site.lon - pad_lon,
            max_scan_lon: site.lon + pad_lon,
            min_scan_lat: site.lat - pad_lat,
            max_scan_lat: site.lat + pad_lat,
        }
    }

    /// Whether the ring's bounding box touches the scan window.
    fn ring_overlaps_site(&self, ring: &[[f64; 2]]) -> bool {
        let mut r_min_lon = f64::INFINITY;
        let mut r_min_lat = f64::INFINITY;
        let mut r_max_lon = f64::NEG_INFINITY;
        let mut r_max_lat = f64::NEG_INFINITY;
        for p in ring {
            if p[0] < r_min_lon {
                r_min_lon = p[0];
            }
            if p[0] > r_max_lon {
                r_max_lon = p[0];
            }
            if p[1] < r_min_lat {
                r_min_lat = p[1];
            }
            if p[1] > r_max_lat {
                r_max_lat = p[1];
            }
        }
        !(r_max_lon < self.min_scan_lon
            || r_min_lon > self.max_scan_lon
            || r_max_lat < self.min_scan_lat
            || r_min_lat > self.max_scan_lat)
    }

    /// Whether both ends of a segment lie beyond the same side of the scan window.
    fn seg_outside_scan(&self, lon0: f64, lat0: f64, lon1: f64, lat1: f64) -> bool {
        (lon0 < self.min_scan_lon && lon1 < self.min_scan_lon)
            || (lon0 > self.max_scan_lon && lon1 > self.max_scan_lon)
            || (lat0 < self.min_scan_lat && lat1 < self.min_scan_lat)
            || (lat0 > self.max_scan_lat && lat1 > self.max_scan_lat)
    }

    /// The landmass rings and the lake rings near the site, indexed over a latitude band.
    pub(super) fn local_land_and_lake_rings(&self) -> (Vec<LonLatRingIndex<'a>>, Vec<LonLatRingIndex<'a>>) {
        let state = self.state;
        let band_lo = self.site.lat - self.pad_lat * 4.0;
        let band_hi = self.site.lat + self.pad_lat * 4.0;
        let mut local_land_rings: Vec<LonLatRingIndex> = Vec::new();
        for ring in &state.landmass_polygons {
            if ring.len() >= 3 && self.ring_overlaps_site(ring) {
                local_land_rings.push(LonLatRingIndex::new(ring, band_lo, band_hi));
            }
        }
        let mut local_lake_rings: Vec<LonLatRingIndex> = Vec::new();
        for wb in &state.waterbodies {
            if wb.kind == WaterbodyKind::Ocean {
                continue;
            }
            for ring in &wb.polygon_rings {
                if ring.len() >= 3 && self.ring_overlaps_site(ring) {
                    local_lake_rings.push(LonLatRingIndex::new(ring, band_lo, band_hi));
                }
            }
        }
        (local_land_rings, local_lake_rings)
    }

    /// The river runs and rendered river polygons near the site, in site-local meters.
    pub(super) fn local_rivers(&self, water_idx: &CachedWorldWaterIndex) -> (Vec<LocalRiverRun>, Vec<LocalRiverWaterPoly>) {
        let m_per_deg_lat = self.planet_r * std::f64::consts::PI / 180.0;
        let m_per_deg_lon = m_per_deg_lat * self.cos_site_lat;
        extract_local_rivers_and_polys_at(
            self.state,
            water_idx,
            self.site.lon,
            self.site.lat,
            m_per_deg_lon,
            m_per_deg_lat,
            self.scan_r + 180.0,
            self.min_scan_lon,
            self.max_scan_lon,
            self.min_scan_lat,
            self.max_scan_lat,
        )
    }

    /// The corridors of the local rivers, then of every road, rail and rural spur crossing the window.
    pub(super) fn corridors(&self, local_river_runs: &[LocalRiverRun]) -> SiteCorridors {
        let state = self.state;
        let mut corridors = SiteCorridors { all: Vec::new(), roads: Vec::new() };
        for run in local_river_runs {
            for i in 0..run.pts.len().saturating_sub(1) {
                let p0 = run.pts[i];
                let p1 = run.pts[i + 1];
                let hw0 = run.half_widths_m.get(i).copied().unwrap_or(run.half_width_m);
                let hw1 = run.half_widths_m.get(i + 1).copied().unwrap_or(run.half_width_m);
                corridors.all.push([p0[0], p0[1], p1[0], p1[1], hw0.max(hw1) + 6.0]);
            }
        }
        let rural_routes: &[Route] = match &state.rural_routes {
            Some(rr) if !rr.is_empty() => rr,
            _ => &[],
        };
        for rt in state.routes.iter().chain(rural_routes.iter()) {
            if rt.medium != RouteMedium::Land && rt.medium != RouteMedium::Rail {
                continue;
            }
            self.push_route_corridors(rt, &mut corridors);
        }
        corridors
    }

    /// Adds the route's segments inside the window; the site's own spur is left out near the
    /// compound and never counts as a passing road.
    fn push_route_corridors(&self, rt: &Route, corridors: &mut SiteCorridors) {
        let (site, planet_r) = (self.site, self.planet_r);
        let c = &rt.coordinates;
        let mut is_incident_spur = rt.to_rural_site_id == Some(site.id);
        if rt.to_rural_site_id.is_some() && !is_incident_spur && c.len() >= 4 {
            let p_start = lon_lat_to_local_meters(site.lon, site.lat, c[0] as f64, c[1] as f64, planet_r);
            let p_end = lon_lat_to_local_meters(site.lon, site.lat, c[c.len() - 2] as f64, c[c.len() - 1] as f64, planet_r);
            if crate::math::len2(p_start[0], p_start[1]) < 65.0 || crate::math::len2(p_end[0], p_end[1]) < 65.0 {
                is_incident_spur = true;
            }
        }
        let clear = if rt.medium == RouteMedium::Rail {
            16.0
        } else if rt.surface == Some(LandRouteSurface::PavedRoad) {
            14.0
        } else {
            10.0
        };
        let mut k = 0usize;
        while k + 3 < c.len() {
            let lon0 = c[k] as f64;
            let lat0 = c[k + 1] as f64;
            let lon1 = c[k + 2] as f64;
            let lat1 = c[k + 3] as f64;
            if self.seg_outside_scan(lon0, lat0, lon1, lat1) {
                k += 2;
                continue;
            }
            let p0 = lon_lat_to_local_meters(site.lon, site.lat, lon0, lat0, planet_r);
            let p1 = lon_lat_to_local_meters(site.lon, site.lat, lon1, lat1, planet_r);
            if is_incident_spur && f64::max(crate::math::len2(p0[0], p0[1]), crate::math::len2(p1[0], p1[1])) < 55.0 {
                k += 2;
                continue;
            }
            let seg = [p0[0], p0[1], p1[0], p1[1], clear];
            corridors.all.push(seg);
            if !is_incident_spur {
                corridors.roads.push(seg);
            }
            k += 2;
        }
    }
}
