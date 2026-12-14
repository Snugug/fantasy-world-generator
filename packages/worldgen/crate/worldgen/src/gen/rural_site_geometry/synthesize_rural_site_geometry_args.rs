//! Port of packages/generator/src/rural-site-geometry/synthesize-rural-site-geometry-args.ts.
//!
//! Also holds `RuralSiteGeometry`, the one state struct of `synthesizeRuralSiteGeometry`: the locals
//! of its parts (`pushGroundPart`, `buildEstateVoronoiPart`) as fields, their closures as `impl`
//! methods in each part's mirror file.

use crate::core::{
    ArchitecturalStyle, Biome, CityBuildingFootprint, CityGroundArea, CityMicroLabel, CityStreetSegment, CityWallSegment,
    CityWaterArea, CityWaterLine, Prng, RuralSite, TradeGood, WallMaterial, WorldState,
};

use super::water_mask::LonLatRingIndex;
use crate::gen::city::site_context::get_world_water_index::LocalRiverRun;
use crate::gen::city::site_context::river_polygons::LocalRiverWaterPoly;

/// The arguments of `synthesizeRuralSiteGeometry`, as its parts take them.
#[derive(Clone, Copy)]
pub struct SynthesizeRuralSiteGeometryArgs<'a> {
    pub state: &'a WorldState,
    pub site: &'a RuralSite,
}

/// The locals of `synthesizeRuralSiteGeometry`'s parts.
pub struct RuralSiteGeometry<'a> {
    pub state: &'a WorldState,
    pub site: &'a RuralSite,
    // --- pushGroundPart ---
    pub rng: Prng,
    pub style_idx: u32,
    pub biome: Biome,
    pub temp_c: f64,
    pub precip: f64,
    pub ang: f64,
    pub cos_a: f64,
    pub sin_a: f64,
    pub r: f64,
    pub fence_mat: WallMaterial,
    pub ward_id: String,
    pub ground_areas: Vec<CityGroundArea>,
    pub water_areas: Vec<CityWaterArea>,
    pub water_lines: Vec<CityWaterLine>,
    pub streets: Vec<CityStreetSegment>,
    pub walls: Vec<CityWallSegment>,
    pub buildings: Vec<CityBuildingFootprint>,
    pub labels: Vec<CityMicroLabel>,
    pub planet_r: f64,
    pub local_land_rings: Vec<LonLatRingIndex<'a>>,
    pub local_lake_rings: Vec<LonLatRingIndex<'a>>,
    /// `[ax, ay, bx, by, clearHalfW]` (roads + rails + rivers for Voronoi field splitting).
    pub site_corridors: Vec<[f64; 5]>,
    /// `[ax, ay, bx, by, clearHalfW]` (passing trunk roads & rails only, for building/parcel clearance).
    pub site_road_corridors: Vec<[f64; 5]>,
    pub local_river_runs: Vec<LocalRiverRun>,
    pub local_river_polys: Vec<LocalRiverWaterPoly>,
    pub id_base: u32,
    pub g_id: u32,
    pub w_id: u32,
    pub s_id: u32,
    pub wall_id: u32,
    pub b_id: u32,
    // --- buildEstateVoronoiPart ---
    pub site_type_label: &'static str,
    pub primary_good: Option<TradeGood>,
}

/// `ARCHITECTURAL_STYLES.indexOf(style)` (never -1 for a valid style).
pub(crate) fn style_index_of(style: ArchitecturalStyle) -> u32 {
    ArchitecturalStyle::ALL.iter().position(|s| *s == style).map(|i| i as u32).unwrap_or(0)
}
