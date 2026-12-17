//! WS-7: Canonical waterfront Watermills, Saltworks, Tanneries, connected millraces & road-setback rural sites.

use super::min_dist_to_ring_edges_m;
use crate::transport_common::{decode_meter_pts, ring_centroid};
use fmg_worldgen::core::{local_meters_to_lon_lat, RealizedRuralSiteGeometry, RuralSite, RuralSiteKind, WaterbodyKind, WorldState};
use fmg_worldgen::gen::city::geom_helpers::dist_point_to_segment_sq;
use fmg_worldgen::gen::polities::rendered_dry_land::is_on_rendered_dry_land;
use fmg_worldgen::gen::road_graph::river_crossing_index::{get_river_crossing_index, RiverCrossingIndex};
use fmg_worldgen::gen::rural_economy::resolve_mine_deposit::FOREST_BIOMES;
use fmg_worldgen::gen::rural_economy::route_clearance::RouteClearanceIndex;
use fmg_worldgen::gen::rural_site_geometry::synthesize_rural_site_geometry;
use std::f64::consts::PI;

#[derive(Default, Debug)]
pub struct Ws7Stats {
    pub total_sites: usize,
    pub submerged_sites: usize,
    pub highway_bisected_sites: usize,
    pub watermills: usize,
    pub watermills_flipped: usize,
    pub watermills_bad_width: usize,
    pub watermills_bad_biome: usize,
    pub watermills_submerged_geom: usize,
    pub saltworks: usize,
    pub saltworks_bad_shore: usize,
    pub saltworks_canal_bldg_overlap: usize,
    pub tanneries: usize,
    pub tanneries_bad_river: usize,
    pub tanneries_flipped: usize,
    pub false_on_river: usize,
    pub empty_ground_sites: usize,
    pub empty_building_sites: usize,
}

/// What auditing one rural site reads.
struct SiteAudit<'a> {
    state: &'a WorldState,
    river_idx: &'a RiverCrossingIndex,
    salt_lake_rings: Vec<&'a Vec<[f64; 2]>>,
}

pub fn audit_ws7(state: &WorldState) -> Ws7Stats {
    let mut st = Ws7Stats::default();
    let sites = state.rural_sites.as_deref().unwrap_or(&[]);
    let river_idx = get_river_crossing_index(state);
    let route_clear = RouteClearanceIndex::new(state);
    let salt_lake_rings: Vec<&Vec<[f64; 2]>> = state
        .waterbodies
        .iter()
        .filter(|wb| wb.kind == WaterbodyKind::SaltwaterLake)
        .flat_map(|wb| wb.polygon_rings.iter())
        .collect();
    let audit = SiteAudit { state, river_idx: &river_idx, salt_lake_rings };
    for site in sites {
        st.total_sites += 1;
        if !is_on_rendered_dry_land(state, site.lon, site.lat) || river_idx.query_river_water(site.lon, site.lat, 0.0, 8.0).is_some() {
            st.submerged_sites += 1;
        }
        let (d_route, _) = route_clear.nearest_route_edge(site.lon, site.lat, 120.0);
        if d_route < 75.0 {
            st.highway_bisected_sites += 1;
        }
        if site.site_context.on_river && river_idx.query_river_water(site.lon, site.lat, 550.0, 4.0).is_none() {
            st.false_on_river += 1;
        }
        let geom = synthesize_rural_site_geometry(state, site);
        if geom.ground_areas.is_empty() {
            st.empty_ground_sites += 1;
        }
        if geom.buildings.is_empty() {
            st.empty_building_sites += 1;
        }
        match site.kind {
            RuralSiteKind::Watermill => audit.watermill(site, &geom, &mut st),
            RuralSiteKind::Saltworks => audit.saltworks(site, &geom, &mut st),
            RuralSiteKind::TanneryDyeworks => audit.tannery(site, &mut st),
            _ => {}
        }
    }
    st
}

impl SiteAudit<'_> {
    /// The dot of the site's waterward axis with the direction to the river axis point `axis_pt`.
    fn waterward_dot(&self, site: &RuralSite, axis_pt: [f64; 2]) -> f64 {
        let wy_x = -site.orientation_rad.sin();
        let wy_y = site.orientation_rad.cos();
        let m_lat = self.state.meta.planet_radius_meters * PI / 180.0;
        let m_lon = m_lat * (site.lat * PI / 180.0).cos().max(0.15);
        let dx = (axis_pt[0] - site.lon) * m_lon;
        let dy = (axis_pt[1] - site.lat) * m_lat;
        let l = fmg_worldgen::math::len2(dx, dy).max(1e-6);
        (dx / l) * wy_x + (dy / l) * wy_y
    }

    fn watermill(&self, site: &RuralSite, geom: &RealizedRuralSiteGeometry, st: &mut Ws7Stats) {
        let (state, river_idx) = (self.state, self.river_idx);
        st.watermills += 1;
        if let Some(hit) = river_idx.query_river_water(site.lon, site.lat, 240.0, 6.0) {
            if hit.width_m > 115.0 {
                st.watermills_bad_width += 1;
            }
            if self.waterward_dot(site, hit.axis_pt) < 0.55 {
                st.watermills_flipped += 1;
            }
        } else {
            st.watermills_flipped += 1;
        }
        let biome = fmg_worldgen::core::BIOMES[state.cells.biome_id[site.cell_id as usize] as usize];
        if site.specialty == "Sawn Lumber" && !FOREST_BIOMES.contains(&biome) {
            st.watermills_bad_biome += 1;
        }
        for b in &geom.buildings {
            let c = ring_centroid(&decode_meter_pts(&b.ring));
            let [lon, lat] = local_meters_to_lon_lat(site.lon, site.lat, c[0], c[1], state.meta.planet_radius_meters);
            if !is_on_rendered_dry_land(state, lon, lat) || river_idx.query_river_water(lon, lat, 0.0, 8.0).is_some() {
                st.watermills_submerged_geom += 1;
            }
        }
    }

    fn saltworks(&self, site: &RuralSite, geom: &RealizedRuralSiteGeometry, st: &mut Ws7Stats) {
        let state = self.state;
        st.saltworks += 1;
        let mut min_shore = f64::INFINITY;
        for ring in &state.landmass_polygons {
            min_shore = min_shore.min(min_dist_to_ring_edges_m(state, site.lon, site.lat, ring));
        }
        for ring in &self.salt_lake_rings {
            min_shore = min_shore.min(min_dist_to_ring_edges_m(state, site.lon, site.lat, ring));
        }
        if !(35.0..=380.0).contains(&min_shore) {
            st.saltworks_bad_shore += 1;
        }
        for b in &geom.buildings {
            let bpts = decode_meter_pts(&b.ring);
            let bc = ring_centroid(&bpts);
            for wl in &geom.water_lines {
                let wpts = decode_meter_pts(&wl.coords);
                for w in wpts.windows(2) {
                    let d = dist_point_to_segment_sq(bc[0], bc[1], w[0][0], w[0][1], w[1][0], w[1][1]).sqrt();
                    if d < 14.0 {
                        st.saltworks_canal_bldg_overlap += 1;
                    }
                }
            }
        }
    }

    fn tannery(&self, site: &RuralSite, st: &mut Ws7Stats) {
        st.tanneries += 1;
        if let Some(hit) = self.river_idx.query_river_water(site.lon, site.lat, 260.0, 4.0) {
            if self.waterward_dot(site, hit.axis_pt) < 0.55 {
                st.tanneries_flipped += 1;
            }
        } else {
            st.tanneries_bad_river += 1;
        }
    }
}
