//! Rural site vector geometry synthesis (`synthesize_rural_site_geometry`, `RuralSiteGeometry`).

use super::fence_material_for_style::expand_bounds_from_buffer;
use super::water_mask::LonLatRingIndex;
use crate::core::{
    ArchitecturalStyle, Biome, CityBuildingFootprint, CityGroundArea, CityMicroLabel, CityMicroLabelKind,
    CityStreetSegment, CityWallSegment, CityWaterArea, CityWaterLine, Prng, RealizedRuralSiteGeometry, RuralSite,
    RuralSiteKind, TradeGood, WallMaterial, WorldState,
};
use crate::gen::city::site_context::get_world_water_index::LocalRiverRun;
use crate::gen::city::site_context::river_polygons::LocalRiverWaterPoly;

/// Accumulator state for synthesizing a single rural site's local vector geometry.
pub struct RuralSiteGeometry<'a> {
    pub state: &'a WorldState,
    pub site: &'a RuralSite,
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
    pub site_type_label: &'static str,
    pub primary_good: Option<TradeGood>,
}

/// Returns the index of `style` in `ArchitecturalStyle::ALL`.
pub(crate) fn style_index_of(style: ArchitecturalStyle) -> u32 {
    ArchitecturalStyle::ALL.iter().position(|s| *s == style).map(|i| i as u32).unwrap_or(0)
}

impl<'a> RuralSiteGeometry<'a> {
    /// Emits the site landmark label and computes the local meter bounding box across all features.
    pub(super) fn finalize_bounds(&mut self) -> [f64; 4] {
        let r = self.r;
        self.labels.push(CityMicroLabel {
            id: self.id_base + 900,
            text: self.site.name.clone(),
            x_meters: 0.0,
            y_meters: -r * 0.34,
            kind: CityMicroLabelKind::Landmark,
            min_zoom: 14,
            priority: 16,
        });
        let mut bounds: [f64; 4] = [f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY];
        for g in &self.ground_areas {
            expand_bounds_from_buffer(&g.ring, 0.0, &mut bounds);
        }
        for wa in &self.water_areas {
            expand_bounds_from_buffer(&wa.ring, 0.0, &mut bounds);
        }
        for wl in &self.water_lines {
            expand_bounds_from_buffer(&wl.coords, wl.width_meters, &mut bounds);
        }
        for st in &self.streets {
            expand_bounds_from_buffer(&st.coords, st.width_meters, &mut bounds);
        }
        for w in &self.walls {
            expand_bounds_from_buffer(&w.coords, w.thickness_meters, &mut bounds);
        }
        for b in &self.buildings {
            expand_bounds_from_buffer(&b.ring, 0.0, &mut bounds);
        }
        if !bounds[0].is_finite() {
            bounds[0] = -r;
            bounds[1] = -r;
            bounds[2] = r;
            bounds[3] = r;
        }
        bounds
    }
}

/// Lazily and deterministically synthesizes detailed vector geometry (`z9..z20`) for a countryside
/// `RuralSite` in quantized local meters (`Int16Array` at `0.25 m` resolution).
pub fn synthesize_rural_site_geometry(state: &WorldState, site: &RuralSite) -> RealizedRuralSiteGeometry {
    let mut g = RuralSiteGeometry::new(state, site);
    g.init_estate_metadata();
    match site.kind {
        RuralSiteKind::Farmstead => g.synthesize_farmstead(),
        RuralSiteKind::OrchardEstate => g.synthesize_orchard_estate(),
        RuralSiteKind::PastoralRanch => g.synthesize_pastoral_ranch(),
        RuralSiteKind::Mine => g.synthesize_mine(),
        RuralSiteKind::Quarry => g.synthesize_quarry(),
        RuralSiteKind::Saltworks => g.synthesize_saltworks(),
        RuralSiteKind::LoggingCamp => g.synthesize_logging_camp(),
        RuralSiteKind::Watermill => g.synthesize_watermill(),
        RuralSiteKind::Windmill => g.synthesize_windmill(),
        RuralSiteKind::Smelter => g.synthesize_smelter(),
        RuralSiteKind::KilnWorks => g.synthesize_kiln_works(),
        RuralSiteKind::BreweryWinery => g.synthesize_brewery_winery(),
        RuralSiteKind::TanneryDyeworks => g.synthesize_tannery_dyeworks(),
    }
    let bounds = g.finalize_bounds();
    RealizedRuralSiteGeometry {
        version: 1,
        site_id: site.id,
        style: site.style,
        style_index: g.style_idx,
        bounds_meters: bounds,
        ground_areas: g.ground_areas,
        water_areas: g.water_areas,
        water_lines: g.water_lines,
        streets: g.streets,
        walls: g.walls,
        buildings: g.buildings,
        labels: g.labels,
    }
}
