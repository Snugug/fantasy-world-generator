//! Pure-Rust spatial hit-testing engine (`SpatialHitIndex`), replacing
//! `packages/tiles/src/spatial-index/*` (`SpatialQueryEngine`) directly on the resident `LoadedWorld`.

pub mod bbox_index;
mod build;
pub mod deflected_rail;
pub mod demographics;
pub mod geom;
pub mod point_grid;
pub mod query;
mod query_assemble;
mod query_features;
pub mod rail_colors;
pub mod river_meta;
pub mod settlement_details;
pub mod surface;
pub mod types;

use bbox_index::StaticBBoxIndex;
use build::{
    build_mercator_grid, build_point_tree, build_route_segment_tree, build_rural_site_tree,
    build_settlement_tree,
};
use geom::{build_polygon_tree, compute_building_bboxes, group_rings_into_polygons, point_in_polygon_rings};
use point_grid::MercatorPointGrid;
use rail_colors::assign_rail_service_colors;
use river_meta::{build_river_meta_index, build_river_spatial_trees, RiverPolyRef, RiverSegmentRef};
use settlement_details::CachedSettlementGeom;
use surface::SurfaceQueryCache;
pub use types::{
    classify_seismic_hazard, get_river_peak_width_meters, HitBuildingDetails, HitCultureShare,
    HitLandmarkDetails, HitLanguageShare, HitRailServiceSummary, HitReligionShare, HitRiverMeta,
    HitRiverMouthKind, HitSubstrateCulture, HitTestResult, HitWardDetails,
};

use crate::core::{RealizedRuralSiteGeometry, RealizedSettlementGeometry, WaterbodyKind, WorldState};
use crate::loaded_world::LoadedWorld;
use std::collections::HashMap;
use std::sync::OnceLock;

#[derive(Clone, Copy, Debug)]
pub(crate) struct RouteRef {
    pub is_rural: bool,
    pub idx: u32,
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct RouteSegmentRef {
    pub route_ref: RouteRef,
    pub ax: f64,
    pub ay: f64,
    pub bx: f64,
    pub by: f64,
}

/// Cached spatial index built lazily on `LoadedWorld` for sub-millisecond hit-testing.
pub struct SpatialHitIndex {
    pub(crate) mercator_grid: MercatorPointGrid,
    pub(crate) mercator_search_radius: f64,
    pub(crate) has_landmass_polygons: bool,
    pub(crate) landmass_tree: StaticBBoxIndex<Vec<Vec<[f64; 2]>>>,
    pub(crate) lake_tree: StaticBBoxIndex<Vec<Vec<[f64; 2]>>>,
    pub(crate) settlement_tree: StaticBBoxIndex<u32>,
    pub(crate) volcano_tree: StaticBBoxIndex<u32>,
    pub(crate) waterfall_tree: StaticBBoxIndex<u32>,
    pub(crate) rural_site_tree: StaticBBoxIndex<u32>,
    pub(crate) river_segment_tree: StaticBBoxIndex<RiverSegmentRef>,
    pub(crate) river_polygon_tree: StaticBBoxIndex<RiverPolyRef>,
    pub(crate) route_segment_tree: StaticBBoxIndex<RouteSegmentRef>,
    pub(crate) polity_by_id: HashMap<u32, usize>,
    pub(crate) province_by_id: HashMap<u32, usize>,
    pub(crate) municipality_by_id: HashMap<u32, usize>,
    pub(crate) culture_by_id: HashMap<u32, usize>,
    pub(crate) language_by_id: HashMap<u32, usize>,
    pub(crate) religion_by_id: HashMap<u32, usize>,
    pub(crate) plate_by_id: HashMap<u32, usize>,
    pub(crate) settlement_by_id: HashMap<u32, usize>,
    pub(crate) waterbody_kind_by_id: HashMap<u32, WaterbodyKind>,
    pub(crate) route_by_id: HashMap<u32, usize>,
    pub(crate) rail_service_color_by_id: HashMap<u32, usize>,
    pub(crate) river_meta_by_id: HashMap<u32, HitRiverMeta>,
    surface: OnceLock<SurfaceQueryCache>,
    settlement_geom_cache: Vec<OnceLock<CachedSettlementGeom>>,
    rural_site_geom_cache: Vec<OnceLock<RealizedRuralSiteGeometry>>,
}

impl SpatialHitIndex {
    pub fn build(state: &WorldState) -> Self {
        let radius_m = state.meta.planet_radius_meters;
        let (mercator_grid, mercator_search_radius) = build_mercator_grid(state);
        let grouped_land = group_rings_into_polygons(&state.landmass_polygons);
        let has_landmass_polygons = !grouped_land.is_empty();
        let landmass_tree = build_polygon_tree(grouped_land);
        let grouped_lakes: Vec<_> = state
            .waterbodies
            .iter()
            .filter(|w| w.kind != WaterbodyKind::Ocean)
            .flat_map(|w| group_rings_into_polygons(&w.polygon_rings))
            .collect();
        let lake_tree = build_polygon_tree(grouped_lakes);

        let settlement_tree = build_settlement_tree(&state.settlements, radius_m);
        let volcano_tree = build_point_tree(&state.volcanoes, |v| (v.lon, v.lat));
        let waterfall_tree = build_point_tree(state.waterfalls.as_deref().unwrap_or(&[]), |w| (w.lon, w.lat));
        let rural_sites = state.rural_sites.as_deref().unwrap_or(&[]);
        let rural_site_tree = build_rural_site_tree(rural_sites, radius_m);
        let (river_segment_tree, river_polygon_tree) = build_river_spatial_trees(&state.rivers);
        let route_segment_tree = build_route_segment_tree(state);

        let waterbody_kind_by_id: HashMap<u32, WaterbodyKind> =
            state.waterbodies.iter().map(|w| (w.id, w.kind)).collect();
        let river_meta_by_id =
            build_river_meta_index(state, &waterbody_kind_by_id, &river_segment_tree, &settlement_tree);
        let rail_service_color_by_id =
            assign_rail_service_colors(state.rail_services.as_deref().unwrap_or(&[]), &state.routes);

        Self {
            mercator_grid,
            mercator_search_radius,
            has_landmass_polygons,
            landmass_tree,
            lake_tree,
            settlement_tree,
            volcano_tree,
            waterfall_tree,
            rural_site_tree,
            river_segment_tree,
            river_polygon_tree,
            route_segment_tree,
            polity_by_id: state.polities.iter().enumerate().map(|(i, p)| (p.id, i)).collect(),
            province_by_id: state.provinces.iter().enumerate().map(|(i, p)| (p.id, i)).collect(),
            municipality_by_id: state.municipalities.iter().enumerate().map(|(i, m)| (m.id, i)).collect(),
            culture_by_id: state.cultures.iter().enumerate().map(|(i, c)| (c.id, i)).collect(),
            language_by_id: state.languages.iter().enumerate().map(|(i, l)| (l.id, i)).collect(),
            religion_by_id: state.religions.iter().enumerate().map(|(i, r)| (r.id, i)).collect(),
            plate_by_id: state.tectonic_plates.iter().enumerate().map(|(i, p)| (p.id, i)).collect(),
            settlement_by_id: state.settlements.iter().enumerate().map(|(i, s)| (s.id, i)).collect(),
            waterbody_kind_by_id,
            route_by_id: state.routes.iter().enumerate().map(|(i, r)| (r.id, i)).collect(),
            rail_service_color_by_id,
            river_meta_by_id,
            surface: OnceLock::new(),
            settlement_geom_cache: (0..state.settlements.len()).map(|_| OnceLock::new()).collect(),
            rural_site_geom_cache: (0..rural_sites.len()).map(|_| OnceLock::new()).collect(),
        }
    }

    pub fn query<'a>(&'a self, world: &'a LoadedWorld, lon: f64, lat: f64, zoom: f64) -> HitTestResult<'a> {
        query::query_features_at(self, world, lon, lat, zoom)
    }

    pub(crate) fn surface_cache(&self, state: &WorldState) -> &SurfaceQueryCache {
        self.surface.get_or_init(|| SurfaceQueryCache::build(state))
    }

    pub(crate) fn is_point_in_landmass(&self, lon: f64, lat: f64) -> bool {
        self.landmass_tree.search_any(lon, lat, lon, lat, |rings| point_in_polygon_rings(lon, lat, rings))
    }

    pub(crate) fn is_point_in_lake(&self, lon: f64, lat: f64) -> bool {
        self.lake_tree.search_any(lon, lat, lon, lat, |rings| point_in_polygon_rings(lon, lat, rings))
    }

    pub(crate) fn find_closest_matching_cell(
        &self,
        state: &WorldState,
        q_nx: f64,
        q_ny: f64,
        mut predicate: impl FnMut(usize) -> bool,
    ) -> Option<usize> {
        let cell_count = state.mesh.cell_count as usize;
        let mut best_id: Option<usize> = None;
        let mut best_d = f64::INFINITY;
        self.mercator_grid
            .for_each_within(q_nx, q_ny, self.mercator_search_radius * 3.5, |cid, d2| {
                if cid < cell_count && d2 < best_d && predicate(cid) {
                    best_d = d2;
                    best_id = Some(cid);
                }
            });
        if best_id.is_some() {
            return best_id;
        }
        for cid in 0..cell_count {
            if !predicate(cid) {
                continue;
            }
            let (cx, cy) = self.mercator_grid.coords(cid);
            let d2 = (cx - q_nx).powi(2) + (cy - q_ny).powi(2);
            if d2 < best_d {
                best_d = d2;
                best_id = Some(cid);
            }
        }
        best_id
    }

    pub(crate) fn resolve_settlement_geom<'a>(
        &'a self,
        world: &'a LoadedWorld,
        idx: usize,
    ) -> Option<(&'a RealizedSettlementGeometry, &'a [f32])> {
        let slot = self.settlement_geom_cache.get(idx)?;
        let cached = slot.get_or_init(|| {
            if let Some(ref existing) = world.state.settlements[idx].realized_geometry {
                CachedSettlementGeom { synthesized: None, building_bboxes: compute_building_bboxes(existing) }
            } else {
                let synth = world.synthesize_settlement_geometry(idx);
                let bboxes = synth.as_ref().map(compute_building_bboxes).unwrap_or_default();
                CachedSettlementGeom { synthesized: synth, building_bboxes: bboxes }
            }
        });
        let geom = world.state.settlements[idx]
            .realized_geometry
            .as_deref()
            .or(cached.synthesized.as_ref())?;
        Some((geom, &cached.building_bboxes))
    }

    pub(crate) fn resolve_rural_site_geom<'a>(
        &'a self,
        world: &'a LoadedWorld,
        idx: usize,
    ) -> Option<&'a RealizedRuralSiteGeometry> {
        let slot = self.rural_site_geom_cache.get(idx)?;
        let site = world.state.rural_sites.as_deref()?.get(idx)?;
        Some(slot.get_or_init(|| crate::gen::rural_site_geometry::synthesize_rural_site_geometry(&world.state, site)))
    }
}

impl LoadedWorld {
    /// Ensures the cached `SpatialHitIndex` is initialized on this `LoadedWorld`.
    pub(crate) fn ensure_spatial_hit_index(&self) -> &SpatialHitIndex {
        self.spatial_hit.get_or_init(|| SpatialHitIndex::build(&self.state))
    }

    /// Lazily synthesizes and caches street-level geometry for `state.settlements[index]`.
    pub fn synthesize_settlement_geometry_cached(&self, index: usize) -> Option<&RealizedSettlementGeometry> {
        self.ensure_spatial_hit_index().resolve_settlement_geom(self, index).map(|(g, _)| g)
    }

    /// Lazily synthesizes and caches footprint geometry for `state.rural_sites[index]`.
    pub fn synthesize_rural_site_geometry_cached(&self, index: usize) -> Option<&RealizedRuralSiteGeometry> {
        self.ensure_spatial_hit_index().resolve_rural_site_geom(self, index)
    }
}
