//! Port of packages/generator/src/city/peri-urban/settlement.ts.

use super::build_peri_urban_belt_args::{
    ApronOutline, CanopyBounds, ExtractionPlan, FarmsteadQuotas, OrchardPlan, PeriUrbanBelt, SiteClimate, SECTORS,
};
use crate::core::{AgrarianRegime, CityBuildingFootprint, CityLandmarkFeature, Prng, WallMaterial};
use crate::gen::city::site_context::CitySiteContext;
use crate::gen::city::street_networks::StreetNetworkResult;
use crate::gen::city::walls_and_water::WallsAndWaterResult;

impl<'a, 's> PeriUrbanBelt<'a, 's> {
    /// Part of `buildPeriUrbanBelt`: `settlement`, `state`, `biome`, `style`, `styleIndex`, `scaleBand`
    /// and what goes with them. Every later part's locals start empty here.
    pub fn for_site(
        ctx: &'a CitySiteContext<'s>,
        streets: &'a StreetNetworkResult,
        walls_water: &'a WallsAndWaterResult,
        landmarks: &'a [CityLandmarkFeature],
        buildings: &'a [CityBuildingFootprint],
        rng: &'a mut Prng,
    ) -> Self {
        PeriUrbanBelt {
            ctx,
            streets,
            walls_water,
            landmarks,
            buildings,
            rng,
            base_radius_m: ctx.base_radius_m,
            biome: ctx.biome,
            center: ctx.center,
            scale_band: ctx.scale_band,
            settlement: ctx.settlement,
            state: ctx.state,
            style: ctx.style,
            style_index: ctx.style_index,
            climate: SiteClimate::default(),
            regime: AgrarianRegime::OpenFieldStrips,
            smooth_inner_r: [0.0; SECTORS],
            smooth_wall_r: [0.0; SECTORS],
            mean_urban_r: 0.0,
            apron: ApronOutline::default(),
            wall_segs: Vec::new(),
            corridor_segs: Vec::new(),
            road_segs: Vec::new(),
            river_segs: Vec::new(),
            rail_lines: Vec::new(),
            cell_spacing: 0.0,
            ring_count: 0.0,
            seeds: Vec::new(),
            inner_guard_count: 0.0,
            voronoi_cells: Vec::new(),
            ground_areas: Vec::new(),
            water_lines: Vec::new(),
            enclosures: Vec::new(),
            peri_buildings: Vec::new(),
            haul_streets: Vec::new(),
            fence_mat: WallMaterial::LivingThorn,
            ward_id: String::new(),
            g_id: 0,
            wl_id: 0,
            enc_id: 0,
            b_id: 0,
            canopy_bounds: CanopyBounds::empty(),
            is_arid_no_river: false,
            is_pastoral_only: false,
            orchard_ok: false,
            prefers_wool: false,
            prefers_dairy: false,
            pasture_bias: 0.0,
            orchards: OrchardPlan::default(),
            corridor_split_boxes: Vec::new(),
            wall_clip_boxes: Vec::new(),
            clipped_cells: Vec::new(),
            extraction: ExtractionPlan::none(),
            industrial_cell_roles: Vec::new(),
            quotas: FarmsteadQuotas::default(),
        }
    }
}
